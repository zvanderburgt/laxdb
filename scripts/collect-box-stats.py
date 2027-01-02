#!/usr/bin/env python3
"""Stage GameSheet, NetFront and RMLL stats by phase. Never publish or merge."""
import argparse
import csv
import importlib
import json
import re
import tempfile
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import box_mapping

from gamesheet import GameSheet, name_key
from ingest import SEASON
import rmll

nf = importlib.import_module("fetch-netfront-db")
ROOT = Path(__file__).resolve().parents[1]
LIMIT = 5000
PHASES = {"regular_season": "regular", "playoff": "playoffs"}


def fetch(gs, path):
    payload = gs._get(path)
    if not payload:
        raise ValueError("blocked" if gs.blocked else f"no response for {path}")
    rows = payload.get("data")
    if payload.get("status") != "success" or not isinstance(rows, list):
        raise ValueError(f"unexpected response for {path}")
    total = payload.get("total", (payload.get("meta") or {}).get("total"))
    if len(rows) >= LIMIT or (total is not None and int(total) != len(rows)):
        raise ValueError(f"possibly truncated response for {path}")
    return rows


def team_totals(divisions, teams, phase):
    totals = {}
    for division in divisions:
        for row in division["standings"]:
            team = row["team"]
            tid = str(team["id"])
            if row["gameType"] != phase or tid in totals or tid not in teams:
                raise ValueError(f"unexpected phase or team {tid}")
            if team["title"] != teams[tid]["name"]:
                raise ValueError(f"team changed at {tid}")
            totals[tid] = row["stats"]
    if totals.keys() != teams.keys():
        raise ValueError(f"missing teams {sorted(teams.keys() - totals.keys())}")
    return totals


def player_lines(teams, players, phase, role):
    """Use the stats attached to each club. A player can transfer mid-season."""
    seen = set()
    for player in players:
        pid = str(player["id"])
        if not pid.isdigit() or not player["teams"]:
            raise ValueError("missing GameSheet identity or club")
        if sum(t["stats"]["gp"] for t in player["teams"]) != player["stats"]["gp"]:
            raise ValueError(f"unallocated games for player {pid}")
        for club in player["teams"]:
            stats = club["stats"]
            # Unused roster slots include Elora's former Junior B entry.
            if stats["gp"] == 0:
                continue
            tid = str(club["id"])
            if tid not in teams or (tid, pid) in seen or club["title"] != teams[tid]["name"]:
                raise ValueError(f"unexpected club or duplicate player at {tid}")
            seen.add((tid, pid))
            yield {**teams[tid], "year": teams[tid].get("year", SEASON), "playerId": pid, "type": PHASES[phase],
                   "role": role, "stats": stats, "jersey": club.get("jersey"),
                   "positions": club.get("positions"), "teamLogo": club.get("logo"),
                   **{k: player.get(k) for k in ("firstName", "lastName", "height", "weight",
                                                "birthdate", "hometown", "photoUrl")}}


def collect_phase(gs, teams, sid, phase, divisions=None):
    # The two endpoints silently ignore each other's filter parameter.
    if divisions is None:
        divisions = fetch(gs, f"/api/standings/{sid}?type={phase}")
    if phase == "playoff" and not any(d["standings"] for d in divisions):
        # Some seasons have no playoff division yet. Require empty player tables too.
        totals = {tid: {"GP": 0, "GF": 0} for tid in teams}
    else:
        totals = team_totals(divisions, teams, phase)
    grouped = defaultdict(list)
    for role in ("players", "goalies"):
        path = f"/api/{role}/standings/{sid}?limit={LIMIT}&gameType={phase}"
        for row in player_lines(teams, fetch(gs, path), phase, role):
            tid = row["gsTeamId"]
            if not 0 < row["stats"]["gp"] <= totals[tid]["GP"]:
                raise ValueError(f"impossible games played at {tid}")
            grouped[tid].append(row)
    summary = []
    for tid, team in teams.items():
        rows = grouped[tid]
        skaters = sum(r["role"] == "players" for r in rows)
        goalies = len(rows) - skaters
        if totals[tid]["GP"] and not (skaters and goalies):
            raise ValueError(f"missing player or goalie table at {tid}")
        goals = sum(r["stats"]["g"] for r in rows)
        summary.append({**team, "type": PHASES[phase], "teamGP": totals[tid]["GP"],
                        "teamGoals": totals[tid]["GF"], "playerGoals": goals,
                        "skaters": skaters, "goalies": goalies})
    return [r for rows in grouped.values() for r in rows], summary


