#!/bin/sh
# usage: tools/shots.sh <base_url> <game_id> <out_dir>
# The server must be reachable from the host network and have dev login on.
set -e
BASE=${1:-http://localhost:8787}; GAME=${2:-example}; OUT=${3:-./shots}
mkdir -p "$OUT"
HERE=$(cd "$(dirname "$0")" && pwd)
docker run --rm --network host -e BASE="$BASE" -e GAME="$GAME" -e OUT=/out \
  -v "$HERE":/tools:ro -v "$(cd "$OUT" && pwd)":/out -w /work \
  mcr.microsoft.com/playwright:v1.49.0-noble \
  sh -c 'mkdir -p /work && cp /tools/shots.mjs /work/ && cd /work && npm i -s playwright@1.49.0 >/dev/null 2>&1 && node shots.mjs'
