"""MCLA identifiers on stats, roster and game pages are scoped to a club-season."""
from collections import Counter, defaultdict
from datetime import datetime
import html
import re

from ingest import SEASON, report
from player_identity import name_key, remember

PROFILE = re.compile(r'href="/players/([a-z0-9-]+)"')
BASE = "https://mcla.us"


def text(fragment):
    return " ".join(html.unescape(re.sub("<[^>]+>", " ", fragment)).split())


def roster(page, year):
    if f"<title>{year} Roster |" not in page:
        raise ValueError("wrong roster season")
    cards = {}
    for tile in page.split('<div class="player-tile uk-flex">')[1:]:
        player = PROFILE.search(tile)
        details = re.search(r'player-tile__meta[^>]*>(.*?)</div>', tile, re.S)
        if not player or not details:
            continue
        fields = text(details[1])
        bio = {}
        height = re.search(r"\b([4-7])'\s*(\d{1,2})\x22", fields)
        if height and int(height[2]) < 12:
            bio["heightIn"] = int(height[1])*12 + int(height[2])
        weight = re.search(r"\b(\d{3}) lbs", fields)
        if weight and 100 <= int(weight[1]) <= 350:
            bio["weightLb"] = int(weight[1])
        town = re.search(r'player-tile__location[^>]*>(.*?)</div>', tile, re.S)
        if town and text(town[1]):
            bio["hometown"] = text(town[1])
        photo = re.search(r'<img [^>]*src="(https://mcla-assets\.nyc3\.digitaloceanspaces\.com/[\w-]+)"', tile)
        if photo:
            bio["photoRemote"] = photo[1]
        cards[player[1]] = bio
    return cards


def fixtures(page, year):
    if f"<title>{year} Schedule |" not in page:
        raise ValueError("wrong schedule season")
    for tile in page.split('<div class="game-opponent-tile ')[1:]:
        if re.search(r'game-opponent-tile__type">\s*(Scrimmage|Exhibition)\s*<', tile, re.I):
            continue
        link = re.search(r'href="(/games/[\w-]+)"', tile)
        outcome = re.search(r"""class=['"]outcome['"]>([WL])<""", tile)
        # Some opponent links append encoded text to the year. Only use the label.
        opponent = re.search(rf'href="/teams/([\w-]+)/{year}(?:[&+%][^"]*)?">([^<]+)</a>', tile)
        if link and outcome and opponent:
            score = re.search(r"""class=['"]score['"]>(\d+)\s*-\s*(\d+)<""", tile)
            points = tuple(map(int, score.groups())) if score else None
            yield link[1], opponent[1], text(opponent[2]), outcome[1], points


def schedule(page, year):
    for link, _, opponent, outcome, _ in fixtures(page, year):
        yield link, opponent, outcome


def game(page, year, inactive=None):
    stamp = re.search(rf"<title>(\w+ \w+ \d+ {year}) \|", page)
    if not stamp:
        raise ValueError("wrong game season")
    day = datetime.strptime(stamp[1], "%a %b %d %Y").date().isoformat()
    lines = {}
    for table in re.findall(r"<table\b.*?</table>", page, re.S):
        heads = [text(c) for c in re.findall(r"<th\b[^>]*>(.*?)</th>", table, re.S)]
        if not {"Player", "G", "A"} <= set(heads):
            continue
        for tr in re.findall(r"<tr\b[^>]*>(.*?)</tr>", table, re.S):
            match = PROFILE.search(tr)
            if not match:
                continue
            cells = [text(c) for c in re.findall(r"<td\b[^>]*>(.*?)</td>", tr, re.S)]
            if len(cells) != len(heads):
                continue
            values = {k: int(v) for k, v in zip(heads, cells) if v.isdigit()}
            # The box also lists inactive players. No appearance flag on these tables.
            if not {"G", "A"} <= values.keys():
                continue
            active = any(values.get(k) for k in ("G", "A", "SH", "GB", "CTO", "S", "GA", "FO-W", "FO-L", "Pn"))
            if not active and inactive is None:
                continue
            target = lines if active else inactive
            row = target.setdefault(match[1], dict(date=day, sv=None, ga=None, foW=None, foA=None))
            for field, col in (("g","G"), ("a","A"), ("gb","GB"), ("ct","CTO"),
                               ("sv","S"), ("ga","GA"), ("foW","FO-W")):
                if col in values:
                    row[field] = values[col]
            if "FO-W" in values and "FO-L" in values:
                row["foA"] = values["FO-W"] + values["FO-L"]
    return lines


