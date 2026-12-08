#!/bin/sh
# One hourly pass of the after-hours auto-responder, for local crontab use.
#
# cron runs with a bare PATH and from an arbitrary directory, so this wrapper
# cd's into the project and calls node by absolute path. Credentials come from
# .env, which index.js loads itself -- cron does not read your shell profile.
#
# Install (hourly, on the hour):
#   crontab -e
# then add:
#   0 * * * * /Users/sr/twilio_automated_message/run-cron.sh
#
# On macOS, cron needs Full Disk Access for /usr/sbin/cron under
# System Settings > Privacy & Security, or the job dies silently.

set -eu

DIR="$(cd "$(dirname "$0")" && pwd)"
NODE="${NODE_BIN:-/opt/homebrew/bin/node}"
LOG="$DIR/cron.log"

cd "$DIR"

# POLL_INTERVAL_SECONDS=0 => single pass, then exit. Never loop under cron.
# Two attempts: the Twilio SDK times out after 30s, and a dropped run would
# leave an hour of messages unanswered (the next run only looks back 60 min).
attempt=1
while :; do
  if POLL_INTERVAL_SECONDS=0 "$NODE" index.js poll >>"$LOG" 2>&1; then
    exit 0
  fi
  if [ "$attempt" -ge 2 ]; then
    echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] run failed after $attempt attempt(s)" >>"$LOG"
    exit 1
  fi
  echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] attempt $attempt failed, retrying in 30s" >>"$LOG"
  attempt=$((attempt + 1))
  sleep 30
done