def shooting_hands(page, sid):
    """Read only the skater SH column with a player link. CT is a goalie's catch hand."""
    for table in re.findall(r"<table\b[^>]*>(.*?)</table>", page, re.S):
        headers = [nf.clean(c) for c in re.findall(r"<th\b[^>]*>(.*?)</th>", table, re.S)]
        if "SH" not in headers:
            continue
        column = headers.index("SH")
        result = {}
        for tr in re.findall(r"<tr\b[^>]*>(.*?)</tr>", table, re.S):
            match = re.search(rf'href="/seasons/{sid}/players/(\d+)"', tr)
            cells = nf.cells(tr)
            if match and len(cells) > column and cells[column] in ("Left", "Right"):
                result[match[1]] = cells[column][0]
        return result
    raise ValueError("missing skater roster")


def netfront(team, competition):
    slug = team["netfrontSlug"]
    year = team.get("year", SEASON)
    head, records = nf.fetch_team(slug, year)
    if not head.get("name"):
        raise ValueError("missing team header")
    found = {}
    for record in records:
        # Even a 'Regular' row can be a Mann Cup record.
        if record["competition"] != competition or record["year"] != year:
            continue
        phase = record["phase"].lower()
        if phase not in PHASES.values() or phase in found or record["teamSlug"] != slug:
            raise ValueError(f"unexpected team or phase {phase}")
        rows = [p for p in record["rows"] if p["gp"] > 0]
        keys = {(p["npId"], p["gk"]) for p in rows}
        if len(keys) != len(rows) or any(not pid for pid, _ in keys):
            raise ValueError(f"invalid player IDs in {phase}")
        if rows:
            found[phase] = dict(record, rows=rows, teamId=team["teamId"], leagueId=team["leagueId"])
    return found


def compare(players, record, official):
    """Compare unique skater names within one team and phase. Never merge identities."""
    gs, other, widget = defaultdict(list), defaultdict(list), defaultdict(list)
    for row in players:
        if row["role"] == "players":
            gs[name_key(f"{row['firstName']} {row['lastName']}")].append(row["stats"])
    for row in record["rows"]:
        if not row["gk"]:
            other[name_key(row["name"])].append(row)
    for row in official:
        if row["role"] == "players":
            widget[name_key(row["name"])].append(row["stats"])
    same = different = confirmed = 0
    fields = ("gp", "g", "a", "pts", "pim")
    for key in gs.keys() & other.keys():
        if not key or len(gs[key]) != 1 or len(other[key]) != 1:
            continue
        if all(gs[key][0][k] == other[key][0][k] for k in fields):
            same += 1
        else:
            different += 1
            if len(widget[key]) == 1 and all(widget[key][0][k] == str(other[key][0][k]) for k in fields):
                confirmed += 1
    return same, different, confirmed


