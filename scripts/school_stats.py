"""Public men's lacrosse overall results. Never mix conference splits into career totals."""
import io
import json
import re
import urllib.request
from pathlib import Path

REPORTS = {
    ("virginiasports.com", "2026"): "https://static.virginiasports.com/pdfs/m-lax/2026/Combined.pdf",
    ("fightingirish.com", "2026"): "https://storage.googleapis.com/fightingirish-com/2026/08/28/ztbHOQBKmqTFROa5CVkQWtXwP9mGwtbpP1Gxes0z.pdf",
}
CONFERENCES = {
    "gocrimson.com": ("ivyleague.com", "harvard", "Harvard"),
    "gopsusports.com": ("www.bigten.org", "psu", "Penn State"),
    "fightingirish.com": ("theacc.com", "nd", "Notre Dame"),
    "virginiasports.com": ("theacc.com", "uva", "Virginia"),
}


def url(site, section, year=None):
    sport = {"vmikeydets.com": "lacrosse", "fightingirish.com": "mlax",
             "virginiasports.com": "mlax"}.get(site, "mens-lacrosse")
    base = f"https://{site}/sports/{sport}/{section}"
    if not year:
        return base
    if sport == "mlax":
        return f"{base}/season/{int(year)-1}-{str(year)[-2:]}"
    return f"{base}/season/{year}" if site == "gopsusports.com" else f"{base}/{year}"


def conference_rows(site, year, get, dates):
    host, code, school = CONFERENCES[site]
    page = get(f"https://{host}/teamstats.aspx?path=mlax&school={code}&year={year}")
    team = re.search(r"team_id:\s*'(\d+)'", page)
    if not team or team[1] == "0" or f"{year} {school} Men's Lacrosse Overall Team Stats" not in page:
        raise ValueError("wrong school or season on conference page")
    payload = json.loads(get(f"https://{host}/services/conf_stats.ashx?method=get_team_stats"
                             f"&team_id={team[1]}&sport=mlax&year={year}&conf=False&postseason=False"))
    if payload.get("name") != school or payload.get("its_womens") is True:
        raise ValueError("wrong conference team")
    dates.extend(game["date"] for game in payload["games"])
    for p in payload["players"]:
        shots, misc = p.get("shot_stats"), p.get("misc_stats") or {}
        if not shots or p["name"].upper() == "TEAM" or not int(p["games_played"]):
            continue
        name = p["name"]
        # Some exports move the family name before a generational suffix into checkname.
        if re.fullmatch(r"(?:II|III|IV|JR|SR),[A-Z ]+", p.get("checkname") or ""):
            suffix, full = p["checkname"].split(",", 1)
            if len(full.split()) > 1:
                name = f"{full.title()} {suffix}"
        yield dict(name=name, gp=int(p["games_played"]), gs=int(p["games_started"]),
                   g=int(shots["goals"]), a=int(shots["assists"]), pts=int(shots["points"]),
                   sh=int(shots["shots"]), gb=int(misc["ground_balls"]), to=int(misc["turnovers"]),
                   ct=int(misc["caused_turnovers"]), foW=int(misc["faceoffs_won"]),
                   foA=int(misc["faceoffs_taken"]), pen=float((p.get("penalty_stats") or {}).get("minutes") or 0))


def pdf_rows(text):
    virginia = "PLAYER GP-GS G A APG PTS SH" in text
    header = "PLAYER GP-GS G A APG PTS SH" if virginia else "NAME YR POS GP GS G A PTS"
    if header not in text:
        raise ValueError("unknown PDF statistics layout")
    body = text.split(header, 1)[1]
    for line in body.splitlines():
        if line.strip().startswith(("Totals", "GOALIES", "Game Log")):
            break
        if not re.match(r"^\d+ ", line):
            continue
        cols = line.split()
        if virginia:
            name, v = " ".join(cols[1:-18]), cols[-18:]
            gp, gs = v[0].split("-")
            g, a, pts, sh = v[1], v[2], v[4], v[5]
            gb, to, ct, fo = v[12:16]
            pen = float(v[-1].split("-")[-1])
        else:
            name = re.split(r"\s+(?:Fr|So|Jr|Sr|Gr)\b", " ".join(cols[1:-15]))[0]
            gp, gs, g, a, pts, _, _, gb, to, ct, fo, sh = cols[-15:-3]
            pen = None
        won, attempts = fo.split("-")
        if not name or int(g) + int(a) != int(pts) or int(won) > int(attempts):
            raise ValueError(f"invalid PDF row: {line}")
        yield dict(name=name, gp=int(gp), gs=int(gs), g=int(g), a=int(a), pts=int(pts),
                   sh=int(sh), gb=int(gb), to=int(to), ct=int(ct), foW=int(won), foA=int(attempts), pen=pen)


def report(site, year, cache, use_cache):
    from pypdf import PdfReader
    dest = Path(cache) / f"{site}-{year}.pdf"
    if dest.exists() and use_cache:
        raw = dest.read_bytes()
    else:
        with urllib.request.urlopen(REPORTS[site, year], timeout=40) as response:
            raw = response.read()
    reader = PdfReader(io.BytesIO(raw))
    text = "\n".join(page.extract_text() for page in reader.pages[:5])
    rows = list(pdf_rows(text))
    totals = re.search(r"Goals-Shot attempts (\d+)-(\d+)", text)
    goals = int(totals[1] if totals else re.search(r"\nGoals (\d+) ", text)[1])
    shots = int(totals[2] if totals else re.search(r"\nShots (\d+) ", text)[1])
    if sum(r["g"] for r in rows) != goals or sum(r["sh"] for r in rows) != shots:
        raise ValueError("PDF player totals failed reconciliation")
    # The season report and published 2025-26 roster disagree on two spellings.
    # Scope corrections to this document and jersey, never to a global name key.
    if (site, year) == ("fightingirish.com", "2026"):
        for row in rows:
            for number, printed, canonical in ((24, "Chris Reihnardt", "Chris Reinhardt"),
                                               (30, "Greg Guyton", "George Guyton")):
                if row["name"] == printed and f"\n{number} {printed} " in text:
                    row["name"] = canonical
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(raw)
    return rows


