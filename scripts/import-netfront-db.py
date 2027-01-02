#!/usr/bin/env python3
"""Merge the NetFront database export into public/data.json.

`scripts/fetch-netfront-db.py` writes one record per club-season from
netfrontsports.com/lacrosse (7,059 club-seasons, 232,613 player-season rows,
2012-2026, every row carrying a NetFront player id). This applier folds that
export into the shipped dataset: it adds five competitions we do not hold
(NCAA Division II, BC Junior B Tier 1, RMLL Senior C, Arena Lacrosse League,
RMLL Junior B Tier III) and fills the 2012-2021 history of the seventeen we do.

It runs *after* `fetch-real-data.py`, like `import-gamesheet-season.py` and
`fetch-d1-rosters.py --apply` — the importer stays the source of truth for
players we already hold.

  python3 scripts/import-netfront-db.py                      # dry run, prints a report
  python3 scripts/import-netfront-db.py --apply               # writes data.json
  python3 scripts/import-netfront-db.py --apply --only ncaa-d2
  python3 scripts/import-netfront-db.py --apply --bio .scratch/netfront-bio.jsonl

NetFront IDs persist on each profile. Resolve new IDs with corroborating club
or birth date evidence. A tied match stays separate.

Women's competitions are deliberately out of scope; so are the Mann Cup and
Minto Cup, which are played by clubs we already file under a league of their
own (attaching them would either fork a club or need a tournament model).
"""
import argparse
import json
import os
import re
import shutil
import sys
import time
import unicodedata
from collections import defaultdict
import player_identity as identity
from ingest import SEASON, report

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "public", "data.json")
IDS = os.path.join(ROOT, ".scratch", "netfront-ids.json")

# competition label on the club-season -> our league id
EXISTING = {
    "NCAA Division I Men's Lacrosse": "ncaa-d1",
    "BC Junior A Lacrosse League": "nf-bcjall",
    "Ontario Junior Lacrosse League": "nf-ojll",
    "Ontario Junior B Lacrosse League": "nf-ojbll",
    "Ontario Junior C Lacrosse League": "nf-ojcll",
    "RMLL Junior A": "nf-rmll-junior-a",
    "RMLL Junior B Tier I": "nf-rmll-junior-b-tier-1",
    "RMLL Junior B Tier II": "nf-rmll-junior-b-tier-2",
    "RMLL Senior B": "nf-rmll-senior-b",
    "Major Series Lacrosse": "nf-msl",
    "Western Lacrosse Association": "nf-wla",
    "Ontario Series Lacrosse": "nf-osl",
    "West Coast Senior Lacrosse Association": "nf-wcsla",
    "West Coast Junior Lacrosse League": "nf-wcjll",
    "Thompson-Okanagan Junior Lacrosse League": "nf-tojll",
    "Pacific Northwest Junior Lacrosse League": "nf-pnwjll",
    "National Lacrosse League": "nf-nll",
}

# new competitions: (id, name, short, level, type, country, tier, strength)
# Level strings must be ones the UI already groups (College / Junior A-B-C /
# Professional / Senior A-B) — a novel level renders nowhere.
NEW_LEAGUES = {
    "NCAA Division III Men's Lacrosse": ("ncaa-d3", "NCAA Division III", "D3",
                                        "College", "field", "USA", 3, 0.8),
    "NCAA Division II Men's Lacrosse": ("ncaa-d2", "NCAA Division II", "D2",
                                       "College", "field", "USA", 2, 0.9),
    "BC Junior B Tier 1 Lacrosse League": ("nf-bcjbt1", "BC Junior B Tier 1 Lacrosse League",
                                           "BC Jr B T1", "Junior B", "box", "CAN", 2, 0.78),
    "RMLL Senior C": ("nf-rmll-senior-c", "RMLL Senior C", "RMLL Sr C",
                      "Senior B", "box", "CAN", 3, 0.7),
    "Arena Lacrosse League": ("nf-all", "Arena Lacrosse League", "ALL",
                              "Professional", "box", "CAN", 1, 1.05),
    "RMLL Junior B Tier III": ("nf-rmll-junior-b-tier-3", "RMLL Junior B Tier III",
                               "RMLL Jr B T3", "Junior C", "box", "CAN", 3, 0.7),
}