def collect(gs, teams, regular=None):
    sid, = {t["gsSeasonId"] for t in teams.values()}
    if regular is None:
        info = gs.season_info(int(sid)) or {}
        team = next(iter(teams.values()))
        if (str(info.get("id")) != sid or team.get("leagueId") not in box_mapping.LEAGUES
                or not box_mapping.matches(info, team["leagueId"], team["year"])):
            raise ValueError("unconfirmed public box season")
    lines, summary = [], []
    for phase in PHASES:
        players, totals = collect_phase(gs, teams, sid, phase, regular if phase == "regular_season" else None)
        lines.extend(players)
        summary.extend(totals)
    return lines, summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rosters", action="store_true", help="also read skater throwing hands")
    parser.add_argument("--alternatives", action="store_true", help="check backup sources even if GameSheet succeeds")
    parser.add_argument("--out", type=Path, help="new private directory for this run")
    parser.add_argument("--baseline", type=Path, default=ROOT / "public/data.json",
                        help="last publication with verified GameSheet identities")
    args = parser.parse_args()
    snapshot = json.loads(args.baseline.read_text())
    leagues = {l["id"]: l["name"] for l in snapshot["leagues"]}
    directory = snapshot["teams"]
    prior = box_mapping.previous_map(snapshot["meta"])
    through = datetime.now(timezone.utc).year
    del snapshot
    scratch = ROOT / ".scratch"
    scratch.mkdir(exist_ok=True)
    out = args.out
    if out:
        out.mkdir(mode=0o700)
    else:
        out = Path(tempfile.mkdtemp(prefix=f"box-{SEASON}-", dir=scratch))
    print(out, flush=True)
    errors, coverage, records, lines, official = [], [], [], [], []
    # Never reuse a stale or all-game response as a phase observation.
    with tempfile.TemporaryDirectory(dir=out) as cache:
        gs = GameSheet(cache, delay=1, refresh=True)
        mapped = []
        for league in box_mapping.LEAGUES:
            prior_clubs = [t for t in prior if t["leagueId"] == league]
            try:
                clubs, regular = box_mapping.discover(gs, fetch, league, prior_clubs, directory, through)
            except (ValueError, TypeError, KeyError) as exc:
                (out / "errors.txt").write_text(f"{league}: {exc}\n")
                raise SystemExit(f"GameSheet mapping failed for {league}: {exc}") from exc
            mapped.extend(clubs)
            teams = {t["gsTeamId"]: t for t in clubs}
            year = clubs[0]["year"]
            print(f"{league}: {year} season {clubs[0]['gsSeasonId']}, {len(teams)} clubs", flush=True)
            try:
                current, summary = collect(gs, teams, regular)
            except (ValueError, TypeError, KeyError) as exc:
                errors.append(f"{league}: {exc}")
                current = []
                summary = [{**t, "type": phase, "teamGP": "", "teamGoals": "", "playerGoals": "",
                            "skaters": "", "goalies": ""} for t in teams.values() for phase in PHASES.values()]
            check_others = args.alternatives or not current
            if league == "nf-rmll-junior-a":
                try:
                    active = {r["type"] for r in summary if r["teamGP"]}
                    official = rmll.collect(year, clubs, active)
                except (OSError, ValueError, KeyError) as exc:
                    errors.append(f"Sportzsoft: {exc}")
            backup, hands = {}, {}
            for tid, team in teams.items():
                if current and args.rosters and not gs.blocked:
                    time.sleep(1)
                    sid = team["gsSeasonId"]
                    try:
                        page = gs.page(f"/seasons/{sid}/teams/{tid}/roster")
                        hands[tid] = shooting_hands(page or "", sid)
                    except ValueError as exc:
                        errors.append(f"{league} roster {tid}: {exc}")
                if team["netfrontSlug"] and check_others:
                    try:
                        time.sleep(.5)
                        backup[tid] = netfront(team, leagues[league])
                        records.extend(backup[tid].values())
                    except (OSError, ValueError, RuntimeError, KeyError) as exc:
                        errors.append(f"{league} NetFront {tid}: {exc}")
            by_phase = defaultdict(list)
            for row in current:
                by_phase[row["gsTeamId"], row["type"]].append(row)
                if row["role"] == "players":
                    row["shoots"] = hands.get(row["gsTeamId"], {}).get(row["playerId"])
            for row in summary:
                tid = row["gsTeamId"]
                other = backup.get(tid, {}).get(row["type"])
                row["netfrontLines"] = len(other["rows"]) if other else ""
                widget = [p for p in official if (p["teamId"], p["type"]) == (row["teamId"], row["type"])]
                row["sportzsoftLines"] = len(widget) or ""
                row["same"] = row["different"] = row["disputesMatchingNetFront"] = ""
                if other and current:
                    same, diff, confirmed = compare(by_phase[tid, row["type"]], other, widget)
                    row.update(same=same, different=diff, disputesMatchingNetFront=confirmed if widget else "")
                row["review"] = ", ".join(reason for reason, flag in (
                    ("missing team ID", not row["teamId"]), ("GameSheet unavailable", not current),
                    ("NetFront disagreement", row["different"]),
                    ("goal difference", row["teamGoals"] != row["playerGoals"])) if flag)
            lines.extend(current)
            coverage.extend(summary)
            print(f"{league}: {len(current)} GameSheet lines, {len(backup)} NetFront teams checked", flush=True)

    box_mapping.validate(mapped)
    with (out / "teams.csv").open("w") as stream:
        writer = csv.DictWriter(stream, fieldnames=mapped[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(mapped)
    for filename, rows in (("netfront", records), ("gamesheet", lines), ("sportzsoft", official)):
        with (out / f"{filename}.jsonl").open("w") as stream:
            for row in rows:
                print(json.dumps(row, ensure_ascii=False), file=stream)
    with (out / "coverage.csv").open("w") as stream:
        writer = csv.DictWriter(stream, fieldnames=coverage[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(coverage)
    print(f"{len(lines)} GameSheet lines. {sum(bool(r['review']) for r in coverage)} team phases for review.")
    if errors:
        (out / "errors.txt").write_text("\n".join(errors) + "\n")
        raise SystemExit("\n".join(errors))


if __name__ == "__main__":
    main()
