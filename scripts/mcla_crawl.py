"""Resumable, single-worker MCLA page collection. Raw pages stay in the importer cache."""
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import time
import urllib.error
import urllib.request

import mcla
from ingest import PUBLIC, SEASON, write_json

CACHE = Path(__file__).resolve().parent / ".cache"
STATE = CACHE / f"mcla-{SEASON}"
INTERVAL = 10


def cache_path(path):
    key = hashlib.sha1((mcla.BASE + path).encode()).hexdigest()[:20]
    return CACHE / (key + ".txt")


def participants(data):
    result = {}
    for player in data["players"]:
        for source in player.get("sourceIdentities", []):
            match = re.fullmatch(rf"mcla:{SEASON}:([\w-]+):([a-z0-9-]+)", source)
            if not match:
                continue
            team, ref = match.groups()
            seasons = [s for s in player["seasons"] if s["leagueId"] == "mcla"
                       and s["teamId"] == "t-mcla-" + team and s["season"] == str(SEASON)
                       and s["type"] == "regular"]
            if len(seasons) != 1 or ref in result:
                raise ValueError(f"Ambiguous MCLA season for {source}")
            result[ref] = (team, player["id"], seasons[0])
    if not result:
        raise ValueError("Dataset has no MCLA source identities for this season")
    return result


def inventory(teams):
    games = defaultdict(dict)
    for team in sorted(teams):
        page = cache_path(f"/teams/{team}/{SEASON}/schedule").read_text()
        for path, other, name, outcome, score in mcla.fixtures(page, SEASON):
            games[path][team] = (other, name, outcome, score)
    if not games:
        raise ValueError("No eligible MCLA games")
    return dict(sorted(games.items(), key=lambda item: (-len(item[1]), item[0])))


def check_box(page, sides, inactive=None):
    if not re.search(r'info__result--status">\s*FINAL\b', page, re.I):
        raise ValueError("not final")
    box = page.partition('id="box-score"')[2].partition("</table>")[0]
    teams = re.findall(rf'href="/teams/([\w-]+)/{SEASON}/schedule"', box)
    scores = re.findall(r'info__score [^"]+">(\d+)<', page)
    if len(teams) != 2 or len(scores) != 2 or len(set(teams)) != 2:
        raise ValueError("missing box score")
    totals = dict(zip(teams, map(int, scores)))
    for team, (opponent, _, outcome, score) in sides.items():
        if set(teams) != {team, opponent}:
            raise ValueError("team mismatch")
        if score != (totals[team], totals[opponent]) or (score[0] > score[1]) != (outcome == "W") or score[0] == score[1]:
            raise ValueError("score mismatch")
    return mcla.game(page, SEASON, inactive)


def retry_seconds(header, now):
    if header:
        if header.strip().isdigit():
            return int(header)
        try:
            return max(0, parsedate_to_datetime(header).timestamp() - now)
        except (TypeError, ValueError, OverflowError):
            pass
    return 0


def request(path):
    if not re.fullmatch(r"/(?:games|players)/[a-z0-9_-]+|/teams/[\w-]+/\d{4}/schedule", path):
        raise ValueError("unexpected MCLA path")
    url = mcla.BASE + path
    req = urllib.request.Request(url, headers={"User-Agent": "LAXDB data import (+https://laxdb.netlify.app/)"})
    with urllib.request.urlopen(req, timeout=40) as response:
        if response.url != url:
            raise ValueError("unexpected redirect")
        page = response.read().decode("utf-8")
        if "</html>" not in page or re.search(r"<title>\s*(Just a moment|Access Denied)", page, re.I):
            raise ValueError("invalid page")
        return page


