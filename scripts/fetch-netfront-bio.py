#!/usr/bin/env python3
"""Read NetFront player profiles for the bio fields the club pages do not carry.

The database's team pages give stat lines only. Each `/lacrosse/player/<slug>-<id>/`
page adds a "Player facts" block — position, hometown, high school, height —
which is populated for NCAA rows and near-empty for box rows (measured: 25/204
profiles have a hometown across a stratified sample, 0/204 have a birth date,
a hand or a weight). NCAA is the default. Use --box-sample N to measure box-only coverage.

  python3 scripts/fetch-netfront-bio.py --competition ncaa   # D-I and D-II men
  python3 scripts/fetch-netfront-bio.py --all

Writes JSONL keyed by NetFront player id; `import-netfront-db.py --bio` fills
the dataset from it without overwriting a value we already hold.
"""
import argparse
from ingest import report
import json
import os
import re
import sys
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from html import unescape

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = "https://netfrontsports.com/lacrosse/player"
UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/131.0.0.0 Safari/537.36")

CODES = {
    "g": "G", "goaltender": "G", "goalie": "G", "gk": "G",
    "a": "A", "attack": "A", "att": "A",
    "m": "M", "mf": "M", "midfield": "M", "middie": "M",
    "d": "D", "defence": "D", "defense": "D",
    "lsm": "LSM", "long-stick": "LSM", "longstick": "LSM", "long": "LSM",
    "fo": "FO", "faceoff": "FO",
    "t": "T", "transition": "T", "f": "F", "forward": "F", "r": "R", "runner": "R",
}

EXCLUDE = ("Women's", "Female", "Minto Cup", "Mann Cup")


def get(url, tries=3):
    last = RuntimeError(url)
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": UA, "Accept": "text/html", "Accept-Language": "en-US,en;q=0.9"})
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.2 * (attempt + 1))
    raise last


def text(s):
    return re.sub(r"\s+", " ", unescape(re.sub(r"<[^>]+>", " ", s))).strip()


def height_in(v):
    m = re.match(r"^(\d)\s*[-'’]\s*(\d{1,2})", (v or "").strip())
    if m:
        return int(m.group(1)) * 12 + int(m.group(2))
    m = re.match(r"^(\d)\s*(\d{2})$", (v or "").strip())
    if m:
        return int(m.group(1)) * 12 + int(m.group(2))
    return None


def weight_lb(v):
    m = re.search(r"(\d{2,3})", v or "")
    if not m:
        return None
    n = int(m.group(1))
    return n if 100 <= n <= 350 else None


def parse(html):
    facts = {}
    for dt, dd in re.findall(r"<dt>(.*?)</dt>\s*<dd>(.*?)</dd>", html, re.S):
        facts[text(dt).lower()] = text(dd)
    out = {}
    dash = {"", "—", "-", "–"}
    pos = facts.get("position", "")
    token = pos.split()[0].lower().rstrip(".,") if pos and pos not in dash else ""
    out["position"] = pos
    out["code"] = CODES.get(token)
    ht = facts.get("height", "")
    out["heightIn"] = None if ht in dash else height_in(ht)
    if not out["heightIn"]:
        m = re.search(r"\b(\d)-(\d{1,2})\b", pos or "")
        out["heightIn"] = int(m.group(1)) * 12 + int(m.group(2)) if m else None
    wt = facts.get("weight", "")
    out["weightLb"] = None if wt in dash else weight_lb(wt)
    if not out["weightLb"]:
        m = re.search(r"(\d{3})\s*Lbs", pos or "", re.I)
        out["weightLb"] = int(m.group(1)) if m else None
    home = facts.get("hometown", "")
    if home not in dash:
        bits = [b.strip() for b in home.split(",")]
        out["hometown"] = bits[0]
        out["region"] = bits[1] if len(bits) > 1 else ""
    hs = facts.get("high school", "")
    out["highSchool"] = "" if hs in dash else hs
    out["country"] = "" if facts.get("country", "") in dash else facts.get("country", "")
    out["dob"] = "" if facts.get("date of birth", "") in dash else facts.get("date of birth", "")
    out["hand"] = "" if facts.get("hand", "") in dash else facts.get("hand", "")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=os.path.join(ROOT, ".scratch", "netfront-db.jsonl"))
    ap.add_argument("--out", default=os.path.join(ROOT, ".scratch", "netfront-bio.jsonl"))
    ap.add_argument("--competition", default="ncaa", help="substring filter, default 'ncaa'")
    ap.add_argument("--box-sample", type=int, help="Sample this many box-only players per competition")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--limit", type=int)
    ap.add_argument("--refresh", action="store_true")
    args = ap.parse_args()

    people, college, groups = {}, set(), {}
    for line in open(args.source):
        r = json.loads(line)
        comp = r["competition"]
        if any(x in comp for x in EXCLUDE):
            continue
        if not args.box_sample and not args.all and args.competition.lower() not in comp.lower():
            continue
        for row in r["rows"]:
            if not row.get("npId"):
                continue
            if "ncaa" in comp.lower():
                college.add(row["npId"])
            else:
                groups.setdefault(comp, set()).add(row["npId"])
            if row["npId"] not in people:
                people[row["npId"]] = (row.get("npSlug") or "p", row["name"])
    ids = list(people)
    if args.box_sample:
        if args.box_sample < 1:
            ap.error("sample size must be positive")
        ids = []
        for comp in sorted(groups):
            ids.extend(sorted(groups[comp] - college - set(ids))[:args.box_sample])
    if args.limit:
        ids = ids[:args.limit]

    done = set()
    if os.path.exists(args.out):
        for line in open(args.out):
            try:
                bio = json.loads(line)
                if not bio.get("error") and not args.refresh:
                    done.add(bio["npId"])
            except Exception:  # noqa: BLE001
                pass
    todo = [i for i in ids if i not in done]
    print(f"{len(ids)} players in scope, {len(done)} already read, {len(todo)} to go", flush=True)

    lock = threading.Lock()
    t0 = time.time()
    n = bad = 0

    def one(pid):
        slug, name = people[pid]
        url = f"{BASE}/{slug}-{pid}/"
        try:
            rec = parse(get(url))
        except Exception as e:  # noqa: BLE001
            return {"npId": pid, "name": name, "error": str(e)[:120]}
        rec.update(npId=pid, name=name)
        return rec

    with open(args.out, "a") as out, ThreadPoolExecutor(args.workers) as pool:
        for i, rec in enumerate(pool.map(one, todo), 1):

            if "error" in rec:
                bad += 1
            else:
                out.write(json.dumps(rec, ensure_ascii=False) + "\n")
                n += 1
            if i % 1000 == 0:
                out.flush()
                with lock:
                    print(f"  {i}/{len(todo)}  {time.time() - t0:.0f}s", flush=True)
    report("netfront-bio", "partial" if bad else "parsed", requested=len(todo), cached=len(ids)-len(todo),
           accepted=n, failed=bad, sample=args.box_sample)
    if bad and not n:
        raise RuntimeError("All NetFront profile requests failed")
    filled = sum(1 for _ in open(args.out))
    print(f"done: {n} profiles read, {bad} errors, {filled} rows in {args.out}, "
          f"{time.time() - t0:.0f}s", flush=True)


if __name__ == "__main__":
    sys.exit(main())
