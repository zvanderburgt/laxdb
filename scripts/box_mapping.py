"""Discover active GameSheet competitions and resolve their seasonal club IDs."""
import csv
import re
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

from gamesheet import norm

# League IDs outlive seasons. A league can also publish cups and exhibitions.
LEAGUES = {
    "nf-ojll": (300680, "Ontario Junior Lacrosse League"),
    "nf-ojbll": (1148095, "Ontario Junior B Lacrosse League"),
    "nf-ojcll": (1147891, "Ontario Junior C Lacrosse League"),
    "nf-msl": (1147877, "Major Series Lacrosse"),
    "nf-osl": (1148124, "Ontario Series Lacrosse"),
    "nf-rmll-junior-a": (1148362, "RMLL Junior A"),
}
SEED = Path(__file__).resolve().parents[1] / "data/gamesheet-teams-2026.csv"


def read_map(path):
    with path.open() as stream:
        return [dict(t, year=int(t.get("year", 2026))) for t in csv.DictReader(stream)]


def validate(teams):
    if {t["leagueId"] for t in teams} != LEAGUES.keys():
        raise ValueError("Incomplete GameSheet league map")
    for field in ("gsTeamId", "netfrontSlug", "teamId"):
        keys = [t[field] for t in teams if t[field]]
        if len(keys) != len(set(keys)):
            raise ValueError(f"Duplicate {field} in GameSheet mapping")
    for t in teams:
        if (not t["teamId"] or not norm(t["name"]) or not t["gsTeamId"].isdigit()
                or not t["gsSeasonId"].isdigit() or not 2026 <= t["year"] <= datetime.now(timezone.utc).year):
            raise ValueError("Invalid GameSheet team or season")
    if len({(t["leagueId"], t["year"], t["gsSeasonId"]) for t in teams}) != len(LEAGUES):
        raise ValueError("Mixed GameSheet seasons in one league")
    if len({t["gsSeasonId"] for t in teams}) != len(LEAGUES):
        raise ValueError("One GameSheet season assigned to multiple leagues")
    return teams


def previous_map(meta):
    return validate(meta["boxTeamMap"] if "boxTeamMap" in meta else read_map(SEED))


def matches(info, league, year):
    parent, title = LEAGUES[league]
    text = norm(info.get("title")).removesuffix(" regular season")
    words = re.findall(r"\b(?:19|20)\d\d\b", text)
    return (str(info.get("leagueId")) == str(parent) and info.get("sport") == "boxla"
            and info.get("isPublic") is True and info.get("isPlayerStatsPublic") is True
            and str(info.get("stats_year")) == str(year)
            and (not words or words == [str(year)])
            and norm(text.replace(str(year), "")) == norm(title))


def club_key(name):
    return norm(name).replace(" ", "")


def resolve(league, year, sid, clubs, prior, directory):
    """Keep identity within one league. GameSheet even changes prototeam_id annually."""
    previous = {t["teamId"]: t for t in prior}
    # A club can return after missing a season with a different directory spelling.
    aliases = {t["teamId"]: t for t in read_map(SEED) if t["leagueId"] == league}
    by_name = defaultdict(set)
    for t in [*aliases.values(), *prior]:
        by_name[club_key(t["name"])].add(t["teamId"])
    reserved = set()
    for t in directory:
        reserved.update((t["id"], "t-" + t["slug"]))
        if t["leagueId"] == league:
            by_name[club_key(t["name"])].add(t["id"])
    mapped = {}
    new = set()
    names = set()
    for team in clubs:
        name, gid = team["title"], str(team["id"])
        k = club_key(name)
        candidates = by_name[k]
        if not k or k in names or not gid.isdigit() or len(candidates) > 1:
            raise ValueError(f"{league}: invalid or ambiguous club {gid}")
        names.add(k)
        if candidates:
            tid, = candidates
        else:
            tid = "t-" + league.removeprefix("nf-") + "-" + norm(name).replace(" ", "-")
            if tid in reserved:
                raise ValueError(f"{league}: conflicting new club ID at {gid}")
            new.add(tid)
        if tid in mapped:
            raise ValueError(f"{league}: duplicate club at {gid}")
        old = previous.get(tid, aliases.get(tid, {}))
        if old.get("year") == year and (old["gsTeamId"] != gid or old["gsSeasonId"] != sid):
            raise ValueError(f"{league}: GameSheet ID changed within a season at {gid}")
        mapped[tid] = dict(leagueId=league, gsSeasonId=sid, gsTeamId=gid, name=name, teamId=tid,
                           netfrontSlug=old.get("netfrontSlug", ""), year=year)
    missing = previous.keys() - mapped.keys()
    if missing and (year == prior[0]["year"] or new or len(missing) * 2 >= len(previous)):
        raise ValueError(f"{league}: incomplete standings or unresolved rename, missing {sorted(missing)}")
    # Retain the previous ordering even as clubs move up and down the standings.
    return [mapped[tid] for tid in previous if tid in mapped] + [
        mapped[tid] for tid in sorted(mapped.keys() - previous.keys())]


def discover(gs, fetch, league, prior, directory, through):
    """A league advances only after its new regular season has recorded games."""
    parent, _ = LEAGUES[league]
    catalog = fetch(gs, f"/api/leagues/{parent}/seasons")
    for year in range(through, prior[0]["year"] - 1, -1):
        candidates = [s for s in catalog if matches(s, league, year)]
        if not candidates:
            continue
        if len(candidates) != 1:
            raise ValueError(f"{league}: ambiguous regular season for {year}")
        sid = str(candidates[0]["id"])
        info = gs.season_info(int(sid)) or {}
        if str(info.get("id")) != sid or not matches(info, league, year):
            raise ValueError(f"{league}: unconfirmed season {sid}")
        divisions = fetch(gs, f"/api/standings/{sid}?type=regular_season")
        rows = [row for d in divisions for row in d["standings"]]
        if any(r["gameType"] != "regular_season" for r in rows):
            raise ValueError(f"{league}: unexpected standings phase")
        if not any(r["stats"]["GP"] > 0 for r in rows):
            continue
        teams = resolve(league, year, sid, [r["team"] for r in rows], prior, directory)
        return teams, divisions
    raise ValueError(f"{league}: no confirmed active season at or after {prior[0]['year']}")


def check_transition(meta, teams, directory):
    """Recheck the staged crosswalk and reset game counts only for leagues that rolled."""
    previous = previous_map(meta)
    same_year = set()
    for league in LEAGUES:
        old = [t for t in previous if t["leagueId"] == league]
        active = [t for t in teams if t["leagueId"] == league]
        year, sid = active[0]["year"], active[0]["gsSeasonId"]
        if year < old[0]["year"] or (year > old[0]["year"] and sid == old[0]["gsSeasonId"]):
            raise ValueError(f"{league}: stale GameSheet season")
        clubs = [{"id": t["gsTeamId"], "title": t["name"]} for t in active]
        if resolve(league, year, sid, clubs, old, directory) != active:
            raise ValueError(f"{league}: inconsistent club mapping")
        if year == old[0]["year"]:
            same_year.add(league)
    return {k: n for k, n in meta.get("boxTeamGames", {}).items() if k.split("/")[0] in same_year}
