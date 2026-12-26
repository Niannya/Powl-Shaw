#!/usr/bin/env bash
# Read-only mirror of the daily commit and its authenticated dependencies.
set -euo pipefail

WORK_DIR=""
finish() {
  local status=$?
  if [[ -n "${WORK_DIR}" ]]; then rm -rf -- "${WORK_DIR}" || true; fi
  if [[ "${status}" != 0 && -n "${OPS_ALERT_WEBHOOK_URL:-}" ]]; then
    curl --fail --silent --max-time 15 -o /dev/null \
      --json '{"text":"PowlShaw Chengdu cold backup failed; check the systemd journal."}' \
      -- "${OPS_ALERT_WEBHOOK_URL}" || echo 'Failed to deliver cold backup alert' >&2
  fi
  exit "${status}"
}
trap finish EXIT

: "${COLD_BACKUP_DIR:=/srv/powlshaw-cold}"
: "${RCLONE_REMOTE:=r2backups}"
: "${R2_BUCKET_BACKUPS:?R2_BUCKET_BACKUPS is required}"
: "${BACKUP_MANIFEST_PUBLIC_KEY:?BACKUP_MANIFEST_PUBLIC_KEY is required}"
DATE_KEY="${1:-$(TZ=Asia/Shanghai date +%Y%m%d)}"
[[ "${DATE_KEY}" =~ ^[0-9]{8}$ ]]

TARGET="${COLD_BACKUP_DIR}/${DATE_KEY}"
CAS_DIR="${COLD_BACKUP_DIR}/cas"
mkdir -p "${TARGET}" "${CAS_DIR}"
WORK_DIR="$(mktemp -d "${TARGET}/.pull.XXXXXXXX")"

copy_object() {
  rclone copyto "${RCLONE_REMOTE}:${R2_BUCKET_BACKUPS}/$1" "$2" \
    --immutable --checksum --retries 5 --low-level-retries 10
}
file_sha() { sha256sum "$1" | awk '{print $1}'; }

matches_object() {
  local file="$1" size="$2" sha="$3"
  [[ -f "${file}" && "$(stat -c %s "${file}")" == "${size}" && "$(file_sha "${file}")" == "${sha}" ]]
}

mirror_object() {
  local key="$1" target="$2" bytes="$3" sha="$4" temp="${WORK_DIR}/object"
  if matches_object "${target}" "${bytes}" "${sha}"; then return; fi
  copy_object "${key}" "${temp}"
  if ! matches_object "${temp}" "${bytes}" "${sha}"; then
    echo "cold backup size or checksum mismatch: ${key}" >&2
    return 1
  fi
  mv -- "${temp}" "${target}"
}

MANIFEST_NAME="manifest-${DATE_KEY}.json"
MANIFEST="${WORK_DIR}/${MANIFEST_NAME}"
SIGNATURE="${WORK_DIR}/${MANIFEST_NAME}.sig"
copy_object "${MANIFEST_NAME}" "${MANIFEST}"
MANIFEST_SHA="$(file_sha "${MANIFEST}")"
PUBLICATION="$(jq -er '.publication // "legacy"' "${MANIFEST}")"
case "${PUBLICATION}" in
  immutable-v1) copy_object "signatures/${MANIFEST_SHA}/${MANIFEST_NAME}.sig" "${SIGNATURE}" ;;
  legacy) copy_object "${MANIFEST_NAME}.sig" "${SIGNATURE}" ;;
  *) echo 'cold backup unknown publication layout' >&2; exit 1 ;;
esac

printf '%s' "${BACKUP_MANIFEST_PUBLIC_KEY}" | base64 -d > "${WORK_DIR}/manifest-public.der"
openssl pkey -pubin -inform DER -in "${WORK_DIR}/manifest-public.der" \
  -out "${WORK_DIR}/manifest-public.pem"
base64 -d "${SIGNATURE}" > "${WORK_DIR}/manifest.sig"
openssl pkeyutl -verify -pubin -inkey "${WORK_DIR}/manifest-public.pem" \
  -rawin -in "${MANIFEST}" -sigfile "${WORK_DIR}/manifest.sig"

jq -e --arg date "${DATE_KEY}" '
  .format == "powlshaw-disaster-manifest" and .formatVersion == 1 and .dateKey == $date
  and .artifact.codec == "zstd" and .artifact.encrypted == true and (.media | type == "array")
' "${MANIFEST}" > /dev/null
ARTIFACT="$(jq -er '.artifact.name' "${MANIFEST}")"
EXPECTED="$(jq -er '.artifact.sha256' "${MANIFEST}")"
ARTIFACT_BYTES="$(jq -er '.artifact.bytes' "${MANIFEST}")"
[[ "${ARTIFACT}" == "disaster-${DATE_KEY}.tar.zst.age" && "${EXPECTED}" =~ ^[0-9a-f]{64}$ && "${ARTIFACT_BYTES}" =~ ^[1-9][0-9]*$ ]]
ARTIFACT_KEY="${ARTIFACT}"
if [[ "${PUBLICATION}" == immutable-v1 ]]; then
  ARTIFACT_KEY="artifacts/${EXPECTED}/${ARTIFACT}"
fi
mirror_object "${ARTIFACT_KEY}" "${TARGET}/${ARTIFACT}" "${ARTIFACT_BYTES}" "${EXPECTED}"

# Materialize jq output first: a process substitution would discard its exit status.
jq -r '.media[] | [.casKey, .bytes, .cipherBytes, .cipherSha256] | map(tostring) | @tsv' \
  "${MANIFEST}" > "${WORK_DIR}/media.tsv"
CAS_TOTAL=0
while IFS=$'\t' read -r CAS_KEY PLAINTEXT_BYTES CIPHER_BYTES CIPHER_SHA; do
  [[ "${CAS_KEY}" =~ ^cas/[0-9a-f]{64}\.age$ && "${CIPHER_SHA}" =~ ^[0-9a-f]{64}$ ]]
  [[ "${PLAINTEXT_BYTES}" =~ ^[1-9][0-9]*$ && "${CIPHER_BYTES}" =~ ^[1-9][0-9]*$ ]]
  test "${CIPHER_BYTES}" -gt "${PLAINTEXT_BYTES}"
  CAS_FILE="${CAS_DIR}/${CAS_KEY#cas/}"
  mirror_object "${CAS_KEY}" "${CAS_FILE}" "${CIPHER_BYTES}" "${CIPHER_SHA}"
  CAS_TOTAL=$((CAS_TOTAL + 1))
done < "${WORK_DIR}/media.tsv"

mv -- "${MANIFEST}" "${SIGNATURE}" "${TARGET}/"
printf '{"dateKey":"%s","artifact":"%s","sha256":"%s","casObjects":%s,"manifestSha256":"%s","signatureChecked":true,"verifiedAt":"%s"}\n' \
  "${DATE_KEY}" "${ARTIFACT}" "${EXPECTED}" "${CAS_TOTAL}" "${MANIFEST_SHA}" \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "${WORK_DIR}/verified.json"
mv -- "${WORK_DIR}/verified.json" "${TARGET}/verified.json"
echo "cold backup verified: ${TARGET}/${ARTIFACT}"
