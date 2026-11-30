#!/usr/bin/env bash
# Encrypts a backup and copies it to storage at another provider. Run by .github/workflows/backup.yml
# only after the backup has passed its restore test.
#
#   bash backup-offsite.sh <folder with nova-*.dump and nova-*.census.json>
#
# Needs `age` and the `aws` CLI (any S3-compatible storage), and:
#   BACKUP_AGE_RECIPIENT   an age public key (age1…). Only its private key, kept offline, can decrypt.
#   BACKUP_S3_URI          where to put the files, e.g. s3://nova-backups/production/
#   BACKUP_S3_ENDPOINT     optional, for non-AWS storage (Cloudflare R2, Backblaze B2…)
#   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_DEFAULT_REGION
set -euo pipefail

dir=${1:?usage: backup-offsite.sh <backup folder>}
: "${BACKUP_AGE_RECIPIENT:?set BACKUP_AGE_RECIPIENT (an age public key)}"
: "${BACKUP_S3_URI:?set BACKUP_S3_URI (s3://bucket/path/)}"

shopt -s nullglob
files=("$dir"/nova-*.dump "$dir"/nova-*.census.json)
if [ ${#files[@]} -lt 2 ]; then
  echo "No backup found in $dir" >&2
  exit 1
fi

endpoint=()
if [ -n "${BACKUP_S3_ENDPOINT:-}" ]; then endpoint=(--endpoint-url "$BACKUP_S3_ENDPOINT"); fi

for file in "${files[@]}"; do
  # The dump holds customers' personal data: it leaves this machine only encrypted.
  age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$file.age" "$file"
  sha256sum "$file" | awk '{print $1}' > "$file.sha256"
  aws "${endpoint[@]}" s3 cp --only-show-errors "$file.age" "${BACKUP_S3_URI%/}/$(basename "$file").age"
  aws "${endpoint[@]}" s3 cp --only-show-errors "$file.sha256" "${BACKUP_S3_URI%/}/$(basename "$file").sha256"
  echo "Uploaded $(basename "$file").age"
done
