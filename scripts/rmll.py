"""Public Sportzsoft widget embedded at https://rockymountainlax.com/jr-a-statistics/."""
import json
import re
from html import unescape
from urllib.parse import urlencode
from urllib.request import urlopen

URL = "https://www.sportzsoft.com/team/teamWeb.dll/GetWidgetHtml?"
TEAMS = {"JrA Raiders": "raiders", "JrA Mounties": "j-mounties", "Jr Miners": "jr-miners",
         "Blizz": "blizz", "Jr A SWAT": "jr-a-swat"}
PHASES = {"regu": "regular", "plyo": "playoffs"}


def cells(tr, tag):
    return [unescape(re.sub(r"<[^>]+>", "", cell)).strip()
            for cell in re.findall(fr"<{tag}\b[^>]*>(.*?)</{tag}>", tr, re.S)]


def parse(page, year, phase):
    selected = re.findall(r'<option value="([^"]+)"\s+selected>([^<]+)', page, re.I)
    if phase not in dict(selected) or not any(unescape(v).strip() == str(year) for _, v in selected):
        raise ValueError("Sportzsoft returned a different year or phase")
    headers = []
    lines = []
    for tr in re.findall(r"<tr\b[^>]*>(.*?)</tr>", page, re.S):
        heads = cells(tr, "th")
        if heads:
            headers = heads
        values = cells(tr, "td")
        if len(values) <= 2 or not headers:
            continue
        if headers[0] not in ("Player", "Goalie") or len(values) != len(headers):
            raise ValueError("Sportzsoft table changed")
        row = dict(zip(headers, values))
        if not row["GP"] or int(row["GP"]) == 0:
            continue
        link = re.search(r"ViewPlayer\((\d+),", tr)
        lines.append({"leagueId": "nf-rmll-junior-a", "year": year, "type": PHASES[phase],
                      "teamId": "t-rmll-junior-a-" + TEAMS[row.pop("Team")],
                      "role": "goalies" if headers[0] == "Goalie" else "players",
                      "name": row.pop(headers[0]), "playerId": link[1] if link else None,
                      "jersey": row.pop("No", None), "stats": {k.lower(): v for k, v in row.items()}})
    if not lines:
        raise ValueError("No Sportzsoft appearances")
    return lines


def collect(year):
    def get(**params):
        with urlopen(URL + urlencode(params), timeout=25) as response:
            return response.read().decode("utf-8-sig")

    # The league widget establishes an anonymous session and defaults to the next season.
    session = json.loads(get(Op="NewSession"))["SessionId"]
    widget = dict(SessionId=session, Op="GetHtml", Id=1311, target="ssContent")
    options = get(**widget)
    season = re.search(fr'<option value="(\d+)"[^>]*>{year}(?:&nbsp;|<)', options)
    if not season:
        raise ValueError(f"No RMLL Junior A widget season for {year}")
    return [row for phase in PHASES for row in parse(
        get(**widget, ViewSeason=season[1], ViewStandings=phase), year, phase)]
