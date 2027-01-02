#!/usr/bin/env python3
"""Refresh committee, RPI and USILA from the published HTML, preserving prior editions."""
import argparse
import html
import json
import os
import re
import urllib.request
from datetime import date
from pathlib import Path

from ingest import POLL_MIN, SEASON, report, write_json

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "rankings.json")
HISTORY = os.path.join(ROOT, "public", "rankings-history.json")

SOURCES = {
    "committee": {
        "label": "NCAA committee top 10",
        "url": "https://www.ncaa.com/rankings/lacrosse-men/d1/di-committees-top-10",
    },
    "rpi": {
        "label": "NCAA RPI",
        "url": "https://www.ncaa.com/rankings/lacrosse-men/d1/ncaa-mens-lacrosse-rpi",
    },
    "usila": {
        "label": "USILA coaches poll",
        "url": "https://usila.org/index.aspx",
    },
}

def clean_team(raw):
    s = (raw or "").replace("\u00a0", " ").strip()
    s = re.sub(r"\s*\(\d+\)\s*$", "", s)          # first-place votes
    s = re.sub(r"^\d+\s+", "", s)                  # stray leading rank
    return s.strip()


def _dedupe(rows):
    seen, out = set(), []
    for r in sorted(rows, key=lambda x: x["rank"]):
        key = r["team"].lower()
        if not key or key in seen:
            continue
        seen.add(key)
        out.append(r)
    return out


def parse_committee(tables):
    rows = []
    for t in tables:
        for cells in t["rows"]:
            if len(cells) < 3:
                continue
            for i, c in enumerate(cells):
                if re.fullmatch(r"\d{1,2}", c or ""):
                    team = clean_team(cells[i + 1]) if i + 1 < len(cells) else ""
                    if not team or team.lower().startswith(("team", "rank")):
                        break
                    rows.append({
                        "rank": int(c), "team": team,
                        "record": cells[i + 2] if i + 2 < len(cells) else "", "extra": "",
                    })
                    break
    return _dedupe(rows)


def parse_rpi(tables):
    rows = []
    for t in tables:
        for cells in t["rows"]:
            if len(cells) < 3 or not re.fullmatch(r"\d{1,3}", cells[0] or ""):
                continue
            rows.append({
                "rank": int(cells[0]),
                "team": clean_team(cells[1]),
                "record": cells[2],
                "extra": cells[3] if len(cells) > 3 else "",
            })
    return _dedupe(rows)


def parse_usila(tables):
    """usila.org prints D1, D2 and D3 polls; keep only the Division I table."""
    rows = []
    for t in tables:
        if not re.search(r"division\s+i\b", t["heading"], re.I):
            continue
        for cells in t["rows"]:
            if len(cells) < 2:
                continue
            team = clean_team(cells[0])
            if not team or team.lower().startswith(("team", "rank", "others", "receiving")):
                continue
            if not re.fullmatch(r"\d{1,2}", cells[1] or ""):
                continue
            pts = cells[2] if len(cells) > 2 else ""
            rows.append({
                "rank": int(cells[1]), "team": team, "record": "",
                "extra": f"{pts} pts" if re.fullmatch(r"\d+", pts or "") else "",
            })
    return _dedupe(rows)


PARSERS = {"committee": parse_committee, "rpi": parse_rpi, "usila": parse_usila}


def extract(key, page):
    heading = ""
    if key == "rpi" and not re.search(rf"Through Games [^<]{{1,32}}\b{SEASON}\b", page, re.I):
        raise ValueError("wrong RPI campaign")
    if key == "usila":
        for match in re.finditer(r"var component\s*=\s*", page):
            try:
                obj, _ = json.JSONDecoder().raw_decode(page, match.end())
            except ValueError:
                continue
            if obj.get("type") != "ads":
                continue
            data = obj["data"]
            if data["location"]["title"] != "Division I Rankings HTML Ad":
                continue
            page = html.unescape(data["campaigns"][0]["html"])
            header = re.search(r"<strong>(.*?)</strong>", page, re.S)
            heading = header[1] if header else ""
            if not re.search(rf"\b{SEASON}\s+DIVISION I\b", heading, re.I):
                raise ValueError("wrong USILA edition")
            break
        else:
            raise ValueError("missing USILA rankings component")
    tables = []
    for table in re.findall(r"<table\b[^>]*>(.*?)</table>", page, re.S):
        rows = []
        for tr in re.findall(r"<tr\b[^>]*>(.*?)</tr>", table, re.S):
            cells = re.findall(r"<t[dh]\b[^>]*>(.*?)</t[dh]>", tr, re.S)
            rows.append([" ".join(html.unescape(re.sub("<[^>]*>", "", c)).split()) for c in cells])
        if len(rows) >= 8:
            tables.append(dict(heading=heading, rows=rows))
    rows = PARSERS[key](tables)
    minimum = POLL_MIN[key]
    if len(rows) < minimum or rows[0]["rank"] != 1 or (key == "committee" and len(rows) != 10):
        raise ValueError("unexpected poll coverage")
    return rows, heading


def fetch(key):
    cfg = SOURCES[key]
    request = urllib.request.Request(cfg["url"], headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=30) as response:
        rows, heading = extract(key, response.read().decode())
    label = cfg["label"] + (" · " + heading.title() if heading else "")
    return dict(key=key, source=label, rows=rows, fetched=date.today().isoformat())


def refresh(only=None):
    previous = json.loads(Path(OUT).read_text()) if Path(OUT).exists() else {}
    by_key = {p["key"]: p for p in previous.get("polls", [])}
    history = json.loads(Path(HISTORY).read_text()) if Path(HISTORY).exists() else []
    for key in SOURCES:
        if only and key != only:
            continue
        try:
            poll = fetch(key)
            if len(poll["rows"]) < .95 * len(by_key.get(key, {}).get("rows", [])):
                raise ValueError("poll lost teams")
        except (OSError, ValueError, KeyError, IndexError, TypeError) as exc:
            if key not in by_key:
                raise
            print(f"! {key}: {exc}, retaining previous poll")
            by_key[key]["stale"] = True
            report("rankings", "retained", poll=key, edition=by_key[key]["fetched"])
            continue
        by_key[key] = poll
        report("rankings", "live", poll=key, accepted=len(poll["rows"]), edition=poll["fetched"])
        prior = [h for h in history if h["key"] == key]
        if not prior or prior[-1]["rows"] != poll["rows"]:
            history = [h for h in history if (h["key"], h["fetched"]) != (key, poll["fetched"])]
            history.append(poll)
    polls = [by_key[key] for key in SOURCES if key in by_key]
    write_json(OUT, dict(fetched=max(p["fetched"] for p in polls), polls=polls))
    write_json(HISTORY, sorted(history, key=lambda h: (h["fetched"], h["key"])))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", choices=SOURCES)
    refresh(parser.parse_args().only)
