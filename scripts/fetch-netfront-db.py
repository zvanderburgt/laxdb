#!/usr/bin/env python3
"""Fetch the NetFront lacrosse database — netfrontsports.com/lacrosse.

NetFront rebuilt its box-lacrosse stats site into a full player database: 693
clubs across 29 competitions, every club page carrying one season of roster +
stat lines at a time and offering the rest as `?season=<id>` links. Crucially
every roster row links to `/lacrosse/player/<slug>-<id>/`, so the site hands us
a stable player id — the cross-league identity key the old providers (and our
own name matching) cannot give us.

This script walks the site's own team sitemap and writes one JSON record per
club-season to a JSONL file, keyed by club, season and phase. Completed historical seasons are reused.

  python3 scripts/fetch-netfront-db.py                        # every club
  python3 scripts/fetch-netfront-db.py --league ncaa-mens-d2  # one competition
  python3 scripts/fetch-netfront-db.py --limit 6 --verbose    # smoke test
  python3 scripts/fetch-netfront-db.py --min-season 2012

Team slug -> competition is not in the slug (an NCAA slug is just
`ncaa-m-<school>`), so the competition comes from each page's own chip
("NCAA Division II Men's Lacrosse"). Collect the mapping from the output.
"""
import argparse
from ingest import SEASON, report
import json
import os
import re
import sys
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from html import unescape

BASE = "https://netfrontsports.com/lacrosse"
TEAM_SITEMAP = f"{BASE}/team-sitemap.xml"
UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/131.0.0.0 Safari/537.36")

_lock = threading.Lock()


def get(url, tries=3, timeout=40):
    last = RuntimeError(f"GET failed: {url}")
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": UA,
                "Accept": "text/html,application/xhtml+xml",
                "Accept-Language": "en-US,en;q=0.9",
            })
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:  # noqa: BLE001 - transient network
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise last


def clean(s):
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", unescape(s)).strip()


