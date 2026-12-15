"""Integrity checks over the published dataset. Prints only problems."""
import argparse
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
        for field in ("photo", "heightIn", "weightLb", "dob", "hand", "highSchool"):
            if p.get(field):
                counts[field] += 1
        for s in p["seasons"]:
            counts[(s["leagueId"], str(s["season"]))] += 1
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
    if baseline_logs.exists() and len(games) < 0.9 * len(json.loads(baseline_logs.read_text())):
        note("game log coverage regression", str(len(games)))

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
        if (s.get("gp") or 0) < 0:
            note("negative gp", p["slug"])

used = {s["teamId"] for p in players for s in p["seasons"]}
empty_teams = [t["name"] for t in teams if t["id"] not in used]
for name in empty_teams:
    note("team with no players", name)

# games: points consistency
for pid, rows in games.items():
    for g in rows:
        if (g.get("g") or 0) + (g.get("a") or 0) < 0:
            note("negative game line", pid)

print(f"players {len(players)} · teams {len(teams)} · game logs {len(games)}")
if not issues:
    print("no integrity problems found")
for kind, n in issues.most_common():
    print(f"  {kind}: {n}  e.g. {examples[kind]}")

sys.exit(int(bool(issues)))
