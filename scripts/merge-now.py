#!/usr/bin/env python3
"""Resolve player identities after enrichment. Save input snapshots and the decision journal."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import runpy
import shutil
import tempfile

from player_identity import unique_ids, source_identities, provider_conflict, name_key, season_key

ROOT = Path(__file__).resolve().parents[1]


def save(directory, data, games, journal):
    history = ROOT / ".scratch" / "merge-history"
    history.mkdir(exist_ok=True, parents=True)
    backup = Path(tempfile.mkdtemp(dir=history))
    files = {"data.json": data, "games.json": games}
    for name in files:
        shutil.copy2(directory / name, backup / name)
    (backup / "decisions.json").write_text(json.dumps(journal, indent=2))
    print(f"Merge history: {backup}")
    try:
        for name, obj in files.items():
            tmp = directory / (name + ".new")
            with tmp.open("w") as f:
                json.dump(obj, f, separators=(",", ":"))
        for name in files:
            (directory / (name + ".new")).replace(directory / name)
    except BaseException:
        for name in files:
            shutil.copy2(backup / name, directory / name)
        raise


def preserve_routes(data, baseline, logs):
    """Reuse public IDs and URLs for unambiguously linked provider records."""
    from collections import Counter
    prior_teams = {t["id"]: t for t in baseline.get("teams", [])}
    for t in data.get("teams", []):
        old = prior_teams.get(t["id"])
        if old and old.get("slug") == t["slug"] and old.get("logo") and not t.get("logo"):
            t["logo"] = old["logo"]
    by_id = {p["id"]: p for p in baseline["players"]}
    by_source = {}
    for p in baseline["players"]:
        for source in source_identities(p):
            by_source[source] = p if source not in by_source else None
    candidates = {}
    for p in data["players"]:
        matches = {old["slug"]: old for key in source_identities(p) if (old := by_source.get(key))}
        old = by_id.get(p["id"])
        if (not matches and old and name_key(p["name"]) == name_key(old["name"])
                and {season_key(s) for s in old["seasons"]} & {season_key(s) for s in p["seasons"]}):
            matches[old["slug"]] = old
        if len(matches) == 1:
            old = next(iter(matches.values()))
            if provider_conflict(p, old) or (p.get("dob") and old.get("dob") and p["dob"] != old["dob"]):
                continue
            candidates[p["id"]] = old
    counts = Counter(p["slug"] for p in candidates.values())
    ids = {p["id"] for p in data["players"]}
    slugs = {p["slug"] for p in data["players"]}
    for p in data["players"]:
        old = candidates.get(p["id"])
        if not old or counts[old["slug"]] != 1:
            continue
        for field in ("photo", "hometown", "heightIn", "weightLb", "hand", "dob", "highSchool"):
            if not p.get(field) and old.get(field):
                p[field] = old[field]
        if old.get("careerLine") and not p.get("careerLine") and p["seasons"] == old["seasons"]:
            p["careerLine"] = old["careerLine"]
        if old["id"] not in ids:
            if p["id"] in logs:
                logs[old["id"]] = logs.pop(p["id"])
            p["id"] = old["id"]
            ids.add(p["id"])
        if old["slug"] not in slugs:
            for alias, target in data["meta"]["playerAliases"].items():
                if target == p["slug"]:
                    data["meta"]["playerAliases"][alias] = old["slug"]
            p["slug"] = old["slug"]
            slugs.add(p["slug"])
    active = {p["slug"] for p in data["players"]}
    aliases = data["meta"]["playerAliases"]
    for current in active:
        aliases.pop(current, None)
    for alias, target in baseline["meta"].get("playerAliases", {}).items():
        if alias not in active and target in active:
            aliases.setdefault(alias, target)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--baseline", type=Path, help="previous dataset for stable IDs and aliases")
    ap.add_argument("--directory", type=Path, default=ROOT / "public")
    ap.add_argument("--restore", type=Path, help="restore a printed merge history directory")
    args = ap.parse_args()
    src = args.restore or args.directory
    data = json.loads((src / "data.json").read_text())
    logs = json.loads((src / "games.json").read_text())
    journal = []
    if not args.restore:
        importer = runpy.run_path(str(ROOT / "scripts/fetch-real-data.py"))
        players = data["players"]
        unique_ids(players, logs)
        data["players"] = importer["merge_players"](players, data["teams"], logs, journal)
        known = {p["id"] for p in data["players"]}
        for key in sorted(logs.keys() - known):
            journal.append({"unassigned_game_log": key, "games": logs.pop(key)})
            print(f"Unassigned log archived for review: {key}")
        aliases = data["meta"].setdefault("playerAliases", {})
        for event in journal:
            for slug in event.get("members", []):
                if slug != event["kept"]:
                    aliases[slug] = event["kept"]
        if args.baseline:
            preserve_routes(data, json.loads(args.baseline.read_text()), logs)
        for slug in aliases:
            seen = {slug}
            while aliases[slug] in aliases:
                if aliases[slug] in seen:
                    raise ValueError("Circular player alias")
                seen.add(aliases[slug])
                aliases[slug] = aliases[aliases[slug]]
    if not args.dry_run:
        save(args.directory, data, logs, journal)


if __name__ == "__main__":
    main()
