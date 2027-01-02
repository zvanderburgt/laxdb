#!/usr/bin/env python3
"""Fill PLL player bios from the stats site's own player pages.

The stats API (`/api/v4/players/season-stats`) carries no bio fields, and
`premierlacrosseleague.com/api/players/<slug>` answers 403 to a scripted request.
The rendered stats page `https://stats.premierlacrosseleague.com/players/<slug>`
answers 200 to a plain urllib request and embeds the profile the app hydrates from
(`initialData` in the Next.js flight payload): birth date, handedness, height,
weight, high school, hometown and college. One page per player, ~450 players.

  python3 scripts/fetch-pll-profiles.py             # report, no writes
  python3 scripts/fetch-pll-profiles.py --apply     # write data.json
  python3 scripts/fetch-pll-profiles.py --refresh   # ignore the parsed cache
  python3 scripts/fetch-pll-profiles.py --limit 5   # smoke run

Rules: only empty fields are filled; a page whose `officialId` differs from the
player's PLL identity (`p-pll-<id>`) is skipped; handedness is stored only as a
single throwing hand (`L` | `R`), so the two-handed `R/L` value is counted and
left blank. Parsed pages are cached per slug under `scripts/.cache/pll-profiles/`
with a `.miss` marker for a page that 404s.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "public", "data.json")
CACHE = os.path.join(ROOT, "scripts", ".cache", "pll-profiles")

UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/131.0.0.0 Safari/537.36")
BASE = "https://stats.premierlacrosseleague.com/players/"

CHUNK = re.compile(r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)')
FIELDS = ("officialId", "slug", "dob", "handedness", "height", "weight", "highSchool",
          "hometown", "college", "country", "countryCode")
ISO_DATE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")


def get(url: str, tries: int = 3) -> str:
    last: Exception = RuntimeError(url)
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": UA, "Accept": "text/html", "Accept-Language": "en-US,en;q=0.9"})
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (400, 404, 410):
                break
            time.sleep(1.2 * (attempt + 1))
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.2 * (attempt + 1))
    raise last


def flight_text(html: str) -> str:
    return "".join(json.loads(c) for c in CHUNK.findall(html))


def initial_data(flight: str) -> dict | None:
    """The JSON object after `"initialData":`, read brace-balanced (not regexed)."""
    i = flight.find('"initialData":')
    if i < 0:
        return None
    j = flight.find("{", i)
    if j < 0:
        return None
    depth, k, in_str, esc = 0, j, False, False
    while k < len(flight):
        ch = flight[k]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                k += 1
                break
        k += 1
    try:
        blob = json.loads(flight[j:k])
    except Exception:  # noqa: BLE001
        return None
    return blob if isinstance(blob, dict) else None


def parse_page(html: str) -> dict | None:
    data = initial_data(flight_text(html))
    if not data:
        return None
    return {f: data.get(f) for f in FIELDS}


def height_in(value) -> int | None:
    m = re.match(r"^\s*(\d)\s*'\s*(\d{1,2})", str(value or "").strip())
    if not m:
        return None
    inches = int(m.group(1)) * 12 + int(m.group(2))
    return inches if 55 <= inches <= 96 else None


def weight_lb(value) -> int | None:
    m = re.search(r"\d{2,3}", str(value or ""))
    if not m:
        return None
    n = int(m.group(0))
    return n if 100 <= n <= 350 else None


def dob_iso(value) -> str | None:
    m = ISO_DATE.match(str(value or "").strip())
    if not m:
        return None
    year, month, day = (int(x) for x in m.groups())
    if not (1950 <= year <= 2015 and 1 <= month <= 12 and 1 <= day <= 31):
        return None
    return f"{year:04d}-{month:02d}-{day:02d}"


def hometown(city_state) -> tuple[str, str]:
    text = re.sub(r"\s+", " ", str(city_state or "")).strip()
    if not text:
        return "", ""
    if "," in text:
        city, state = (p.strip() for p in text.rsplit(",", 1))
        return city, state
    return text, ""


def cache_paths(slug: str) -> tuple[str, str]:
    return os.path.join(CACHE, f"{slug}.json"), os.path.join(CACHE, f"{slug}.miss")


def read_cache(slug: str) -> tuple[dict | None, str]:
    """(record, status) — status is 'hit', 'miss' or 'none'."""
    rec_path, miss_path = cache_paths(slug)
    if os.path.exists(rec_path):
        try:
            with open(rec_path) as f:
                return json.load(f), "hit"
        except Exception:  # noqa: BLE001
            return None, "none"
    if os.path.exists(miss_path):
        return None, "miss"
    return None, "none"


def url_slugs(slug: str) -> list[str]:
    """The PLL site slug; ours can carry a `-2` dedupe suffix the site does not."""
    base = re.sub(r"-\d+$", "", slug)
    return [slug] if base == slug else [slug, base]


def fetch_one(slug: str, oid: str, refresh: bool) -> tuple[str, dict | None, str]:
    """(slug, record, outcome) with outcome in hit/cached/miss/mismatch/error/parse_fail."""
    if not refresh:
        rec, status = read_cache(slug)
        if status == "hit":
            return slug, rec, "cached"
        if status == "miss":
            return slug, None, "miss"
    rec_path, miss_path = cache_paths(slug)
    parsed_other = False
    for url_slug in url_slugs(slug):
        try:
            html = get(BASE + url_slug)
        except urllib.error.HTTPError as e:
            if e.code in (404, 410):
                continue
            return slug, None, "error"
        except Exception:  # noqa: BLE001
            return slug, None, "error"
        rec = parse_page(html)
        if not rec or not rec.get("officialId"):
            continue
        if str(rec["officialId"]) != oid:
            parsed_other = True          # the slug belongs to another PLL identity
            continue
        with open(rec_path, "w") as f:
            json.dump(rec, f, separators=(",", ":"))
        if os.path.exists(miss_path):
            os.remove(miss_path)
        return slug, rec, "hit"
    with open(miss_path, "w") as f:
        f.write("mismatch" if parsed_other else "missing")
    return slug, None, ("mismatch" if parsed_other else "miss")


def coverage(players: list[dict]) -> dict[str, int]:
    out = {"dob": 0, "hand": 0, "highSchool": 0, "heightIn": 0, "weightLb": 0, "hometown": 0}
    for p in players:
        for k in ("dob", "hand", "highSchool", "heightIn", "weightLb"):
            if p.get(k):
                out[k] += 1
        if (p.get("birthplace") or {}).get("city"):
            out["hometown"] += 1
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--refresh", action="store_true")
    ap.add_argument("--limit", type=int, help="only the first N players (smoke run)")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--data", default=DATA)
    args = ap.parse_args()

    with open(args.data) as f:
        data = json.load(f)

    targets = [p for p in data["players"] if p["id"].startswith("p-pll-")]
    if args.limit:
        targets = targets[:args.limit]
    before = coverage(targets)
    print(f"PLL players: {len(targets)} · cache {CACHE}")

    os.makedirs(CACHE, exist_ok=True)
    records: dict[str, dict] = {}
    outcomes: dict[str, int] = {}
    lock = threading.Lock()
    done = 0
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        jobs = [(p["slug"], p["id"].split("p-pll-", 1)[1]) for p in targets]
        for slug, rec, outcome in pool.map(lambda job: fetch_one(job[0], job[1], args.refresh),
                                           jobs):
            outcomes[outcome] = outcomes.get(outcome, 0) + 1
            if rec:
                records[slug] = rec
            with lock:
                done += 1
                if done % 50 == 0:
                    print(f"  fetched {done}/{len(targets)}")
    print("  " + " · ".join(f"{k} {v}" for k, v in sorted(outcomes.items())))

    filled = {k: 0 for k in ("dob", "hand", "highSchool", "heightIn", "weightLb", "hometown")}
    mismatch = two_handed = other_hand = 0
    for p in targets:
        rec = records.get(p["slug"])
        if not rec:
            continue
        # identity guard: the page must be the player our PLL identity names
        oid = p["id"].split("p-pll-", 1)[1]
        got = str(rec.get("officialId") or "")
        if got and got != oid:
            mismatch += 1
            continue

        dob = dob_iso(rec.get("dob"))
        if dob and not p.get("dob"):
            p["dob"] = dob
            filled["dob"] += 1

        hand = str(rec.get("handedness") or "").strip().upper()
        if hand in ("L", "R"):
            if not p.get("hand"):
                p["hand"] = hand
                filled["hand"] += 1
        elif hand.replace(" ", "") in ("R/L", "L/R"):
            two_handed += 1
        elif hand:
            other_hand += 1

        ht = height_in(rec.get("height"))
        if ht and not p.get("heightIn"):
            p["heightIn"] = ht
            filled["heightIn"] += 1

        wt = weight_lb(rec.get("weight"))
        if wt and not p.get("weightLb"):
            p["weightLb"] = wt
            filled["weightLb"] += 1

        hs = re.sub(r"\s+", " ", str(rec.get("highSchool") or "")).strip()
        if 1 < len(hs) <= 80 and not p.get("highSchool"):
            p["highSchool"] = hs
            filled["highSchool"] += 1

        city, state = hometown(rec.get("hometown"))
        bp = p.get("birthplace")
        if not isinstance(bp, dict):
            bp = p["birthplace"] = {"city": "", "state": "", "country": "USA"}
        if city and not bp.get("city"):
            bp["city"] = city
            filled["hometown"] += 1
        if state and not bp.get("state"):
            bp["state"] = state

        if args.verbose and any(rec.get(k) for k in ("dob", "handedness", "highSchool")):
            print(f"  {p['slug']:<26} dob={p.get('dob') or '-':<10} hand={p.get('hand') or '-':<2} "
                  f"ht={p.get('heightIn') or '-':<3} wt={p.get('weightLb') or '-':<3} "
                  f"hs={p.get('highSchool') or '-'}")

    after = coverage(targets)
    print("\nfilled: " + " · ".join(f"{k} {v}" for k, v in filled.items()))
    print(f"skipped: two-handed (R/L) {two_handed} · other hand value {other_hand} · "
          f"officialId mismatch {mismatch}")
    print("PLL coverage (players with a value): " +
          " · ".join(f"{k} {before[k]}→{after[k]}" for k in before))

    if not args.apply:
        print("dry run — pass --apply to write")
        return 0
    with open(args.data, "w") as f:
        json.dump(data, f, separators=(",", ":"))
    print(f"wrote {args.data}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