def cells(tr):
    return [clean(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]


def num(v):
    try:
        return float(str(v).replace(",", "").strip())
    except Exception:  # noqa: BLE001
        return 0


def parse_team_page(html):
    """-> (header dict, [season link dicts], {season id: roster rows})"""
    head = {}
    m = re.search(r"<h1[^>]*>(.*?)</h1>", html, re.S)
    if m:
        head["name"] = clean(m.group(1))
    m = re.search(r"<h1[^>]*>.*?</h1>\s*<p>(.*?)</p>", html, re.S)
    if m:
        bits = [b.strip() for b in clean(m.group(1)).split("·")]
        head["group"] = bits[0] if bits else ""
        head["city"] = bits[1] if len(bits) > 1 else ""
        head["region"] = bits[2] if len(bits) > 2 else ""
    chips = re.findall(r'<li>(.*?)</li>', html[html.find("nfs-tm-chips"):
                                               html.find("nfs-tm-chips") + 600], re.S)
    chips = [clean(c) for c in chips]
    for c in chips:
        if "season" in c.lower() and "record" in c.lower():
            head["seasonsOnRecord"] = int(num(c.split()[0]))
        elif c.lower().startswith("since"):
            head["since"] = int(num(c.split()[-1]))
        elif c:
            head.setdefault("competition", c)
    m = re.search(r'<span class="nfs-site-logo[^"]*">\s*<img src="([^"]+)"', html)
    if m:
        head["logo"] = m.group(1)

    seasons = {}
    for sid, year, phase, comp in re.findall(
            r'href="[^"]*\?season=(\d+)#tm-season"[^>]*>\s*<b>(\d{4})</b>'
            r'\s*<span>(.*?)</span>\s*<small>(.*?)</small>', html, re.S):
        seasons[sid] = {"id": sid, "year": int(year), "phase": clean(phase),
                        "competition": clean(comp)}

    rosters = {}
    # A season box holds up to two tables — skaters (PLAYER GP G A PTS PIM) then
    # goalies (GOALIE GP W L GAA SV% SO) — under one "YYYY <phase> player stats"
    # heading, and no separate heading of its own for the goalie table. So walk
    # every nfs-tm-table and attribute it to the nearest preceding dated heading;
    # the career tables ("SEASONS" column) and the leaders boxes are dropped.
    heads = [(m.start(), int(m.group(1)), clean(m.group(2)), clean(m.group(3)))
             for m in re.finditer(r'<h2 class="nfs-tm-boxhead">(\d{4})\s*([^<]*?)'
                                  r'\s*player stats(?:<span>(.*?)</span>)?', html, re.S)]
    for tbl in re.finditer(r'<table class="nfs-tm-table">(.*?)</table>', html, re.S):
        prior = [h for h in heads if h[0] < tbl.start()]
        if not prior:
            continue
        _, year, phase, comp = prior[-1]
        block = tbl.group(1)
        th = [clean(h).lower() for h in re.findall(r"<th[^>]*>(.*?)</th>", block, re.S)]
        if "seasons" in th:  # career aggregate, not this season
            continue
        if "goalie" in th:
            is_goal = True
        elif "player" in th:
            is_goal = False
        else:
            continue
        idx = {k: th.index(k) for k in th}
        rows = []
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", block, re.S):
            c = cells(tr)
            if not c:
                continue
            a = re.search(r'href="((?:https?://[^"]*?)?/lacrosse/player/([a-z0-9-]+)-(\d+)/)"'
                          r'[^>]*>(.*?)</a>', tr, re.S)
            name = clean(a.group(4)) if a else c[0]
            if not name:
                continue
            get = lambda k: (num(c[idx[k]]) if k in idx and idx[k] < len(c) else 0)  # noqa: E731
            row = {
                "name": name,
                "npId": int(a.group(3)) if a else None,
                "npSlug": a.group(2) if a else None,
                "gp": int(get("gp")),
            }
            if is_goal:
                row.update(gk=True,
                           w=int(get("w")), l=int(get("l")),
                           gaa=round(get("gaa"), 2), svp=round(get("sv%"), 3),
                           so=int(get("so")))
            else:
                row.update(gk=False,
                           g=int(get("g")), a=int(get("a")),
                           pts=int(get("pts")) or int(get("g") + get("a")),
                           pim=int(get("pim")))
                # some competitions publish a wider box (shots, faceoffs, GB)
                for extra in ("sh", "sog", "gb", "ct", "to"):
                    if extra in idx:
                        row[extra] = int(get(extra))
            rows.append(row)
        slot = rosters.setdefault((year, phase), {"year": year, "phase": phase,
                                                 "competition": comp or head.get("competition", ""),
                                                 "rows": []})
        slot["rows"].extend(rows)
    return head, seasons, rosters


def team_slugs():
    xml = get(TEAM_SITEMAP)
    out = []
    for loc in re.findall(r"<loc>([^<]+)</loc>", xml):
        slug = loc.rstrip("/").split("/team/")[-1]
        if slug:
            out.append(slug)
    return out


def fetch_team(slug, min_season, verbose=False, cached=None, active_year=None):
    base = f"{BASE}/team/{slug}/"
    if active_year is None:
        active_year = SEASON
    html = get(base)
    head, seasons, rosters = parse_team_page(html)
    head["slug"] = slug
    records = []
    if not rosters and not seasons:
        if cached and any(k[0] == slug for k in cached):
            raise ValueError(f"{slug} no longer lists any seasons")
        return head, []
    for sid, meta in seasons.items():
        if meta["year"] < min_season or meta["year"] > SEASON:
            continue
        key = (meta["year"], meta["phase"])
        if cached and (slug, int(sid), meta["phase"]) in cached and meta["year"] < active_year:
            continue
        block = rosters.get(key)
        if block is None:  # the base page only rendered one season
            try:
                block = parse_team_page(get(f"{base}?season={sid}"))[2].get(key)
            except Exception as exc:
                raise RuntimeError(f"{slug} season {sid}: {exc}") from exc
        if not block or not block["rows"]:
            if cached and (slug, int(sid), meta["phase"]) in cached:
                raise ValueError(f"{slug} season {sid} lost all rows")
            continue
        records.append({
            "teamSlug": slug,
            "teamName": head.get("name", slug),
            "city": head.get("city", ""),
            "region": head.get("region", ""),
            "logo": head.get("logo", ""),
            "competition": block["competition"] or head.get("competition", ""),
            "seasonId": int(sid),
            "year": block["year"],
            "phase": block["phase"],
            "rows": block["rows"],
        })
    if verbose:
        print(f"  {slug}: {len(records)} club-seasons, "
              f"{sum(len(r['rows']) for r in records)} rows", flush=True)
    return head, records


def cache_key(rec):
    return rec["teamSlug"], int(rec["seasonId"]), rec["phase"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=".scratch/netfront-db.jsonl")
    ap.add_argument("--league", help="only slugs starting with this prefix "
                                     "(e.g. ncaa-m, ojll, rmll)")
    ap.add_argument("--limit", type=int)
    ap.add_argument("--min-season", type=int, default=2012)
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--refresh", action="store_true", help="also refresh completed seasons")
    ap.add_argument("--active-year", type=int, default=SEASON)
    args = ap.parse_args()

    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    cache = {}
    if os.path.exists(args.out):
        with open(args.out) as fh:
            for line in fh:
                rec = json.loads(line)
                cache[cache_key(rec)] = rec

    slugs = team_slugs()
    if args.league:
        slugs = [s for s in slugs if s.startswith(args.league)]
    todo = list(dict.fromkeys(slugs))
    if args.limit:
        todo = todo[:args.limit]
    print(f"{len(slugs)} clubs match, {len(cache)} seasons cached, "
          f"{len(todo)} to go", flush=True)

    t0 = time.time()
    written = rows = 0
    errs = 0
    if not todo:
        raise RuntimeError("empty NetFront club list")
    known = frozenset(cache)
    with ThreadPoolExecutor(args.workers) as pool:
        futures = {pool.submit(fetch_team, s, args.min_season, args.verbose, known,
                               0 if args.refresh else args.active_year): s
                   for s in todo}
        for i, fut in enumerate(futures, 1):
            slug = futures[fut]
            try:
                head, records = fut.result()
            except Exception as e:  # noqa: BLE001
                errs += 1
                print(f"  ! {slug}: {e}", flush=True)
                continue
            if not records and not head.get("name"):
                errs += 1
                print(f"  ! {slug}: no team header or rows", flush=True)
                continue
            for rec in records:
                rec["teamName"] = head.get("name", rec["teamName"])
                cache[cache_key(rec)] = rec
                written += 1
                rows += len(rec["rows"])

            if i % 25 == 0:
                el = time.time() - t0
                print(f"  {i}/{len(todo)} clubs  {written} club-seasons  "
                      f"{rows} rows  {el:.0f}s", flush=True)
    report("netfront", "partial" if errs else "parsed", year=args.active_year, accepted=written,
           cached=len(cache), rows=rows, failed=errs)
    if not cache:
        raise RuntimeError("No NetFront records found")
    # Save successful club-seasons even on a partial run. Keep the previous
    # entries for failed requests and block publication until a clean retry.
    with open(args.out + ".tmp", "w") as out:
        for key in sorted(cache):
            out.write(json.dumps(cache[key], ensure_ascii=False) + "\n")
    os.replace(args.out + ".tmp", args.out)
    if errs:
        raise RuntimeError(f"{errs} NetFront fetch failures, successful records cached for retry")
    print(f"done: {written} club-seasons, {rows} player-seasons, {errs} errors, "
          f"{time.time() - t0:.0f}s -> {args.out}", flush=True)


if __name__ == "__main__":
    sys.exit(main())