class Crawl:
    def __init__(self, retry_failed=False):
        self.retry_failed = retry_failed
        STATE.mkdir(parents=True, exist_ok=True)
        self.lock = (STATE / "lock").open("a")
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.lock.close()
            raise
        self.file = STATE / "state.json"
        self.state = json.loads(self.file.read_text()) if self.file.exists() else {"pages": {}}

    def close(self):
        self.lock.close()

    def save(self, phase, paths):
        pages = self.state["pages"]
        self.state.update(phase=phase, total=len(paths), counts=Counter(
            pages.get(path, {}).get("status", "pending") for path in paths),
            updated=datetime.now(timezone.utc).isoformat())
        write_json(self.file, self.state)
        write_json(STATE / "progress.json", {k: v for k, v in self.state.items() if k != "pages"})

    def fetch(self, phase, paths, validate, offline=False):
        pages = self.state["pages"]
        pending = []
        for path in paths:
            local = cache_path(path)
            if local.exists():
                try:
                    status = validate(path, local.read_text())
                except ValueError as exc:
                    status = str(exc)
                if status in ("ok", "empty"):
                    pages[path] = {"status": status, "time": local.stat().st_mtime}
                    continue
            if pages.get(path, {}).get("status") == "failed":
                if not self.retry_failed:
                    continue
                del pages[path]
            pages[path] = {"status": "pending", "attempts": pages.get(path, {}).get("attempts", 0)}
            pending.append(path)
        self.save(phase, paths)
        print(phase, self.state["counts"], flush=True)
        if offline:
            return
        for path in pending:
            job = pages[path]
            while job["status"] == "pending":
                time.sleep(max(0, self.state.get("next_request", 0) - time.time()))
                now = time.time()
                self.state["next_request"] = now + INTERVAL
                self.save(phase, paths)
                try:
                    body = request(path)
                    status = validate(path, body)
                    local = cache_path(path)
                    tmp = local.with_suffix(".crawl")
                    tmp.write_text(body)
                    tmp.replace(local)
                    job.update(status=status, time=now)
                    job.pop("error", None)
                    self.state["limited"] = 0
                except (OSError, ValueError) as exc:
                    code = getattr(exc, "code", None)
                    header = exc.headers.get("Retry-After") if isinstance(exc, urllib.error.HTTPError) else None
                    job.update(error=str(exc)[:150], time=now)
                    if code == 429:
                        n = self.state.get("limited", 0) + 1
                        self.state["limited"] = n
                        delay = max(retry_seconds(header, time.time()), min(21600, 900 * 2 ** min(n-1, 5)))
                        self.state["next_request"] = time.time() + delay
                        print(f"Rate limited, waiting {delay:.0f}s", flush=True)
                    elif code in (401, 403):
                        self.save(phase, paths)
                        raise
                    else:
                        job["attempts"] += 1
                        if code in (404, 410) or job["attempts"] >= 3:
                            job["status"] = "failed"
                        else:
                            delay = max(retry_seconds(header, time.time()), 30 * job["attempts"])
                            self.state["next_request"] = time.time() + delay
                        if header:
                            self.state["next_request"] = max(self.state["next_request"],
                                                              time.time() + retry_seconds(header, time.time()))
                self.save(phase, paths)
                print(self.state["updated"], path, job["status"], job.get("error", ""), flush=True)


def run_games(crawl, people, offline):
    teams = {team for team, _, _ in people.values()}
    schedules = [f"/teams/{team}/{SEASON}/schedule" for team in sorted(teams)]
    def check_schedule(path, page):
        list(mcla.fixtures(page, SEASON))
        return "ok"
    crawl.fetch("schedules", schedules, check_schedule, offline)
    if crawl.state["counts"]["ok"] != len(schedules):
        raise ValueError("Incomplete schedule inventory")
    games = inventory(teams)
    crawl.fetch("games", games, lambda path, page: "ok" if check_box(page, games[path]) else "empty", offline)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--retry-failed", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    worker = Crawl(args.retry_failed)
    try:
        run_games(worker, participants(json.loads((PUBLIC / "data.json").read_text())), args.offline)
    finally:
        worker.close()
