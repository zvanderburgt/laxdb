"""Reconcile published overall lines with known splits, and add verified D2/D3 programs."""
import argparse
from datetime import date
import hashlib
from collections import defaultdict, Counter
import json
from pathlib import Path
import runpy
import sys

from player_identity import name_key, line, evaluate_pair
import school_stats

ROOT = Path(__file__).resolve().parents[1]
imp = runpy.run_path(str(ROOT / "scripts/fetch-real-data.py"))


def refresh(data, schools, years, cache, use_cache, get, review=None):
    players = data["players"]
    teams = {t["id"]: t for t in data["teams"]}
    taken = {p["slug"] for p in players}
    index = defaultdict(list)
    for p in players:
        for s in p["seasons"]:
            if s["type"] == "regular":
                index[s["teamId"], s["season"], name_key(p["name"])].append((p, s))
    counts = Counter()
    corrections = []
    def flag(reason, site, year, person, incoming, player=None, existing=None):
        if review is not None:
            review.append(dict(reason=reason, site=site, year=year, name=person,
                               slug=player["slug"] if player else None,
                               existing=existing, incoming=incoming))

    for league, tid, name, site in schools:
        for year in years:
            try:
                overall = school_stats.fetch(site, year, get, imp["parse_stats_page"], imp["title_name"],
                                             imp["norm_name"], cache, use_cache)
                if not overall:
                    raise ValueError("no overall stats")
            except Exception as exc:
                if isinstance(exc, FileNotFoundError):
                    continue
                print(f"{site} {year}: {exc}", file=sys.stderr)
                counts["unavailable"] += 1
                continue
            split = Path(cache) / "conference" / f"{site}-{year}.json"
            conf = json.loads(split.read_text()) if split.exists() else {}
            if tid not in teams:
                if league == "ncaa-d1":
                    continue
                team = dict(id=tid, name=name, slug=tid[2:], leagueId=league,
                            shortName=name.rsplit(" ", 1)[0], colors=["#334155", "#FFFFFF"])
                data["teams"].append(team)
                teams[tid] = team
            if not any(l["id"] == league for l in data["leagues"]):
                division = league[-1]
                data["leagues"].append(dict(id=league, name=f"NCAA Division {'I'*int(division)}",
                                            short=f"D{division}", type="field", level="College",
                                            country="USA", tier=int(division), strength=0.8))
            for key, r in overall.items():
                person = r["name"]
                if not r["gp"] or not name_key(person):
                    continue
                entries = index[tid, year, name_key(person)]
                if not entries and (site, year, person) == ("fightingirish.com", "2026", "Cam Kelley"):
                    # #11 on the official roster, full first name on the existing profile.
                    entries = index[tid, year, name_key("Cameron Kelley")]
                if not entries and league != "ncaa-d1":
                    base = imp["slugify"](person)
                    slug, n = base, 1
                    while slug in taken:
                        n += 1
                        slug = f"{base}-{n}"
                    taken.add(slug)
                    record = dict(season=year, teamId=tid, leagueId=league, type="regular",
                                  min=0, ga=0, sv=0, w=0, l=0)
                    first, _, last = person.partition(" ")
                    player = dict(id=f"p-{tid[2:]}-{base}", slug=slug, name=person, firstName=first,
                                  lastName=last, teamId=tid, leagueId=league, position="R",
                                  positionName="Runner", status="Active", seasons=[record])
                    players.append(player)
                    entries.append((player, record))
                    counts["created"] += 1
                elif not entries:
                    flag("unmatched", site, year, person, r)
                    counts["unmatched"] += 1
                    continue
                for player, record in entries:
                    if record["leagueId"] != league:
                        continue
                    if ("gp" in record and line(record) != line(r) and len(entries) == 1
                            and site in school_stats.CONFERENCES and year == "2026"
                            and record.get("g") == r["g"] and not record.get("sh")):
                        # A different credited assist or appearance does not justify
                        # overwriting the scoring line. Fill only unpublished columns.
                        for column in ("sh", "gb", "ct", "to", "foW", "foA"):
                            if not record.get(column):
                                record[column] = r.get(column)
                        counts["detail_only"] += 1
                        continue
                    if "gp" in record and line(record) != line(r):
                        if key not in conf or line(record) != line(conf[key]) or r["gp"] < record["gp"]:
                            flag("conflict", site, year, person, r, player, dict(record))
                            counts["conflict"] += 1
                            continue
                        if len(entries) > 1:
                            corrections.append((player, record, dict(record), entries, site, r))
                        counts["verified_split"] += 1
                    record.update({k: v for k, v in r.items() if k not in ("name", "rosterRef") and v is not None})
                    counts["matched"] += 1
    # A confirmed split is only replaced on two existing profiles when the
    # complete careers also pass the resolver. Avoid inflating unresolved pairs.
    revert = [(player, row, before, site, r) for player, row, before, entries, site, r in corrections
              if len(entries) != 2 or not any(other is not player and
                  evaluate_pair(player, other, teams)["decision"] == "auto_merge"
                  for other, _ in entries)]
    for player, row, before, site, r in revert:
        flag("deferred_split", site, before["season"], r["name"], r, player, before)
        row.clear()
        row.update(before)
        counts["verified_split"] -= 1
        counts["matched"] -= 1
        counts["deferred_split"] += 1
    if counts["matched"]:
        sources = data["meta"].setdefault("sources", [])
        source = "Official NCAA school and conference statistics, season reports and box scores"
        if source not in sources:
            sources.append(source)
    return counts


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, default=ROOT / "public/data.json")
    parser.add_argument("--review-out", type=Path, help="write unresolved school lines to JSON")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--refresh", action="store_true")
    parser.add_argument("--cached-only", action="store_true")
    parser.add_argument("--include-d1", action="store_true")
    parser.add_argument("--year", action="append")
    parser.add_argument("--only", action="append", help="domain, repeatable")
    args = parser.parse_args()
    data = json.loads(args.data.read_text())
    schools = list(school_stats.EXTRA)
    if args.include_d1:
        ids = {t["name"]: t["id"] for t in data["teams"] if t["leagueId"] == "ncaa-d1"}
        schools.extend(("ncaa-d1", ids[name], name, site) for name, site, *_ in imp["SCHOOLS"] if name in ids)
    if args.only:
        schools = [s for s in schools if s[-1] in args.only]
    if not schools:
        parser.error("no configured schools match")
    def cached(url):
        key = hashlib.sha1(url.encode()).hexdigest()[:20]
        return (Path(imp["CACHE_DIR"]) / (key + ".txt")).read_text(errors="replace")
    if args.cached_only and args.refresh:
        parser.error("--cached-only and --refresh are incompatible")
    if args.cached_only:
        schools = [s for s in schools if s[-1] not in school_stats.CONFERENCES]
    review = []
    counts = refresh(data, schools, args.year or [str(data["meta"]["season"])],
                     imp["CACHE_DIR"], not args.refresh, cached if args.cached_only else imp["get"], review)
    if args.review_out:
        args.review_out.parent.mkdir(parents=True, exist_ok=True)
        args.review_out.write_text(json.dumps(review, indent=2) + "\n")
    print(dict(counts))
    if not counts["matched"]:
        raise SystemExit("No usable school rows")
    if args.apply:
        data["meta"]["generated"] = date.today().isoformat()
        tmp = args.data.with_suffix(".new")
        tmp.write_text(json.dumps(data, separators=(",", ":")))
        tmp.replace(args.data)


if __name__ == "__main__":
    main()
