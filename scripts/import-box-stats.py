#!/usr/bin/env python3
"""Merge a complete, phase-checked box collection into a staged LAXDB snapshot."""
import argparse
import csv
import importlib
import json
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

import box_mapping
import gamesheet
import player_identity as identity
import positions
from ingest import SEASON, report, write_json

collector = importlib.import_module("collect-box-stats")
legacy = importlib.import_module("import-gamesheet-season")
YEAR = str(SEASON)
RMLL = "nf-rmll-junior-a"


def read_lines(path):
    with path.open() as stream:
        return [json.loads(line) for line in stream]


def key(row):
    return row["leagueId"], row["teamId"], row["type"]


def check_collection(teams, coverage, players, official, previous=None):
    """Never interpret a failed, truncated or wrong-season response as a replacement."""
    expected = {(t["leagueId"], t["teamId"], phase): t for t in teams
                for phase in collector.PHASES.values()}
    if not teams or len(expected) != len(coverage) or {key(c) for c in coverage} != expected.keys():
        raise ValueError("Incomplete team/phase coverage")
    seen = set()
    counts = Counter()
    goals = Counter()
    for row in players:
        k = key(row)
        ident = (k, row["role"], row["playerId"])
        if (ident in seen or k not in expected or row["year"] != expected[k].get("year", SEASON)
                or row["gsSeasonId"] != expected[k]["gsSeasonId"]
                or row["gsTeamId"] != expected[k]["gsTeamId"]
                or not row["playerId"].isdigit() or row["role"] not in ("players", "goalies")):
            raise ValueError(f"Invalid GameSheet observation at {k}")
        seen.add(ident)
        counts[k, row["role"]] += 1
        goals[k] += row["stats"]["g"]
    held = set()
    current = {}
    for c in coverage:
        k = key(c)
        if (any(str(c.get(f)) != str(expected[k].get(f)) for f in ("year", "gsSeasonId", "gsTeamId"))
                or not c["teamGP"] or int(c["teamGP"]) < 0
                or (not int(c["teamGP"]) and (int(c["skaters"]) or int(c["goalies"])))
                or (int(c["teamGP"]) and not (counts[k, "players"] and counts[k, "goalies"]))
                or counts[k, "players"] != int(c["skaters"]) or counts[k, "goalies"] != int(c["goalies"])
                or goals[k] != int(c["playerGoals"])):
            raise ValueError(f"Truncated GameSheet coverage at {k}")
        current["/".join(k)] = int(c["teamGP"])
        if int(c["teamGoals"]) != goals[k]:
            # A legacy 'regular' row may include playoffs. Hold both phases together.
            held.add(c["teamId"])
    if {c["leagueId"] for c in coverage if c["type"] == "regular" and int(c["teamGP"])} != {t["leagueId"] for t in teams}:
        raise ValueError("No regular-season games for a mapped league")
    if any(r["leagueId"] != RMLL or key(r) not in expected
           or r["year"] != expected[key(r)].get("year", SEASON) for r in official):
        raise ValueError("Unexpected Sportzsoft competition or season")
    if {key(c) for c in coverage if c["leagueId"] == RMLL and int(c["teamGP"])} != {key(r) for r in official}:
        raise ValueError("Incomplete Sportzsoft team coverage")
    for club_phase, games in (previous or {}).items():
        if current.get(club_phase, -1) < games:
            raise ValueError(f"GameSheet team games regressed at {club_phase}")
    return held, current


def season_line(row, official=None):
    s = (official or row)["stats"]
    line = dict(season=str(row["year"]), teamId=row["teamId"], leagueId=row["leagueId"], type=row["type"],
                gp=int(s["gp"]), g=int(s["g"]), a=int(s["a"]), pts=int(s["pts"]),
                pen=float(s["pim"]) if "pim" in s else None, gs=None, sh=None,
                gb=None, to=None, ct=None, foW=None, foA=None, min=0, ga=0, sv=0, w=0, l=0)
    if line["gp"] <= 0 or line["pts"] != line["g"] + line["a"] or min(line["g"], line["a"], line["pen"] or 0) < 0:
        raise ValueError("Invalid box scoring totals")
    if row["role"] == "goalies":
        if official:
            line.update(min=int(s["min"]), ga=int(s["ga"]), sv=int(s["sv"]),
                        gaa=float(s["gaa"]), svp=float(s["sv%"]) / 100, w=None, l=None)
        else:
            # Some clubs record goals but no shots against. Never infer negative saves.
            tracked = s["sa"] > 0 and s["sa"] >= s["ga"]
            line.update(min=s["ice_time"], ga=s["ga"], sv=s["sa"] - s["ga"] if tracked else None,
                        gs=s["gs"], w=s["wins"], l=s["losses"], gaa=s["gaa"],
                        svp=s["svpct"] if tracked else None)
    return line


