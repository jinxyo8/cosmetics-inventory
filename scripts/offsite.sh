#!/bin/sh
# Uploads finished nightly backups every hour and records the last success,
# which the app reads to warn when uploads stop.
DIR="${BACKUP_DIR:-/backups}"
while true; do
  if rclone copy "$DIR" "$OFFSITE_REMOTE" --include 'goods-*.db'; then
    touch "$DIR/.last-upload"
  else
    echo "offsite upload failed; retrying in an hour"
  fi
  [ -n "$ONCE" ] && exit 0
  sleep 3600
done
