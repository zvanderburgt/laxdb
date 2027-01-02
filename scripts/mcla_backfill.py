"""Reconcile MCLA boxes and explicit participation records against a staged snapshot."""
import argparse
from collections import Counter, defaultdict
from datetime import datetime
import json
from pathlib import Path
import re

import mcla
from ingest import PUBLIC, SEASON, report, write_json
from mcla_crawl import STATE, Crawl, cache_path, check_box, inventory, participants


def participation(page, zero=None):
    """A zero line alone cannot distinguish a bench player from an appearance."""
    section = page.partition(f">{SEASON} Statistics By Game<")[2].partition("</table>")[0]
    flags = {}
    for row in re.findall(r"<tr\b[^>]*>(.*?)</tr>", section, re.S):
        game = re.search(r'href="(/games/[\w-]+)">(\d+/\d+/\d+)</a>', row)
        if not game:
            continue
        flag = re.search(r'GP\?</abbr></b>\s*<span class="value">([YN])</span>', row)
        day = datetime.strptime(game[2], "%m/%d/%Y").date()
        if not flag or day.year != SEASON or game[1] in flags:
            raise ValueError("invalid participation row")
        if zero and game[1] in zero and flag[1] == "Y":
            fields = re.findall(r'>(Groundballs|Shots|Goals|Assists|Saves|Faceoffs Won|Faceoffs Lost)'
                                r'</abbr></b>\s*<span class="value">(\d+)</span>', row)
            if any(int(n) for _, n in fields):
                raise ValueError("profile activity contradicts zero box")
        flags[game[1]] = (day.isoformat(), flag[1] == "Y")
    if not flags:
        raise ValueError("missing participation table")
    return flags


def collect_boxes(people, games, issues):
    active, zero = defaultdict(dict), defaultdict(dict)
    for path, sides in games.items():
        try:
            page = cache_path(path).read_text()
            inactive = {}
            rows = check_box(page, sides, inactive)
            if not rows:
                issues.append(dict(game=path, reason="empty box"))
                continue
        except (OSError, ValueError) as exc:
            issues.append(dict(game=path, reason=str(exc) if isinstance(exc, ValueError) else "unavailable"))
            continue
        for ref, row in (inactive | rows).items():
            if ref not in people or people[ref][0] not in sides:
                if ref in rows:
                    issues.append(dict(game=path, ref=ref, reason="unmatched activity"))
                continue
            _, opponent, outcome, _ = sides[people[ref][0]]
            target = active if ref in rows else zero
            target[ref][path] = dict(row, opponent=opponent, result=outcome, mclaGame=path)
    return active, zero


def with_appearances(rows, zero, flags, season):
    confirmed = {path for path, (_, played) in flags.items() if played}
    if len(confirmed) != season["gp"] or not rows.keys() <= confirmed:
        raise ValueError("participation conflicts with season or activity")
    combined = dict(rows)
    for path in sorted(confirmed):
        if path not in rows:
            if path not in zero:
                raise ValueError("unverified appearance")
            combined[path] = zero[path]
        if combined[path]["date"] != flags[path][0]:
            raise ValueError("appearance date mismatch")
    if mcla.conflicts(combined.values(), season, extended=True):
        raise ValueError("complete participation does not reconcile with season stats")
    return combined


def profile_queue(people, active, zero):
    for ref, (_, _, season) in people.items():
        rows = active.get(ref, {})
        # A profile can add appearances only where a matching zero box row exists.
        # Extra zero-stat appearances cannot account for missing goals, saves, etc.
        if (len(rows) < season["gp"] <= len(rows.keys() | zero.get(ref, {}).keys())
                and not mcla.conflicts(rows.values(), dict(season, gp=len(rows)), extended=True)):
            yield "/players/" + ref


def replace_season(old, rows):
    """Keep other years and refuse to silently discard unmatched legacy rows."""
    current = [row for row in old if row["date"][:4] == str(SEASON)]
    def legacy_key(row):
        return row["date"], row["opponent"]
    available = Counter(map(legacy_key, rows.values()))
    for row in current:
        if row.get("mclaGame"):
            if row["mclaGame"] not in rows:
                raise ValueError("would remove a published game")
            available[legacy_key(rows[row["mclaGame"]])] -= 1
        else:
            available[legacy_key(row)] -= 1
    if any(n < 0 for n in available.values()):
        raise ValueError("would remove a legacy game")
    other = [row for row in old if row["date"][:4] != str(SEASON)]
    return sorted(other + list(rows.values()), key=lambda row: (row["date"], row.get("mclaGame", "")))


