"""Small shared helpers for staged imports."""
import html
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

SEASON = 2026
PUBLIC = Path(__file__).resolve().parents[1] / "public"


def write_json(path, data):
    path = Path(path)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, separators=(",", ":")))
    tmp.replace(path)


def report(provider, outcome, **details):
    path = os.environ.get("LAXDB_IMPORT_REPORT")
    if path:
        with open(path, "a") as out:
            print(json.dumps(dict(provider=provider, outcome=outcome,
                                  checked=datetime.now(timezone.utc).isoformat(), **details)), file=out)


def key(name):
    return re.sub("[^a-z0-9]", "", html.unescape(name or "").lower())


# Only whole aliases. A prefix match can silently turn Penn State into Penn.
ALIASES = {
    "armywestpoint": "army", "ualbany": "albany", "loyolamaryland": "loyola",
    "queensnc": "queens", "stjohnsny": "stjohns", "ohiost": "ohiostate",
    "clevelandst": "clevelandstate", "pennst": "pennstate", "massachusetts": "umass",
    "canisiusgriffins": "canisius", "delawarefightinbluehens": "delaware",
    "longislanduniversitysharks": "liu", "loyolamarylandgreyhounds": "loyola",
    "pennsylvaniaquakers": "penn", "queensuniversityroyals": "queens",
    "ualbanygreatdanes": "albany",
    "pennstate": "pennstatenittanylions", "vmi": "vmikeydets",
    "harvard": "harvardcrimson", "virginia": "virginiacavaliers",
    "notredame": "notredamefightingirish", "bostonuniversity": "bostonu",
}


def d1_teams(teams):
    index = {}
    for team in teams:
        if team["leagueId"] == "ncaa-d1":
            for field in ("name", "shortName", "slug"):
                alias = key(team.get(field))
                if alias:
                    index[alias] = team if index.get(alias, team) is team else None
    for alias, target in ALIASES.items():
        while target not in index and target in ALIASES:
            target = ALIASES[target]
        if target in index:
            index.setdefault(alias, index[target])
    return index


def espn_team(index, game, side):
    name = key(game[side])
    # The men's feed labels UMass incorrectly. Restrict the exception to its ESPN ID.
    if name == "massachusettsminutewomen" and game.get(side + "Id") == "113":
        name = "umass"
    return index.get(name)


POLL_MIN = {"committee": 10, "rpi": 70, "usila": 20}
HISTORY_MIN = {"champions": 100, "programs": 15, "tewaaraton": 20, "records": 10}


def size(name, value):
    if name == "records":
        return len([s for s in (value or {}).get("sections", []) if s.get("rows")])
    return len(value or [])


def preserve_history(fresh, previous, years):
    for name, minimum in HISTORY_MIN.items():
        count, old = size(name, fresh.get(name)), size(name, previous.get(name))
        retain = count < max(minimum, .9 * old)
        if retain:
            if old < minimum:
                raise ValueError(f"Missing required history section: {name}")
            fresh[name] = previous[name]
        report("wikipedia", "retained" if retain else "parsed", section=name, raw=count,
               accepted=size(name, fresh[name]))
    fresh["sources"] = list(dict.fromkeys(previous.get("sources", []) + fresh.get("sources", [])))

    def honors(data):
        return {(a["division"], a["year"]): a for a in data.get("allAmericans", [])}
    before, current = honors(previous), honors(fresh)
    for key in sorted(set(years) | set(before)):
        def count(blocks):
            return sum(len(group["players"]) for group in blocks.get(key, {}).get("teams", []))
        old, new = count(before), count(current)
        minimum = 80 if key[0] == "D1" else 1
        retain = new < max(minimum, .9 * old) or len(current[key]["teams"]) < 3
        if retain:
            if old < minimum or len(before[key]["teams"]) < 3:
                raise ValueError(f"No usable honors for {key}")
            current[key] = before[key]
        report("usila-awards", "retained" if retain else "parsed",
               division=key[0], year=key[1], raw=new, accepted=count(current))
    fresh["allAmericans"] = [current[key] for key in sorted(current, reverse=True)]
    return fresh
