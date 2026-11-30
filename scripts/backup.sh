#!/bin/bash
# Backs up TaskFlow logs into a timestamped tar.gz and keeps the newest 7 backups.
set -euo pipefail

LOG_DIR="${LOG_DIR:-/home/ubuntu/app-logs}"
BACKUP_DIR="${BACKUP_DIR:-/home/ubuntu/backups}"
KEEP="${KEEP:-7}"
STAMP="$(date +%F_%H-%M-%S)"
ARCHIVE="$BACKUP_DIR/taskflow-logs-$STAMP.tar.gz"

mkdir -p "$BACKUP_DIR"
if [ ! -d "$LOG_DIR" ] || [ -z "$(ls -A "$LOG_DIR" 2>/dev/null)" ]; then
  echo "$(date '+%F %T') No logs found in $LOG_DIR - nothing to back up"
  exit 0
fi

tar -czf "$ARCHIVE" -C "$LOG_DIR" .
echo "$(date '+%F %T') Backup created: $ARCHIVE ($(du -h "$ARCHIVE" | cut -f1))"

# Retention: delete all but the newest $KEEP archives
ls -1t "$BACKUP_DIR"/taskflow-logs-*.tar.gz | tail -n +$((KEEP + 1)) | xargs -r rm -f
echo "$(date '+%F %T') Retention applied (keeping $KEEP backups)"
