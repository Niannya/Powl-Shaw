# Chengdu cold backup node (04:00 Asia/Shanghai)

Read-only disaster copy of the daily `disaster-YYYYMMDD.tar.zst.age` artifact,
its `manifest-YYYYMMDD.json`, and the shared encrypted CAS media pool
(`cas/<hmac_sha256>.age`). The primary region is never written from here.

## Layout

```
/srv/powlshaw-cold/
  cas/<hmac_sha256>.age   # shared across dates, incremental, age-encrypted
  YYYYMMDD/
    disaster-YYYYMMDD.tar.zst.age
    manifest-YYYYMMDD.json
    manifest-YYYYMMDD.json.sig
    verified.json
```

## Install

Install `rclone`, `jq`, OpenSSL 3.x and GNU coreutils, then configure the
read-only bucket credential and `BACKUP_MANIFEST_PUBLIC_KEY` (base64 DER SPKI)
in the installed config and environment files before enabling the timer.
For failure notifications, set `OPS_ALERT_WEBHOOK_URL` and install curl 7.82+.

```bash
sudo useradd --system --home /srv/powlshaw-cold --shell /usr/sbin/nologin powlshaw
sudo install -d -o powlshaw -g powlshaw /srv/powlshaw-cold
sudo install -d -o root -g powlshaw -m 750 /etc/powlshaw
sudo install -m 600 -o powlshaw -g powlshaw rclone.conf.example /etc/powlshaw/rclone.conf
sudo install -m 600 -o powlshaw -g powlshaw cold-backup.env.example /etc/powlshaw/cold-backup.env
sudo install -D -m 755 pull.sh /opt/powlshaw/deploy/chengdu-cold-backup/pull.sh
sudo install -m 644 powlshaw-cold-backup.service powlshaw-cold-backup.timer /etc/systemd/system/
```

After filling in the credentials and public key:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now powlshaw-cold-backup.timer
```

## Verify

```bash
sudo systemctl start powlshaw-cold-backup.service
systemctl list-timers powlshaw-cold-backup.timer
```

The mirror requires a valid Ed25519 signature over the published manifest,
then checks the artifact and all referenced CAS objects against signed sizes
and SHA-256 digests. It downloads only referenced CAS that is missing or
needs repair. `verified.json` records the last complete successful pull,
including `manifestSha256`, `signatureChecked`, and `casObjects`. The remote
`immutable-v1` layout uses digest-qualified artifact/signature paths; signed
legacy backups still use their original flat paths. Both yield the same local layout.

## Restore

The cold node never holds the age identity. On an isolated restore host with
the offline identity loaded as `AGE_SECRET_KEY`, point restore at both the
artifact and the cold CAS directory:

```bash
node --import ./scripts/ts-run.mjs apps/web/scripts/restore-verify.ts \
  --artifact /srv/powlshaw-cold/20260101/disaster-20260101.tar.zst.age \
  --cas-dir /srv/powlshaw-cold/cas \
  --work-dir /tmp/powlshaw-restore \
  --media-dir /tmp/powlshaw-restore-media
```
