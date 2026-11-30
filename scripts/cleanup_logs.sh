#!/bin/bash
# Deletes application log files older than N days (default 7).
set -euo pipefail

LOG_DIR="${LOG_DIR:-/home/ubuntu/app-logs}"
DAYS="${DAYS:-7}"

if [ ! -d "$LOG_DIR" ]; then
  echo "$(date '+%F %T') $LOG_DIR does not exist - nothing to clean"
  exit 0
fi

COUNT=$(find "$LOG_DIR" -type f -name '*.log' -mtime +"$DAYS" | wc -l)
find "$LOG_DIR" -type f -name '*.log' -mtime +"$DAYS" -delete
echo "$(date '+%F %T') Removed $COUNT log file(s) older than $DAYS days from $LOG_DIR"
