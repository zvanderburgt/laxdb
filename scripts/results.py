"""ESPN scoreboard day is the display date. UTC start is retained separately."""
from datetime import date, timedelta
import json
import time
import urllib.request

from ingest import PUBLIC, report, write_json

ESPN = "https://site.api.espn.com/apis/site/v2/sports/lacrosse/mens-college-lacrosse/scoreboard"
PLL = "https://stats.premierlacrosseleague.com/api/v4/games"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36"


def get(url, headers=None):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)


def finals(payload, day):
    events = payload["events"]
    if not isinstance(events, list) or len(events) >= 200:
        raise ValueError("missing or truncated scoreboard")
    rows = []
    for event in events:
        comp = event["competitions"][0]
        status = comp["status"]["type"]
        if status["name"] != "STATUS_FINAL" or status.get("completed") is False:
            continue
        sides = {side["homeAway"]: side for side in comp["competitors"]}
        home, away = sides["home"], sides["away"]
        if int(home["score"]) == int(away["score"]):
            raise ValueError("unresolved final score")
        rows.append(dict(date=day.isoformat(), home=home["team"]["displayName"],
                         away=away["team"]["displayName"], hs=int(home["score"]), **{"as": int(away["score"])},
                         eventId=str(event["id"]), start=event["date"], status=status["name"],
                         homeId=str(home["team"]["id"]), awayId=str(away["team"]["id"])))
    return rows


def refresh_days(previous, days, fetch):
    by_day = {}
    for game in previous:
        by_day.setdefault(game["date"], []).append(game)
    failed = []
    for day in days:
        try:
            by_day[day.isoformat()] = finals(fetch(day), day)
        except (OSError, ValueError, KeyError, TypeError, IndexError) as exc:
            print(f"ESPN {day}: {exc}")
            failed.append(day.isoformat())
    rows = [g for day in sorted(by_day) for g in by_day[day]]
    return rows, failed


def download_day(day):
    time.sleep(.15)
    return get(f"{ESPN}?dates={day:%Y%m%d}&limit=200")


def refresh(years, directory=PUBLIC, fetch=download_day):
    path = directory / "history-results.json"
    history = json.loads(path.read_text()) if path.exists() else {}
    for year in years:
        start = date(year, 1, 20)
        end = min(date(year, 6, 10), date.today())
        days = (start + timedelta(days=i) for i in range((end - start).days + 1))
        old = history.get(str(year), [])
        games, failed = refresh_days(old, days, fetch)
        report("espn", "partial" if failed else "live", year=year, failed=failed, accepted=len(games))
        ids = {g.get("eventId") for g in games}
        if None in ids or len(ids) != len(games):
            raise ValueError(f"Missing or duplicate ESPN event IDs for {year}")
        if not games or len(games) < len(old) * .9 or any(day not in {g["date"] for g in old} for day in failed):
            raise ValueError(f"Incomplete ESPN season {year}, keeping previous snapshot")
        history[str(year)] = games
        print(f"ESPN {year}: {len(games)} finals, {len(failed)} dates retained")
    write_json(path, history)
    return history


def pll_games(payload):
    rows = []
    for game in payload["data"]["items"]:
        if game["eventStatus"] != 3:
            continue
        if not (int(game["homeScore"]) or int(game["visitorScore"])):
            continue
        home, away = game["homeTeam"], game["awayTeam"]
        start = int(game["startTime"])
        rows.append({"date": time.strftime("%Y-%m-%d", time.gmtime(start)),
                     "home": home.get("fullName") or home["name"], "away": away.get("fullName") or away["name"],
                     "hs": int(game["homeScore"]), "as": int(game["visitorScore"]),
                     "venue": game.get("venue") or "", "eventId": str(game["id"]),
                     "segment": game["seasonSegment"], "status": game["eventStatus"]})
    return rows


def scores(years, history, directory=PUBLIC):
    path = directory / "scores.json"
    output = json.loads(path.read_text()) if path.exists() else {"d1": [], "pll": []}
    for year in years:
        prefix = str(year)
        previous = [g for g in output["pll"] if g["date"].startswith(prefix)]
        try:
            games = pll_games(get(f"{PLL}?year={year}", {
                "referer": "https://stats.premierlacrosseleague.com/",
                "origin": "https://stats.premierlacrosseleague.com"}))
            if not games or len(games) < .9 * len(previous):
                raise ValueError("incomplete games")
            report("pll-games", "live", year=year, accepted=len(games))
        except (ValueError, OSError, KeyError, TypeError) as exc:
            if not previous:
                raise
            print(f"PLL {year}: {exc}, retaining prior games")
            games = previous
            report("pll-games", "retained", year=year, accepted=len(games))
        for league, rows in (("d1", history[prefix]), ("pll", games)):
            output[league] = [g for g in output[league] if not g["date"].startswith(prefix)] + rows
            output[league].sort(key=lambda row: row["date"])
    write_json(path, output)
