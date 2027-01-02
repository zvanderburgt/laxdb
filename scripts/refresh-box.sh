#!/usr/bin/env bash
# Validate the targeted refresh in isolation. Only --apply replaces the local snapshot.
set -euo pipefail
cd "$(dirname "$0")/.."
apply=false
options=()
for arg in "$@"; do
  case "$arg" in
    --apply) apply=true ;;
    --rosters) options+=(--rosters) ;;
    *) echo "Unknown option $arg" >&2; exit 2 ;;
  esac
done

mkdir -p .scratch
stage=$(mktemp -d "$PWD/.scratch/refresh-box.XXXXXXXX")
echo "Staging box stats in $stage"
cp public/{data,games,scores,history-results,rankings,rankings-history,franchises}.json "$stage/"
baseline=$(sha256sum "$stage/data.json" | cut -d' ' -f1)
export LAXDB_IMPORT_REPORT="$stage/providers.jsonl"
python3 scripts/collect-box-stats.py --out "$stage/raw" "${options[@]}"
python3 scripts/import-box-stats.py --source "$stage/raw" --data "$stage/data.json"
python3 scripts/check-data.py --directory "$stage" --baseline public/data.json
LAXDB_DATA="$stage/data.json" LAXDB_GAMES="$stage/games.json" LAXDB_AUX_DIR="$stage" \
  node scripts/load-supabase.mjs --dry-run
if "$apply"; then
  echo "$baseline  public/data.json" | sha256sum --check --status || {
    echo "The public snapshot changed during collection. Retry from the new snapshot." >&2
    exit 1
  }
  mv "$stage/data.json" public/data.json
fi