def name(row):
    return legacy.pretty_name(gamesheet.full_name(row))


def widget_key(row):
    return key(row), row["role"], gamesheet.name_key(row["name"] if "gsTeamId" not in row else name(row))


def new_player(row, display, slugs):
    pid = row["playerId"]
    slug = legacy.slugify(display)
    if slug in slugs:
        slug += "-gs-" + pid
    if slug in slugs:
        raise ValueError("Conflicting GameSheet slug")
    slugs.add(slug)
    first, _, last = display.partition(" ")
    pos = "G" if row["role"] == "goalies" else positions.resolve(row["positions"]) or "R"
    return dict(id="p-gs-" + pid, slug=slug, name=display, firstName=first, lastName=last,
                leagueId=row["leagueId"], teamId=row["teamId"], position=pos,
                positionName=positions.POS_LABEL[pos], status="Active", seasons=[],
                birthplace={"city": "", "state": "", "country": ""},
                scouting={"report": "", "author": "", "date": "", "grades": {}})


def enrich(player, row):
    # Birth date is matching evidence only. Never publish the raw roster or external asset URLs.
    for k, value in (("heightIn", gamesheet.parse_height(row.get("height"))),
                     ("weightLb", gamesheet.parse_weight(row.get("weight"))),
                     ("hometown", (row.get("hometown") or "").strip()), ("hand", row.get("shoots"))):
        if value and not player.get(k):
            player[k] = value
    if player["teamId"] == row["teamId"]:
        jersey = str(row.get("jersey") or "")
        if not player.get("jersey") and jersey.isdigit() and int(jersey) < 100:
            player["jersey"] = int(jersey)
        pos = positions.resolve(row["positions"])
        if pos and player.get("position") in ("", "R"):
            player.update(position=pos, positionName=positions.POS_LABEL[pos])


