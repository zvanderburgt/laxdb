#!/usr/bin/env bash
# Stage from the current production branch. Never touch the user's index or working files.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
publish=false
case "${1:-}" in
  --publish) publish=true ;;
  "") ;;
  *) echo "Usage: bash scripts/finish-mcla.sh [--publish]" >&2; exit 2 ;;
esac
mkdir -p .scratch/mcla-2026
stage=$(mktemp -d "$PWD/.scratch/mcla-2026/run.XXXXXXXX")
echo "MCLA stage: $stage"
mkdir "$stage/base" "$stage/data"
snapshot() {
  if "$publish"; then
    git fetch origin main
    base=$(git rev-parse FETCH_HEAD)
    for name in data games scores history-results rankings rankings-history franchises; do
      git show "$base:public/$name.json" > "$stage/data/$name.json"
    done
  else
    cp public/{data,games,scores,history-results,rankings,rankings-history,franchises}.json "$stage/data/"
  fi
  cp "$stage/data/"{data,games}.json "$stage/base/"
}

# An isolated Git index guarantees that the only path published is the validated games file.
publish_games() {
  local index="$stage/index" blob tree commit run
  if cmp -s "$stage/data/games.json" "$stage/base/games.json"; then
    echo "MCLA logs unchanged"
    return
  fi
  GIT_INDEX_FILE="$index" git read-tree "$base"
  blob=$(git hash-object -w "$stage/data/games.json")
  GIT_INDEX_FILE="$index" git update-index --add --cacheinfo "100644,$blob,public/games.json"
  tree=$(GIT_INDEX_FILE="$index" git write-tree)
  test "$(git diff --name-only "$base" "$tree")" = public/games.json
  commit=$(git commit-tree "$tree" -p "$base" -m "Refresh verified MCLA $1")
  git push origin "$commit:refs/heads/main"
  echo "Published $commit"
  for delay in 5 10 15 30; do
    sleep "$delay"
    run=$(gh run list --workflow refresh-supabase.yml --commit "$commit" --json databaseId --jq '.[0].databaseId // empty')
    if [[ -n "$run" ]]; then
      gh run watch "$run" --interval 30 --exit-status
      node scripts/warm-cache.mjs --refresh
      return
    fi
  done
  echo "Unable to confirm the Supabase refresh for $commit" >&2
  return 1
}

stage_games() {
  snapshot
  local options=()
  if "$publish"; then options+=(--require-games); fi
  python3 scripts/mcla_backfill.py --directory "$stage/data" "${options[@]}"
  cp "$stage/data/summary.json" "$stage/$1-summary.json"
  cp "$stage/data/review.json" "$stage/$1-review.json"
  python3 scripts/check-data.py --directory "$stage/data" --baseline "$stage/base/data.json"
  LAXDB_DATA="$stage/data/data.json" LAXDB_GAMES="$stage/data/games.json" \
    LAXDB_AUX_DIR="$stage/data" node scripts/load-supabase.mjs --dry-run
  if "$publish"; then publish_games "$1"; fi
}

stage_games boxes
if "$publish"; then
  python3 scripts/mcla_backfill.py --profiles --directory "$stage/data"
  cp "$stage/data/review.json" "$stage/participation-review.json"
  # Profile collection can take hours. Rebase the import on the latest published data.
  stage_games appearances
fi
echo "MCLA validation finished in $stage"