def fetch(site, year, get, parse, title, normalize, cache, use_cache):
    year = str(year)
    if site in CONFERENCES:
        rows, dates = [], []
        if (site, year) in REPORTS:
            try:
                rows = report(site, year, cache, use_cache)
            except Exception as exc:
                print(f"  ! {site} {year} PDF: {exc}, trying conference")
        if not rows:
            rows = list(conference_rows(site, year, get, dates))
        result = {normalize(r["name"]): dict(r, name=title(r["name"])) for r in rows}
        if len(result) != len(rows):
            raise ValueError(f"{site}: unresolved namesakes")
        if site == "gopsusports.com" and year == "2026":
            complete_penn_state(result, dates, normalize, cache, use_cache)
            for r in result.values():
                r["name"] = title(r["name"])
        return result
    page = get(url(site, "stats", year))
    splits = parse(page, conference=True)
    path = Path(cache) / "conference" / f"{site}-{year}.json"
    if splits:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(splits))
    else:
        path.unlink(missing_ok=True)
    return parse(page)

# Verified Sidearm programs. The IDs for D2 match the existing NetFront teams.
EXTRA = [
    ("ncaa-d2", "t-ncaa-m-adelphi", "Adelphi Panthers", "aupanthers.com"),
    ("ncaa-d2", "t-ncaa-m-pace", "Pace Setters", "paceuathletics.com"),
    ("ncaa-d3", "t-ncaa-m-salisbury", "Salisbury Sea Gulls", "suseagulls.com"),
    ("ncaa-d3", "t-ncaa-m-rit", "RIT Tigers", "ritathletics.com"),
    ("ncaa-d3", "t-ncaa-m-wesleyan", "Wesleyan Cardinals", "athletics.wesleyan.edu"),
]


# The Big Ten's 2026 export omits these three games from Penn State's WMT schedule.
# Only supplement dates actually missing from the conference feed.
PSU_BOX = {
    "2/1/2026": ("02-03", "tC2uro8RRhhtrJiaKTIj5RZXisEpACqUKTZip0MX"),
    "2/7/2026": ("02-10", "rFplDbv3d3QXD8txovRF6RoiUZ4nVPGXezBEZd5Y"),
    "3/7/2026": ("03-07", "nhx4FC4Qw5ubCXv4tGzDdbVwBvV31zLQOO8NNAh5"),
}


def box_rows(text):
    body = text.split("Home Individual Statistics\nPenn St.\n", 1)[1]
    table, total = body.split("\nTotals ", 1)
    result = []
    for raw in table.splitlines():
        if not re.match(r"^\d+ ", raw):
            continue
        cells = raw.split()
        g, a, pts, sh, _, gb, fo, to, ct, pen = cells[-10:]
        won, taken = ("0-0" if fo == "-" else fo).split("-")
        name = " ".join(cells[1:-10]).removesuffix(" *")
        result.append(dict(name=name, gp=1, gs=int("*" in cells), g=int(g), a=int(a), pts=int(pts),
                           sh=int(sh), gb=int(gb), foW=int(won), foA=int(taken), to=int(to), ct=int(ct),
                           pen=int(pen.split("-")[1])/60))
    for field, expected in zip(("g", "a", "pts", "sh"), total.split()[:4]):
        if sum(r[field] for r in result) != int(expected):
            raise ValueError(f"Penn State box score {field} mismatch")
    return result


def complete_penn_state(rows, dates, normalize, cache, use_cache):
    from datetime import datetime
    from pypdf import PdfReader
    played = {datetime.strptime(d, "%m/%d/%Y").date() for d in dates}
    for day, (stamp, doc) in PSU_BOX.items():
        date = datetime.strptime(day, "%m/%d/%Y").date()
        if date in played:
            continue
        path = Path(cache) / f"psu-{stamp}.pdf"
        if use_cache and path.exists():
            raw = path.read_bytes()
        else:
            url = f"https://storage.googleapis.com/gopsusports-prod/2026/{stamp.replace('-', '/')}/{doc}.pdf"
            with urllib.request.urlopen(url, timeout=40) as response:
                raw = response.read()
        text = "\n".join(p.extract_text() for p in PdfReader(io.BytesIO(raw)).pages[2:4])
        for row in box_rows(text):
            key = normalize(row["name"])
            if key not in rows:
                rows[key] = row
            else:
                for field, value in row.items():
                    if field != "name":
                        rows[key][field] += value
        played.add(date)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
    if len(played) != 16 or sum(r["g"] for r in rows.values()) != 200:
        raise ValueError("Incomplete Penn State 2026 report")


def roster_year(page, season):
    title = re.search(r"<title[^>]*>(.*?)</title>", page, re.S | re.I)
    if not title:
        return False
    years = re.findall(r"\b(20\d{2})(?:[-/](\d{2,4}))?\b", title[1])
    return any(int(("20" + end[-2:]) if end else start) == season for start, end in years)
