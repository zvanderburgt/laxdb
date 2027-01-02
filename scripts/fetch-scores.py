"""Publish D1 and PLL finals. Rebuilds use the ESPN pass already staged."""
import argparse
import json

from ingest import PUBLIC, SEASON
import results

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--from-history", action="store_true")
    parser.add_argument("years", nargs="*", type=int, default=[SEASON])
    args = parser.parse_args()
    history = (json.loads((PUBLIC / "history-results.json").read_text())
               if args.from_history else results.refresh(args.years))
    results.scores(args.years, history)