def merge(data, teams, rows, official, held, review=None):
    by_name = defaultdict(list)
    owners = {}
    for player in data["players"]:
        by_name[identity.name_key(player["name"])].append(player)
        for source in identity.source_identities(player):
            if source.startswith("gamesheet:") and source in owners:
                raise ValueError("Duplicate GameSheet identity in snapshot")
            owners[source] = player
    slugs = {p["slug"] for p in data["players"]} | set(data["meta"].get("playerAliases", {}))
    local = {t["id"] for t in data["teams"]}
    leagues = {l["id"]: l["name"] for l in data["leagues"]}
    mapped = {t["teamId"]: t for t in teams}
    widgets = defaultdict(list)
    for r in official:
        widgets[widget_key(r)].append(r)
    names = Counter(widget_key(r) for r in rows if r["leagueId"] == RMLL)
    # Multiple provider IDs for a name, or two roles, can describe overlapping
    # appearances. Hold both phases so an old combined row is never counted twice.
    collisions = Counter((key(r), identity.name_key(name(r))) for r in rows)
    ambiguous = {(r["teamId"], identity.name_key(name(r))) for r in rows
                 if collisions[key(r), identity.name_key(name(r))] > 1}
    unconfirmed = {(r["teamId"], r["playerId"]) for r in rows if r["leagueId"] == RMLL
                   and (names[widget_key(r)] != 1 or len(widgets[widget_key(r)]) != 1)}
    groups = defaultdict(list)
    counts = Counter()

    def defer(row, reason):
        counts[reason] += 1
        if review is not None:
            review.append([reason, *key(row), row["role"], row["playerId"]])

    for r in rows:
        if r["teamId"] in held:
            defer(r, "team_held")
            continue
        if (r["teamId"], identity.name_key(name(r))) in ambiguous:
            defer(r, "ambiguous_club_name")
            continue
        widget = None
        if r["leagueId"] == RMLL:
            k = widget_key(r)
            if (r["teamId"], r["playerId"]) in unconfirmed:
                defer(r, "rmll_unconfirmed")
                continue
            widget = widgets[k][0]
        groups[r["playerId"]].append((r, season_line(r, widget)))

    changed = {}
    claimed = set()
    for pid, observations in sorted(groups.items()):
        row = observations[0][0]
        display = name(row)
        source = "gamesheet:" + pid
        candidates = by_name[identity.name_key(display)]
        tids = {r["teamId"] for r, _ in observations}
        dob = (row.get("birthdate") or "")[:10]
        if not display or any(name(r) != display for r, _ in observations):
            for r, _ in observations:
                defer(r, "name_held")
            continue
        player = identity.match_import([owners[source]] if source in owners else candidates, display,
                                       tids, dob=dob, source=source, year=row["year"])
        if not player:
            if candidates or source in owners:
                for r, _ in observations:
                    defer(r, "identity_held")
                continue
            player = new_player(row, display, slugs)
            by_name[identity.name_key(display)].append(player)
            data["players"].append(player)
            counts["created"] += 1
        regular = {r["teamId"] for r, _ in observations if r["type"] == "regular"}
        for r, line in observations:
            tid = r["teamId"]
            if tid not in regular and any(identity.season_key(s) == (line["season"], tid, r["leagueId"], "regular")
                                          for s in player["seasons"]):
                # Legacy data sometimes filed a playoff-only appearance as regular.
                defer(r, "phase_held")
                continue
            if tid not in local:
                t = mapped[tid]
                slug = tid.removeprefix("t-")
                data["teams"].append(dict(id=tid, name=t["name"], shortName=t["name"], slug=slug,
                                          leagueId=t["leagueId"], conference=leagues[t["leagueId"]],
                                          colors=["#5B6472", "#8A93A3"]))
                local.add(tid)
            sk = identity.season_key(line)
            if (player["id"], sk) in claimed:
                raise ValueError(f"Two GameSheet identities claim a single player line at {sk}")
            claimed.add((player["id"], sk))
            if line["season"] == "2026" and tid == "t-ojll-kitchener-kodiaks" and tid in regular:
                # The old alias carried combined totals beside the renamed club.
                player["seasons"][:] = [s for s in player["seasons"] if identity.season_key(s) !=
                                        ("2026", "t-ojll-kitchener-waterloo", "nf-ojll", "regular")]
                if player["teamId"] == "t-ojll-kitchener-waterloo":
                    player["teamId"] = tid
            old = next((s for s in player["seasons"] if identity.season_key(s) == sk), None)
            if old and old["gp"] == line["gp"]:
                for field in ("sh", "gb", "ct", "to", "foW", "foA", "gs"):
                    if line[field] is None:
                        line[field] = old.get(field)
            if old != line:
                if old is None:
                    player["seasons"].append(line)
                    counts["added"] += 1
                else:
                    old.clear()
                    old.update(line)
                    counts["updated"] += 1
                changed[player["id"]] = player
            identity.remember(player, source)
            enrich(player, r)
            counts["accepted"] += 1

    for p in changed.values():
        # The last row drives the player card. Prefer the primary team's regular season.
        p["seasons"].sort(key=lambda s: (str(s["season"]), s["teamId"] == p["teamId"], s["type"] == "regular"))
        if p.get("careerLine"):
            league = [s for s in p["seasons"] if s["leagueId"] == p["leagueId"]]
            if league:
                p["careerLine"] = {k: sum(s.get(k) or 0 for s in league)
                                   for k in ("gp", "g", "a", "pts", "pen", "w", "l")}
                p["careerLine"]["seasons"] = len({s["season"] for s in league})
    return counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--baseline", type=Path, help="last publication when rebuilding from scratch")
    args = parser.parse_args()
    data = json.loads(args.data.read_text())
    if data["meta"]["season"] != YEAR or (args.source / "errors.txt").exists():
        raise SystemExit("Wrong season or incomplete box collection")
    teams = box_mapping.validate(box_mapping.read_map(args.source / "teams.csv"))
    with (args.source / "coverage.csv").open() as stream:
        coverage = list(csv.DictReader(stream))
    rows = read_lines(args.source / "gamesheet.jsonl")
    official = read_lines(args.source / "sportzsoft.jsonl")
    baseline = json.loads(args.baseline.read_text()) if args.baseline else data
    prior = baseline["meta"]
    previous = box_mapping.check_transition(prior, teams, baseline["teams"])
    del baseline
    held, data["meta"]["boxTeamGames"] = check_collection(teams, coverage, rows, official, previous)
    if teams != box_mapping.read_map(box_mapping.SEED):
        data["meta"]["boxTeamMap"] = teams
    else:
        data["meta"].pop("boxTeamMap", None)
    review = []
    counts = merge(data, teams, rows, official, held, review)
    with (args.source / "held.csv").open("w") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(["reason", "leagueId", "teamId", "type", "role", "playerId"])
        writer.writerows(review)
    if counts["accepted"] + len(review) != len(rows):
        raise ValueError("Unaccounted GameSheet observations")
    print("Held for goal reconciliation:", ", ".join(sorted(held)))
    print("Box refresh:", dict(counts))
    accepted = Counter(r["leagueId"] for r in rows) - Counter(r[1] for r in review)
    if set(accepted) != box_mapping.LEAGUES.keys():
        raise SystemExit("No verified box stats for one or more leagues")
    report("box", "staged", years={t["leagueId"]: t["year"] for t in teams}, held=sorted(held), **counts)
    for label in ("GameSheet Stats (box, regular season and playoffs)", "RMLL Junior A statistics (Sportzsoft)"):
        if label not in data["meta"]["sources"]:
            data["meta"]["sources"].append(label)
    if args.data.read_text() != json.dumps(data, separators=(",", ":")):
        data["meta"]["generated"] = datetime.now(timezone.utc).date().isoformat()
        write_json(args.data, data)


if __name__ == "__main__":
    main()
