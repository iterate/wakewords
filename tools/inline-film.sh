#!/bin/sh
# Produce the small inline stream from the exact annotated cut, in one thread.
set -eu
cd "$(dirname "$0")/.."
out=web/public/inline.mp4
tmp=$(mktemp -d)
trap 'rm -f "$tmp/inline.mp4"; rmdir "$tmp"' EXIT
nice -n 19 ffmpeg -nostdin -v error -threads 1 -filter_threads 1 \
  -i web/public/wakewords.mp4 -vf 'fps=30,scale=720:900:flags=lanczos' \
  -c:v libx264 -profile:v main -level:v 3.1 -threads:v 1 -preset medium \
  -tune animation -crf 23 -maxrate 1700k -bufsize 3200k -g 45 -pix_fmt yuv420p \
  -c:a aac -ar 44100 -b:a 128k -threads:a 1 -movflags +faststart -map_metadata -1 \
  "$tmp/inline.mp4"
mv "$tmp/inline.mp4" "$out"
