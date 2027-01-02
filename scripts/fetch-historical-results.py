"""Refresh ESPN finals once, before building standings or publishing scores."""
import argparse
import results
from ingest import SEASON

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("years", nargs="*", type=int, default=list(range(SEASON, SEASON-4, -1)))
    results.refresh(parser.parse_args().years)