def conflicts(lines, season, *, extended=False):
    fields = ["g", "a", "ga", "sv"]
    if extended:
        fields.extend(["gb", "ct", "foW", "foA"])
    totals = {k: sum(row.get(k) or 0 for row in lines) for k in fields}
    totals["gp"] = len(lines)
    complete = extended and totals["gp"] == season.get("gp")
    return [k for k, n in totals.items() if season.get(k) is not None
            and (n > season[k] or (complete and n != season[k]))]


def enrich(players, teams, read, parse_stats, year=SEASON, include_games=True, photos=False):
    """Attach only uniquely joined rows. A single game page can serve both teams."""
    candidates = defaultdict(list)
    for p in players:
        for s in p["seasons"]:
            if s["leagueId"] == "mcla" and s["season"] == str(year) and s["type"] == "regular":
                candidates[s["teamId"], name_key(p["name"])].append((p, s))
    fixtures = defaultdict(list)
    images = defaultdict(list)
    counts = Counter()
    for team in teams:
        if team["leagueId"] != "mcla":
            continue
        slug = team["slug"].removeprefix("mcla-")
        base = f"{BASE}/teams/{slug}/{year}"
        try:
            page = read(base + "/stats")
            if f"<title>{year} Stats |" not in page:
                raise ValueError("wrong stats season")
            stats = parse_stats(page, team["id"])
        except (OSError, ValueError):
            report("mcla", "unavailable", team=slug, year=year)
            continue
        try:
            cards = roster(read(base + "/roster"), year)
        except (OSError, ValueError):
            cards = {}
        links = {}
        names = Counter(name_key(row["name"]) for row in stats)
        for row in stats:
            ref = row.get("profile")
            name = name_key(row["name"])
            options = candidates[team["id"], name]
            if not ref or names[name] != 1 or len(options) != 1:
                continue
            player, season = options[0]
            remember(player, f"mcla:{year}:{slug}:{ref}")
            links[ref] = (player, season)
            for key, value in cards.get(ref, {}).items():
                if key == "photoRemote":
                    if photos and not player.get("photo"):
                        images[value].append(player)
                elif not player.get(key):
                    player[key] = value
                    counts[key] += 1
        report("mcla", "parsed" if cards else "missing-roster", year=year, team=slug,
               raw=len(stats), accepted=len(links), cards=len(cards), unmatched=len(stats)-len(links))
        if include_games and links:
            try:
                for link, opponent, outcome in schedule(read(base + "/schedule"), year):
                    fixtures[link].append((links, opponent, outcome))
            except (OSError, ValueError):
                report("mcla-schedule", "unavailable", team=slug, year=year)
    for url, people in images.items():
        if len(people) == 1:
            people[0]["photoRemote"] = url
    pending = defaultdict(dict)
    for link, sides in fixtures.items():
        try:
            rows = game(read(BASE + link), year)
        except (OSError, ValueError):
            counts["missing_games"] += 1
            continue
        for links, opponent, outcome in sides:
            for ref in rows.keys() & links.keys():
                player, season = links[ref]
                entry = dict(rows[ref], opponent=opponent, result=outcome, mclaGame=link)
                pending[player["id"], season["teamId"]][link] = entry
    for options in candidates.values():
        if len(options) != 1:
            continue
        player, season = options[0]
        rows = pending.get((player["id"], season["teamId"]))
        if not rows:
            continue
        lines = sorted(rows.values(), key=lambda g: g["date"])
        bad = conflicts(lines, season, extended=True)
        if bad:
            report("mcla-log", "conflict", year=year, team=season["teamId"], player=player["id"],
                   fields=bad, skipped=len(lines))
            counts["conflicts"] += 1
            continue
        logs = player.setdefault("games", [])
        for entry in lines:
            if entry not in logs:
                logs.append(entry)
                counts["logs"] += 1
    report("mcla-enrichment", "partial" if counts["missing_games"] or counts["conflicts"] else "parsed",
           year=year, fixtures=len(fixtures), **counts)
    return counts