def reconcile(people, logs, active, zero, issues):
    counts = Counter()
    for ref, (team, pid, season) in people.items():
        rows = active.get(ref, {})
        fields = mcla.conflicts(rows.values(), season, extended=True)
        if fields:
            issues.append(dict(player=pid, team=team, reason="season conflict", fields=fields, held=len(rows)))
            counts["held_players"] += 1
            continue
        profile = cache_path("/players/" + ref)
        if len(rows) < season["gp"] and profile.exists():
            try:
                flags = participation(profile.read_text(), zero.get(ref))
                rows = with_appearances(rows, zero.get(ref, {}), flags, season)
            except ValueError as exc:
                issues.append(dict(player=pid, reason=str(exc)))
                counts["held_profiles"] += 1
        if not rows:
            continue
        old = logs.get(pid, [])
        try:
            updated = replace_season(old, rows)
        except ValueError as exc:
            issues.append(dict(player=pid, reason=str(exc)))
            counts["preserved_players"] += 1
            continue
        if updated != old:
            counts["updated_players"] += 1
            counts["added"] += len(updated) - len(old)
            logs[pid] = updated
        counts["verified_appearances"] += len(rows) - len(active.get(ref, {}))
        counts["accepted"] += len(rows)
    return counts


def retain_published(players):
    """Restore verified logs during a rebuild, before cross-league merges change IDs."""
    if not (PUBLIC / "games.json").exists() or not (PUBLIC / "data.json").exists():
        return
    logs = json.loads((PUBLIC / "games.json").read_text())
    prior = {}
    prefix = f"mcla:{SEASON}:"
    for old in json.loads((PUBLIC / "data.json").read_text())["players"]:
        if old["leagueId"] != "mcla" or old["id"] not in logs:
            continue
        for source in old.get("sourceIdentities", []):
            if source.startswith(prefix):
                prior[source] = [r for r in logs[old["id"]] if r["date"][:4] == str(SEASON)]
    for player in players:
        if player["leagueId"] != "mcla":
            continue
        for source in player.get("sourceIdentities", []):
            if not prior.get(source):
                continue
            season = next((s for s in player["seasons"] if s["season"] == str(SEASON)
                           and s["teamId"] == "t-mcla-" + source.split(":")[2]), None)
            if not season or mcla.conflicts(prior[source], season):
                continue
            fresh = player.get("games", [])
            if not fresh or len(prior[source]) >= len(fresh):
                player["games"] = prior[source]
                report("mcla-log", "retained", player=player["id"], year=SEASON, rows=len(prior[source]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", required=True, type=Path)
    parser.add_argument("--profiles", action="store_true", help="download missing participation records")
    parser.add_argument("--require-games", action="store_true", help="require a finished game queue")
    parser.add_argument("--retry-failed", action="store_true")
    args = parser.parse_args()
    directory = args.directory.resolve()
    data = json.loads((directory / "data.json").read_text())
    logs = json.loads((directory / "games.json").read_text())
    people = participants(data)
    games = inventory({team for team, _, _ in people.values()})
    issues = []
    active, zero = collect_boxes(people, games, issues)
    missing = [item for item in issues if item["reason"] == "unavailable"]
    profiles = list(profile_queue(people, active, zero))
    print(f"{len(games)} scheduled games, {len(missing)} missing, {len(profiles)} candidate profiles", flush=True)
    if args.require_games or args.profiles:
        state = json.loads((STATE / "state.json").read_text())
        if any(state["pages"].get(path, {}).get("status") not in ("ok", "empty", "failed") for path in games):
            write_json(directory / "review.json", issues)
            raise ValueError("Incomplete MCLA game download. See review.json before publishing.")
    if args.profiles:
        crawl = Crawl(args.retry_failed)
        crawl.fetch("profiles", profiles, lambda path, page: "ok" if participation(page) else "empty")
        for path in profiles:
            if crawl.state["pages"][path]["status"] != "ok":
                issues.append(dict(profile=path, reason="unavailable profile"))
        crawl.close()
    counts = reconcile(people, logs, active, zero, issues)
    write_json(directory / "review.json", issues)
    write_json(directory / "summary.json", dict(counts, games=len(games), missing=len(missing), profiles=len(profiles)))
    print(counts)
    write_json(directory / "games.json", logs)


if __name__ == "__main__":
    main()
