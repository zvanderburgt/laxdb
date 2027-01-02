"""Integrity checks over the published dataset. Prints only problems."""
import argparse
import ingest
import mcla
import json
import sys
from pathlib import Path
from player_identity import season_key, source_identities
from collections import Counter

parser = argparse.ArgumentParser()
parser.add_argument("--directory", type=Path, default=Path(__file__).resolve().parents[1] / "public")
parser.add_argument("--baseline", type=Path, help="last good data.json")
args = parser.parse_args()
D = json.loads((args.directory / "data.json").read_text())
games = json.loads((args.directory / "games.json").read_text())
players, teams = D["players"], D["teams"]
team_ids = {t["id"] for t in teams}
league_ids = {l["id"] for l in D["leagues"]}

issues = Counter()
examples = {}


def note(kind, detail):
    issues[kind] += 1
    examples.setdefault(kind, detail)


def require_unique(label, values):
    for key, count in Counter(values).items():
        if not key or count > 1:
            note(label, str(key))


require_unique("duplicate player id", (p["id"] for p in players))
require_unique("duplicate team id", (t["id"] for t in teams))
require_unique("duplicate league id", (l["id"] for l in D["leagues"]))
require_unique("duplicate provider identity", (i for p in players for i in source_identities(p)))
if not players or not teams or not league_ids:
    note("empty dataset", "no rows")
for pid in games.keys() - {p["id"] for p in players}:
    note("unassigned game log", pid)
for p in players:
    require_unique("duplicate season", (season_key(s) for s in p["seasons"]))
    for row in p["seasons"]:
        if row["leagueId"] not in league_ids or row["type"] not in ("regular", "playoffs"):
            note("invalid competition or phase", p["slug"])
        if not str(row["season"]).isdigit() or not 1800 <= int(row["season"]) <= 2100:
            note("invalid year", p["slug"])


def coverage(data):
    counts = Counter()
    for p in data["players"]:
        for field in ("photo", "heightIn", "weightLb", "dob", "hand", "highSchool", "hometown", "careerLine"):
            if p.get(field):
                counts[field] += 1
        for s in p["seasons"]:
            counts[(s["leagueId"], str(s["season"]))] += 1
            if s["leagueId"] in ("mcla", "ncaa-d1") and str(s["season"]) == str(ingest.SEASON):
                counts[("roster", s["teamId"], s["season"])] += 1
            if s["leagueId"].startswith("nf-"):
                counts[(s["leagueId"], str(s["season"]), s["type"])] += 1
    return counts


if args.baseline:
    baseline = json.loads(args.baseline.read_text())
    old, new = coverage(baseline), coverage(D)
    for key, count in old.items():
        if not new[key] or (count >= 20 and new[key] < 0.9 * count):
            note("coverage regression", f"{key}: {count} -> {new[key]}")
    for league in {l["id"] for l in baseline["leagues"]} - league_ids:
        note("lost league", league)
    baseline_logs = args.baseline.with_name("games.json")
    if baseline_logs.exists():
        def log_coverage(data, logs):
            counts = Counter()
            for p in data["players"]:
                for line in logs.get(p["id"], []):
                    counts[p["leagueId"], line["date"][:4]] += 1
            return counts
        old = log_coverage(baseline, json.loads(baseline_logs.read_text()))
        fresh = log_coverage(D, games)
        for key, count in old.items():
            if fresh[key] < count * .9:
                note("game log coverage regression", f"{key}: {count} -> {fresh[key]}")

# slugs unique
slugs = Counter(p["slug"] for p in players)
for old, target in D.get("meta", {}).get("playerAliases", {}).items():
    if old in slugs or target not in slugs:
        note("invalid player alias", old)
for s, n in slugs.items():
    if n > 1:
        note("duplicate player slug", s)

tslugs = Counter(t["slug"] for t in teams)
for s, n in tslugs.items():
    if n > 1:
        note("duplicate team slug", s)

for p in players:
    if not p["seasons"]:
        note("player with no seasons", p["slug"])
        continue
    if p["teamId"] not in team_ids:
        note("player on unknown team", f'{p["slug"]} -> {p["teamId"]}')
    if p["leagueId"] not in league_ids:
        note("player in unknown league", p["slug"])
    for s in p["seasons"]:
        if s["teamId"] not in team_ids:
            note("season on unknown team", f'{p["slug"]} {s["season"]}')
        if s.get("pts") is not None and (s.get("g") or 0) + (s.get("a") or 0) != s["pts"]:
            # 2-point goals are legal in pro field and box, so pts > g + a there;
            # only the college feeds are expected to be strictly g + a
            if s["leagueId"] in ("ncaa-d1", "mcla"):
                note("pts != g + a", f'{p["slug"]} {s["season"]} {s.get("g")}+{s.get("a")}!={s.get("pts")}')
        for k in ("gp", "g", "a", "pts", "gb", "ct", "to", "sh"):
            v = s.get(k)
            if isinstance(v, (int, float)) and v < 0:
                note(f"negative {k}", f'{p["slug"]} {s["season"]}')
        if s["leagueId"] == "mcla" and p["id"] in games and len({v["leagueId"] for v in p["seasons"]}) == 1:
            lines = [g for g in games[p["id"]] if g["date"].startswith(str(s["season"]))]
            # Legacy activity-only snapshots predate ground-ball and faceoff verification.
            if mcla.conflicts(lines, s, extended=any("mclaGame" in row for row in lines)):
                note("MCLA logs exceed season", p["slug"])
        if s["leagueId"] == "mcla" and s.get("gs") is not None:
            note("unsourced MCLA starts", p["slug"])
        if s["leagueId"] == "pll" and s.get("gs") is not None and not 0 <= s["gs"] <= s["gp"]:
            note("invalid PLL starts", p["slug"])
        if (s.get("gp") or 0) < 0:
            note("negative gp", p["slug"])