EXCLUDE = {
    "NCAA Division I Women's Lacrosse", "NCAA Division II Women's Lacrosse",
    "RMLL Major Female", "RMLL Senior Female", "Minto Cup", "Mann Cup",
}

# NetFront calls some programmes differently from the school feeds.
TEAM_ALIASES = {
    "umass minutemen": "massachusetts minutemen",
    "delaware blue hens fightin blue hens": "delaware blue hens",
    "loyola maryland greyhounds": "loyola greyhounds",
    "air force falcons": "air force falcons",
}

POS_MAP = {
    "g": "G", "goaltender": "G", "goalie": "G", "gk": "G",
    "a": "A", "attack": "A", "att": "A", "forward": "F",
    "m": "M", "mf": "M", "midfield": "M", "middie": "M",
    "d": "D", "defence": "D", "defense": "D",
    "lsm": "LSM", "long-stick": "LSM", "long stick": "LSM", "longstick": "LSM",
    "fo": "FO", "faceoff": "FO",
    "t": "T", "transition": "T", "r": "R", "runner": "R",
}


def norm(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\(.*?\)", " ", s)
    s = re.sub(r"[^a-z ]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def load_data(path):
    d = json.load(open(path))
    if isinstance(d["players"], dict):
        d["players"] = list(d["players"].values())
    if isinstance(d["teams"], dict):
        d["teams"] = list(d["teams"].values())
    if isinstance(d["leagues"], dict):
        d["leagues"] = list(d["leagues"].values())
    return d


def season_row(league_id, team_id, year, row, position, phase="regular"):
    kind = phase.strip().lower()
    if re.search(r"play[ -]?off|post[ -]?season", kind):
        kind = "playoffs"
    elif kind in ("regular", "regular season", "overall", ""):
        kind = "regular"
    else:
        raise ValueError(f"Unknown NetFront phase {phase!r}")
    base = {
        "season": str(year), "teamId": team_id, "leagueId": league_id, "type": kind,
        "gp": row.get("gp") or 0, "gs": row.get("gs"),
        "g": 0, "a": 0, "pts": 0, "sh": 0, "gb": 0, "to": 0, "ct": 0,
        "foW": None, "foA": None, "pen": 0, "min": 0, "ga": 0, "sv": 0, "w": 0, "l": 0,
    }
    if row.get("gk"):
        base.update(w=row.get("w") or 0, l=row.get("l") or 0,
                    gaa=row.get("gaa") or None, svp=row.get("svp") or None)
    else:
        base.update(g=row.get("g") or 0, a=row.get("a") or 0,
                    pts=row.get("pts") or (row.get("g") or 0) + (row.get("a") or 0),
                    pen=row.get("pim") or 0)
        for extra in ("sh", "gb", "ct", "to"):
            base[extra] = row.get(extra)
    return base


def ambiguous_phase(existing, incoming, separate_phases):
    # Older snapshots forced every NetFront season to "regular". A matching playoff
    # line might already be present under that label, even for distinct player IDs.
    if separate_phases or incoming["type"] != "playoffs":
        return False
    regular = (*identity.season_key(incoming)[:3], "regular")
    return any(identity.season_key(s) == regular and identity.line(s) == identity.line(incoming)
               for s in existing)


def merge_row(existing, new):
    """Fill a season row from NetFront without shrinking what we already have."""
    # A partial report cannot replace a longer one. Never synthesize a scoring
    # line from unrelated maxima (e.g. conference goals with full-season assists).
    if new["gp"] < existing["gp"]:
        return existing
    if new["gp"] == existing["gp"] and identity.line(existing) != identity.line(new):
        # Goalie and field statistics sometimes arrive on separate lines.
        if not (new.get("svp") or new.get("gaa") or existing.get("svp") or existing.get("gaa")):
            return existing
        if existing.get("svp") or existing.get("gaa"):
            for k in ("g", "a", "pts", "pen"):
                existing[k] = new[k]
    if new["gp"] > existing["gp"]:
        for k in ("gp", "gs", "g", "a", "pts", "sh", "gb", "ct", "to", "foW", "foA", "pen"):
            existing[k] = new.get(k)
    for k, value in new.items():
        if value is not None and (existing.get(k) is None or k in ("w", "l") and not existing.get(k)):
            existing[k] = value
    return existing


def seed_box_history(data, baseline):
    """Keep archived clubs and lines lacking a modern NetFront player ID.

    The sitemap can add evidence to these same players via match_import. A club
    that no longer has a page must not disappear from the historical record.
    """
    teams = {t["id"] for t in data["teams"]}
    leagues = {l["id"] for l in data["leagues"]}
    known = {p["id"]: p for p in data["players"]}
    added = 0
    for old in baseline["players"]:
        if any(i.startswith("netfront:") for i in identity.source_identities(old)):
            continue
        box = [s for s in old["seasons"] if s["leagueId"].startswith("nf-")]
        if not box or not all(s["leagueId"] in leagues for s in box):
            continue
        current = known.get(old["id"])
        if current:
            if identity.name_key(current["name"]) != identity.name_key(old["name"]):
                continue
            dates = {identity.season_key(s) for s in current["seasons"]}
            if not any(identity.season_key(s) in dates for s in old["seasons"]):
                continue
            current["seasons"].extend(s for s in box if identity.season_key(s) not in dates)
            if old.get("careerLine"):
                current["careerLine"] = old["careerLine"]
        elif len(box) == len(old["seasons"]):
            data["players"].append(old)
        else:
            continue
        added += len(box)
    used = {s["teamId"] for p in data["players"] for s in p["seasons"]}
    for t in baseline["teams"]:
        if t["id"] in used and t["id"] not in teams and t["leagueId"] in leagues:
            data["teams"].append(t)
    report("netfront-archive", "retained", accepted=added)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=os.path.join(ROOT, ".scratch", "netfront-db.jsonl"))
    ap.add_argument("--bio", default=os.path.join(ROOT, ".scratch", "netfront-bio.jsonl"))
    ap.add_argument("--data", default=DATA, help="dataset to merge into (default public/data.json)")
    ap.add_argument("--ids-out", default=IDS)
    ap.add_argument("--baseline", help="Prior data.json for club IDs, routes and metadata")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--only", action="append", help="league id (repeatable)")
    args = ap.parse_args()

    data = load_data(args.data)
    prior = []
    if args.baseline:
        baseline = load_data(args.baseline)
        prior = baseline["teams"]
        if not args.only:
            for lg in baseline["leagues"]:
                if lg["id"].startswith("nf-") and not any(l["id"] == lg["id"] for l in data["leagues"]):
                    data["leagues"].append(lg)
            seed_box_history(data, baseline)
        del baseline
    leagues = {l["id"]: l for l in data["leagues"]}
    teams = {t["id"]: t for t in data["teams"]}
    teams_by_lg = defaultdict(list)
    for t in data["teams"]:
        teams_by_lg[t["leagueId"]].append(t)
    players = data["players"]
    by_name = defaultdict(list)
    for p in players:
        by_name[identity.name_key(p["name"])].append(p)

    # Only accept IDs carried by the profile. Old sidecars can point to reused slugs.
    by_nfid = {}
    for p in players:
        for value in identity.source_identities(p):
            if value.startswith("netfront:"):
                key = value.split(":", 1)[1]
                if key in by_nfid:
                    raise ValueError(f"Repeated NetFront identity {key}")
                by_nfid[key] = p

    bios = {}
    if os.path.exists(args.bio):
        for line in open(args.bio):
            try:
                b = json.loads(line)
            except Exception:  # noqa: BLE001
                continue
            if not b.get("error"):
                bios[str(b["npId"])] = b

    recs = []
    for line in open(args.source):
        r = json.loads(line)
        comp = r["competition"]
        if int(r["year"]) > SEASON or comp in EXCLUDE:
            continue
        if comp not in EXISTING and comp not in NEW_LEAGUES:
            continue
        lid = EXISTING.get(comp) or NEW_LEAGUES[comp][0]
        if args.only and lid not in args.only:
            continue
        recs.append((lid, r))

    # ---- leagues ----
    added_leagues = []
    for comp, (lid, name, short, level, typ, country, tier, strength) in NEW_LEAGUES.items():
        if lid in leagues or lid not in {league for league, _ in recs}:
            continue
        rec = {"id": lid, "name": name, "short": short, "level": level, "type": typ,
               "country": country, "tier": tier, "strength": strength}
        leagues[lid] = rec
        data["leagues"].append(rec)
        added_leagues.append(lid)

    # ---- teams ----
    for team in prior:
        if team["id"] not in teams:
            teams_by_lg[team["leagueId"]].append(team)

    def match_team(lid, rec):
        slug = rec["teamSlug"]
        pool = teams_by_lg.get(lid, [])
        for team in pool:
            if team["id"] == "t-" + slug or team["slug"] == slug:
                return team
        key = norm(rec["teamName"])
        names = {key, TEAM_ALIASES.get(key, key)}
        hits = [t for t in pool if norm(t["name"]) in names]
        if len(hits) == 1:
            return hits[0]
        if lid == "ncaa-d1":
            from ingest import d1_teams, key as school_key
            return d1_teams(pool).get(school_key(rec["teamName"]))
        return None

    added_teams = []
    club_team = {}
    for lid, rec in recs:
        slug = rec["teamSlug"]
        if (lid, slug) in club_team:
            continue
        t = match_team(lid, rec)
        if t is not None and t["id"] not in teams:
            teams[t["id"]] = t
            data["teams"].append(t)
            added_teams.append(t["id"])
        if t is None:
            tid = "t-" + slug
            if tid in teams:
                tid = "t-" + slug + "-2"
            t = {
                "id": tid, "name": rec["teamName"], "shortName": rec["teamName"],
                "slug": slug if "t-" + slug not in teams else slug + "-2",
                "leagueId": lid, "conference": leagues[lid]["name"] if lid in leagues else "",
                "colors": colors_for(rec["teamName"]), "record": None, "staff": [],
                "logo": None, "city": rec.get("city") or None,
            }
            teams[t["id"]] = t
            teams_by_lg[lid].append(t)
            data["teams"].append(t)
            added_teams.append(t["id"])
        club_team[lid, slug] = t

    # ---- player clusters (one person per NetFront id) ----
    clusters = defaultdict(list)
    for lid, rec in recs:
        t = club_team[lid, rec["teamSlug"]]
        for row in rec["rows"]:
            if not row.get("gp"):
                # a roster listing with no games played; it would add a hollow
                # season to the page without adding a stat line
                continue
            if not row.get("npId"):
                raise ValueError(f"NetFront row lacks player ID: {rec['teamSlug']} {row['name']}")
            key = str(row["npId"])
            clusters[key].append((lid, rec, t, row))

    league_types = {lid: lg["type"] for lid, lg in leagues.items()}
    created, matched, merged_rows, new_rows = [], 0, 0, 0
    created_set = set()
    unmatched_names = 0
    phase_review = []
    for key, rows in clusters.items():
        name = rows[0][3]["name"]
        source = f"netfront:{key}"
        holders = by_name.get(identity.name_key(name), [])
        known = by_nfid.get(key)
        bio = bios.get(key, {})
        dob = bio.get("dob") or ""
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", dob):
            dob = ""
        player = identity.match_import(
            [known] if known else holders, name, {t["id"] for _, _, t, _ in rows},
            source=source, dob=dob, position="G" if any(r.get("gk") for _, _, _, r in rows) else "R",
            year=max(rec["year"] for _, rec, _, _ in rows))
        if known and player is None:
            raise ValueError(f"Conflicting NetFront identity {key}")
        if holders and player is None:
            unmatched_names += 1
        if player is not None:
            matched += 1
            by_nfid[key] = player
        else:
            is_goalie = any(r.get("gk") for _, _, _, r in rows)
            position = "G" if is_goalie else "R"
            player = new_player(key, rows[0][3]["name"], position, rows)
            players.append(player)
            by_name[identity.name_key(player["name"])].append(player)
            by_nfid[key] = player
            created.append(player["id"])
            created_set.add(player["id"])

        identity.remember(player, source)
        if dob and not player.get("dob"):
            player["dob"] = dob
        # seasons
        index = {(s.get("season"), s.get("teamId"), s.get("leagueId"), s.get("type"))
                 for s in player.get("seasons", [])}
        for lid, rec, t, row in rows:
            bio = bios.get(key, {})
            position = "G" if row.get("gk") else pos_from_bio(bio, lid, league_types.get(lid))
            new = season_row(lid, t["id"], rec["year"], row, position, rec["phase"])
            k = (new["season"], new["teamId"], new["leagueId"], new["type"])
            if k not in index and ambiguous_phase(player["seasons"], new, data["meta"].get("separatePhases")):
                phase_review.append({"source": source, "slug": player["slug"], "incoming": new})
                continue
            if k in index:
                for s in player["seasons"]:
                    if (s.get("season"), s.get("teamId"), s.get("leagueId"), s.get("type")) == k:
                        merge_row(s, new)
                        merged_rows += 1
                        break
            else:
                player.setdefault("seasons", []).append(new)
                index.add(k)
                new_rows += 1

        # bio fills, only into empty fields
        bio = bios.get(key)
        if bio:
            if not player.get("heightIn") and bio.get("heightIn"):
                player["heightIn"] = bio["heightIn"]
            if not player.get("weightLb") and bio.get("weightLb"):
                player["weightLb"] = bio["weightLb"]
            if not player.get("highSchool") and bio.get("highSchool"):
                player["highSchool"] = bio["highSchool"]
            if not player.get("hometown") and bio.get("hometown"):
                player["hometown"] = ", ".join(filter(None, (bio["hometown"], bio.get("region"))))
            if player.get("position") in (None, "", "R") and bio.get("code"):
                player["position"] = bio["code"]
                player["positionName"] = POS_LABEL.get(bio["code"], player.get("positionName", ""))

    # ---- latest club / league, season count ----
    # Only a record this pass created takes its headline club from NetFront; an
    # existing record keeps the club our own import assigned him.
    for p in players:
        rows = [s for s in p.get("seasons", []) if s.get("season")]
        if not rows:
            continue
        rows.sort(key=lambda s: s["season"])
        last = rows[-1]
        if p["id"] in created_set and last.get("teamId") and last.get("leagueId"):
            p["teamId"] = last["teamId"]
            p["leagueId"] = last["leagueId"]
        p["seasons"].sort(key=lambda s: s.get("season") or "")

    # ---- slugs: one holder per URL, and no club left empty ----
    # data.json's slugs are the site's routes, so an existing record keeps his
    # slug and a collision is resolved in favour of the record that is richer
    # (a photo, then a longer career) — the importer's own rule.
    order = sorted(players, key=lambda p: (p["id"] in created_set,
                                           0 if p.get("photo") else 1,
                                           -len(p.get("seasons", [])),
                                           p["id"]))
    used = set()
    for p in order:
        base = p["slug"] or slugify(p["name"])
        slug, k = base, 2
        while slug in used:
            slug = f"{base}-{k}"
            k += 1
        p["slug"] = slug
        used.add(slug)

    team_has_player = {s.get("teamId") for p in players for s in p.get("seasons", [])}
    for tid in list(added_teams):
        if tid not in team_has_player:
            teams.pop(tid, None)
            data["teams"] = [t for t in data["teams"] if t["id"] != tid]
            added_teams.remove(tid)

    report("netfront-import", "parsed", raw=len(clusters), matched=matched, created=len(created),
           ambiguous=unmatched_names, phaseReview=len(phase_review), added=new_rows)
    # ---- report ----
    row_total = sum(len(p.get("seasons", [])) for p in players)
    print(f"leagues   {len(data['leagues'])} (+{len(added_leagues)}: {', '.join(added_leagues) or '—'})")
    print(f"teams     {len(data['teams'])} (+{len(added_teams)})")
    print(f"players   {len(players)} (+{len(created)})   matched to a record: {matched}")
    print(f"rows      {row_total}   added {new_rows}, refreshed {merged_rows}")
    print(f"ambiguous names left to a new record: {unmatched_names}")
    per_lg = defaultdict(lambda: [0, 0])
    for lid, rec in recs:
        per_lg[lid][0] += 1
        per_lg[lid][1] += len(rec["rows"])
    for lid, (clubs, rows) in sorted(per_lg.items(), key=lambda kv: -kv[1][1]):
        print(f"  {lid:28} {clubs:4} club-seasons {rows:6} rows")

    print(f"legacy phase overlaps deferred: {len(phase_review)}")
    if not recs:
        raise ValueError("No recognized NetFront competition rows")
    if not args.apply:
        print("\ndry run — nothing written. Re-run with --apply.")
        return

    backup = os.path.join(ROOT, f".scratch/data.before-netfront-{time.strftime('%Y%m%d-%H%M%S')}.json")
    os.makedirs(os.path.dirname(backup), exist_ok=True)
    shutil.copy2(args.data, backup)
    with open(backup + ".phase-review.json", "w") as review:
        json.dump(phase_review, review, indent=2)
    data["meta"]["generated"] = time.strftime("%Y-%m-%d")
    src = "NetFront lacrosse database (netfrontsports.com/lacrosse): 2012-2026 club seasons, player ids, NCAA bios"
    if src not in data["meta"].setdefault("sources", []):
        data["meta"]["sources"].append(src)
    with open(args.data, "w") as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
    os.makedirs(os.path.dirname(args.ids_out) or ".", exist_ok=True)
    json.dump({k: v["id"] for k, v in by_nfid.items()}, open(args.ids_out, "w"))
    print(f"\nwrote {args.data} ({os.path.getsize(args.data) / 1e6:.1f} MB), backup {backup}")


POS_LABEL = {"A": "Attack", "M": "Midfield", "D": "Defense", "G": "Goalie",
             "FO": "Faceoff", "LSM": "Long Stick Midfield", "F": "Forward",
             "T": "Transition", "R": "Runner"}


def pos_from_bio(bio, league_id, league_type):
    code = (bio or {}).get("code")
    if code:
        return code
    return "R"


def colors_for(name):
    """Deterministic two-colour palette, same idea as the importer's."""
    palette = [("#0B3D91", "#C8A951"), ("#00356B", "#7AB800"), ("#A6192E", "#111111"),
               ("#004B23", "#F2A900"), ("#1D2A57", "#5AC8FA"), ("#00573F", "#FFFFFF"),
               ("#7A1FA2", "#000000"), ("#00A3AD", "#000000"), ("#111111", "#F47B20")]
    return list(palette[sum(ord(c) for c in name) % len(palette)])


def new_player(key, name, position, rows):
    name = smart_case(name)
    parts = (name or "").split()
    first = parts[0] if parts else ""
    last = " ".join(parts[1:]) if len(parts) > 1 else ""
    seasons = [r[1]["year"] for r in rows]
    last_year = max(seasons) if seasons else 0
    slug = slugify(name)
    return {
        "id": f"p-nf-{key}" if key.isdigit() else "p-nf-" + slug,
        "slug": slug,
        "firstName": first,
        "lastName": last,
        "name": name,
        "position": position,
        "positionName": POS_LABEL.get(position, ""),
        "heightIn": None,
        "weightLb": None,
        "birthplace": {"city": "", "state": "", "country": ""},
        "classYear": None,
        "gradYear": None,
        "teamId": None,
        "leagueId": None,
        "jersey": None,
        "status": "Active" if last_year >= SEASON - 1 else "Inactive",
        "scouting": {"report": "", "author": "", "date": "", "grades": {}},
        "seasons": [],
        "photo": None,
        "experience": 0,
        "highSchool": "",
    }


def slugify(name):
    s = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s or "player"


def smart_case(name):
    """The feed prints some names in caps (JOEY SPALLINA); the site does not."""
    if not name or name != name.upper():
        return name
    small = {"de", "del", "van", "von", "der", "la", "le", "di", "da"}
    out = []
    for i, w in enumerate(name.split()):
        if i and w.lower() in small:
            out.append(w.lower())
        elif "-" in w:
            out.append("-".join(p.capitalize() for p in w.split("-")))
        else:
            out.append(w.capitalize())
    return " ".join(out)


if __name__ == "__main__":
    sys.exit(main())