used = {s["teamId"] for p in players for s in p["seasons"]}
empty_teams = [t["name"] for t in teams if t["id"] not in used]
for name in empty_teams:
    note("team with no players", name)

# games: points consistency
for pid, rows in games.items():
    require_unique("duplicate MCLA game", (row["mclaGame"] for row in rows if "mclaGame" in row))
    for g in rows:
        if (g.get("g") or 0) + (g.get("a") or 0) < 0:
            note("negative game line", pid)

if D.get("meta", {}).get("season"):
    year = str(ingest.SEASON)
    if D["meta"]["season"] != year:
        note("unexpected season", D["meta"]["season"])
    history = D.get("history", {})
    for section, minimum in ingest.HISTORY_MIN.items():
        count = ingest.size(section, history.get(section))
        if count < minimum:
            note("missing required history", section)
    for program in history.get("programs", []):
        if program["titles"] != len(set(program["years"])):
            note("inconsistent title total", program["team"])
    blocks = {b["year"]: b for b in history.get("allAmericans", []) if b["division"] == "D1"}
    for edition in range(2023, ingest.SEASON+1):
        groups = blocks.get(edition, {}).get("teams", [])
        if len(groups) < 3 or sum(len(g["players"]) for g in groups) < 80:
            note("incomplete All-America edition", edition)

    def snapshot(name):
        return json.loads((args.directory / (name + ".json")).read_text())

    scores, seasons = snapshot("scores"), snapshot("history-results")
    for season in range(ingest.SEASON-3, ingest.SEASON+1):
        if not seasons.get(str(season)):
            note("missing result season", season)
    for season, rows in seasons.items():
        require_unique("missing or repeated ESPN event", (r.get("eventId") for r in rows))
        for r in rows:
            if (r.get("status") != "STATUS_FINAL" or not r["date"].startswith(season)
                    or r["hs"] == r["as"] or not all(r.get(k) for k in ("homeId", "awayId", "start"))):
                note("invalid D1 final", r["date"])
    for season in (year, str(ingest.SEASON-1)):
        if [g for g in scores["d1"] if g["date"].startswith(season)] != seasons.get(season):
            note("scores and history differ", season)
        if not any(g["date"].startswith(season) for g in scores["pll"]):
            note("missing PLL games", season)
    require_unique("missing or repeated PLL event", (g.get("eventId") for g in scores["pll"]))
    for g in scores["pll"]:
        if g.get("status") != 3 or not g.get("segment") or not (g["hs"] or g["as"]):
            note("invalid PLL final", g["date"])

    latest = {p["key"]: p for p in snapshot("rankings")["polls"]}
    archive = snapshot("rankings-history")
    d1 = next(l for l in D["leagues"] if l["id"] == "ncaa-d1")
    embedded = {p["key"]: p for p in d1.get("polls", [])}
    schools = ingest.d1_teams(teams)
    for key, minimum in ingest.POLL_MIN.items():
        poll, copy = latest.get(key, {}), embedded.get(key, {})
        rows = poll.get("rows", [])
        if len(rows) < minimum or not any(h["key"] == key and h["rows"] == rows for h in archive):
            note("incomplete poll", key)
        if (poll.get("fetched") != copy.get("fetched") or poll.get("stale") != copy.get("stale")
                or [(r["team"], r["rank"]) for r in rows] != [(r["name"], r["rank"]) for r in copy.get("rows", [])]):
            note("embedded poll out of date", key)
        for r in copy.get("rows", []):
            team = schools.get(ingest.key(r["name"]))
            if not team or team["id"] != r.get("teamId"):
                note("unresolved poll team", r["name"])
    totals = Counter()
    for g in seasons.get(year, []):
        for side, gf, ga in (("home", g["hs"], g["as"]), ("away", g["as"], g["hs"])):
            team = ingest.espn_team(schools, g, side)
            if team:
                totals[team["id"], "w" if gf > ga else "l"] += 1
                totals[team["id"], "gf"] += gf
                totals[team["id"], "ga"] += ga
    standings = {r["teamId"]: r for r in d1.get("standings", [])}
    for tid, field in totals:
        if standings.get(tid, {}).get(field) != totals[tid, field]:
            note("D1 standings differ from ESPN", tid)
    active = [s for p in players for s in p["seasons"] if s["season"] == year]
    if sum(bool(s.get("sv")) for s in active if s["leagueId"] == "ncaa-d1") < 60:
        note("insufficient D1 goalie lines", year)
    pll = [s for s in active if s["leagueId"] == "pll" and s["type"] == "regular"]
    if not any((s.get("pen") or 0) % 1 for s in pll) or not any(s.get("gs", 0) != s["gp"] for s in pll):
        note("check PLL minutes and starts", year)

print(f"players {len(players)} · teams {len(teams)} · game logs {len(games)}")
if not issues:
    print("no integrity problems found")
for kind, n in issues.most_common():
    print(f"  {kind}: {n}  e.g. {examples[kind]}")

sys.exit(int(bool(issues)))
