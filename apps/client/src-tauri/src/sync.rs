use crate::{commands::*, native, reader};
use anyhow::{Context, Result, ensure};
use ps_keystore::KeyStore;
use ps_sync_byos::{
    Cloud, Credentials, Journal, MAX_BACKUP_EXPANDED, MAX_BACKUP_INPUT, MAX_BACKUP_RATIO,
    MAX_SEGMENT, Remote, Segment,
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value as V, json};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use tauri::AppHandle;
fn empty() -> V {
    json!({"connected":false,"provider":null,"endpointLabel":"","syncBookFiles":false,"autoSyncOnLaunch":true,"lastSyncAt":null,"pendingOps":0,"conflicts":[]})
}
fn cloud(config: &V) -> Result<Remote> {
    let mut endpoint = text(config, "endpointUrl")?.to_owned();
    let user = config["username"].as_str().unwrap_or("").to_owned();
    let secret = text(config, "secret")?.to_owned();
    let creds = match text(config, "provider")? {
        "webdav" => Credentials::Basic(user, secret),
        "s3" => {
            if let Some(bucket) = config["bucket"].as_str().filter(|b| !b.is_empty()) {
                ensure!(
                    bucket
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
                        && !bucket.contains("..")
                );
                endpoint = format!("{}/{bucket}/", endpoint.trim_end_matches('/'));
            }
            Credentials::S3 {
                access: user,
                secret,
                region: config["region"].as_str().unwrap_or("us-east-1").into(),
            }
        }
        _ => anyhow::bail!("OAuth authorization required"),
    };
    Remote::new(&endpoint, creds)
}
fn destination_id(config: &V) -> Result<String> {
    let mut endpoint = reqwest::Url::parse(text(config, "endpointUrl")?)?;
    let _ = endpoint.set_username("");
    let _ = endpoint.set_password(None);
    let material = format!(
        "{}|{}|{}|{}|{}",
        text(config, "provider")?,
        endpoint,
        config["bucket"].as_str().unwrap_or(""),
        config["region"].as_str().unwrap_or(""),
        config["username"].as_str().unwrap_or("")
    );
    Ok(format!("{:x}", Sha256::digest(material.as_bytes())))
}
fn state_key(destination: &str, name: &str) -> String {
    format!("byos_{name}_{destination}")
}
fn stream_id(device: &str, destination: &str) -> String {
    format!(
        "s{:x}",
        Sha256::digest(format!("{device}:{destination}").as_bytes())
    )
}
fn sync_originals(
    p: &mut ps_db::Partition,
    remote: &Remote,
    device: &str,
    destination: &str,
) -> Result<()> {
    remote.collection("vault/books/")?;
    let bindings=p.db.prepare("SELECT stable_identity,relative_path,format FROM local_books b LEFT JOIN assets a ON a.book_id=b.id AND a.kind='source_book' WHERE b.source_kind='local' AND NOT EXISTS(SELECT 1 FROM removed_from_shelf WHERE book_id=b.id) AND (b.availability='missing' OR a.state='ready')")?
        .query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,String>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    for (identity, path, format) in bindings {
        let Some((hash, len)) = identity
            .strip_prefix("sha256:")
            .and_then(|s| s.split_once(':'))
        else {
            continue;
        };
        ensure!(hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()));
        let size = len.parse::<usize>()?;
        ensure!(size > 0 && size <= ps_importer::MAX as usize);
        let prefix = format!("vault/books/{hash}/");
        let completed = format!("uploaded:{destination}:{device}:{hash}");
        if let Some(rel) = path {
            if get(p, &completed, V::Null)? == true {
                continue;
            }
            let path = reader::confined(&p.dir, &rel)?;
            ensure!(path.starts_with(p.dir.join("originals")));
            let mut file = std::fs::File::open(path)?;
            let mut digest = Sha256::new();
            ensure!(
                std::io::copy(&mut file, &mut digest)? == size as u64
                    && format!("{:x}", digest.finalize()) == hash
            );
            std::io::Seek::rewind(&mut file)?;
            remote.collection(&prefix)?;
            let mut buf = vec![0; MAX_SEGMENT];
            for (index, start) in (0..size).step_by(MAX_SEGMENT).enumerate() {
                let bytes = &mut buf[..(size - start).min(MAX_SEGMENT)];
                file.read_exact(bytes)?;
                remote.put_new(&format!("{prefix}{index}"), bytes)?;
            }
            remote.put_new(&format!("{prefix}complete"), identity.as_bytes())?;
            set(p, &completed, &json!(true))?;
        } else {
            if !matches!(
                format.as_str(),
                "EPUB" | "FIXED_EPUB" | "TXT" | "CBZ" | "ZIP" | "AZW3" | "MOBI" | "MD"
            ) {
                continue;
            }
            let ext = if format == "FIXED_EPUB" {
                "EPUB"
            } else {
                &format
            };
            let mut tmp = tempfile::Builder::new()
                .suffix(&format!(".{ext}"))
                .tempfile_in(&p.dir)?;
            let mut digest = Sha256::new();
            if remote.get(&format!("{prefix}complete")).ok().as_deref() != Some(identity.as_bytes())
            {
                continue;
            }
            for (index, start) in (0..size).step_by(MAX_SEGMENT).enumerate() {
                let bytes = remote.get(&format!("{prefix}{index}"))?;
                ensure!(bytes.len() == (size - start).min(MAX_SEGMENT));
                digest.update(&bytes);
                tmp.write_all(&bytes)?;
            }
            ensure!(format!("{:x}", digest.finalize()) == hash);
            ps_importer::import_background(p, tmp.path(), ps_importer::Mode::Copy)?;
            set(p, &completed, &json!(true))?;
        }
    }
    Ok(())
}
// One durable reservation per destination. Never derive bytes for a
// reserved sequence from the (possibly edited) library a second time.
fn pending_schema(p: &ps_db::Partition) -> Result<()> {
    p.db.execute_batch(
        "CREATE TABLE IF NOT EXISTS byos_pending(
      destination TEXT PRIMARY KEY,stream TEXT NOT NULL,seq INTEGER NOT NULL,
      path TEXT NOT NULL,bytes BLOB NOT NULL) STRICT",
    )?;
    Ok(())
}

fn stage_next(
    p: &ps_db::Partition,
    stream: &str,
    destination: &str,
    cursor: &mut i64,
) -> Result<bool> {
    let tx = p.db.unchecked_transaction()?;
    let journal = Journal::open(&tx)?;
    // A legacy client could commit a head before its settings checkpoint.
    // Reconcile that gap before reserving a sequence on the upgraded client.
    if let Some((head,digest))=tx.query_row(
        "SELECT seq,digest FROM journal_heads WHERE device=? AND epoch=1 ORDER BY seq DESC LIMIT 1",
        [stream],|r|Ok((r.get::<_,u64>(0)?,r.get::<_,String>(1)?))).optional()? {
        let checkpoint=get(p,&state_key(destination,"seq"),json!(0))?.as_u64().context("seq")?;
        ensure!(checkpoint<=head,"checkpoint ahead of journal");
        if head!=checkpoint {
            set(p,&state_key(destination,"seq"),&json!(head))?;
            set(p,&state_key(destination,"lastDigest"),&json!(digest))?;
        }
    }
    let pending = journal.outgoing_after(destination, *cursor)?;
    if pending.is_empty() {
        tx.commit()?;
        return Ok(false);
    }
    let seq = get(p, &state_key(destination, "seq"), json!(0))?
        .as_u64()
        .context("seq")?
        .checked_add(1)
        .context("sequence overflow")?;
    let last = get(p, &state_key(destination, "lastDigest"), V::Null)?;
    ensure!(
        (seq == 1 && last.is_null()) || (seq > 1 && last.is_string()),
        "missing previous digest"
    );
    let mut n = pending.len();
    while n > 1 && serde_json::to_vec(&pending[..n])?.len() + 100 > MAX_SEGMENT {
        n /= 2;
    }
    let segment = Segment::new(stream, 1, seq, last.as_str(), &pending[..n])?;
    tx.execute(
        "INSERT INTO byos_pending VALUES(?,?,?,?,?)",
        params![destination, stream, seq, segment.path, segment.bytes],
    )?;
    let next = tx.query_row(
        "SELECT rowid FROM journal_ops WHERE id=?",
        [&pending[n - 1].operation_id],
        |r| r.get::<_, i64>(0),
    )?;
    tx.commit()?;
    *cursor = next;
    Ok(true)
}

fn flush_pending(
    p: &ps_db::Partition,
    remote: &impl Cloud,
    stream: &str,
    destination: &str,
    retry: bool,
) -> Result<()> {
    let journal = Journal::open(&p.db)?;
    let Some((reserved, seq, segment)) =
        p.db.query_row(
            "SELECT stream,seq,path,bytes FROM byos_pending WHERE destination=?",
            [destination],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, u64>(1)?,
                    Segment {
                        path: r.get(2)?,
                        bytes: r.get(3)?,
                    },
                ))
            },
        )
        .optional()?
    else {
        return Ok(());
    };
    ensure!(
        stream == reserved
            && segment.path
                == format!(
                    "vault/journals/{stream}/1-{seq}-{}.ndjson",
                    segment.digest()
                )
    );
    // A successful PUT may have lost its response. put_new also verifies
    // existing bytes on precondition failure if GET is unavailable.
    if retry && let Ok(bytes) = remote.get(&segment.path) {
        ensure!(bytes == segment.bytes, "immutable segment mismatch");
    } else {
        segment.upload(remote)?;
    }
    let tx = p.db.unchecked_transaction()?;
    let previous = get(p, &state_key(destination, "seq"), json!(0))?;
    ensure!(
        previous.as_u64().and_then(|v| v.checked_add(1)) == Some(seq),
        "checkpoint changed"
    );
    journal.replay_in(&tx, &segment.path, &segment.bytes, Some(destination))?;
    set(p, &state_key(destination, "seq"), &json!(seq))?;
    set(
        p,
        &state_key(destination, "lastDigest"),
        &json!(segment.digest()),
    )?;
    ensure!(
        tx.execute(
            "DELETE FROM byos_pending WHERE destination=? AND seq=? AND path=?",
            params![destination, seq, segment.path]
        )? == 1
    );
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod replication;

fn transfer_metadata(
    p: &ps_db::Partition,
    remote: &impl Cloud,
    stream_device: &str,
    destination: &str,
) -> Result<()> {
    let journal = Journal::open(&p.db)?;
    pending_schema(p)?;
    flush_pending(p, remote, stream_device, destination, true)?;
    journal.capture_local()?;
    let mut cursor = 0;
    while stage_next(p, stream_device, destination, &mut cursor)? {
        flush_pending(p, remote, stream_device, destination, false)?;
    }
    let mut keys = remote.list("vault/journals/")?;
    for dir in keys.clone().iter().filter(|k| k.ends_with('/')) {
        keys.extend(remote.list(dir)?)
    }
    keys.retain(|s| s.ends_with(".ndjson"));
    keys.sort_by_key(|k| {
        k.rsplit('/')
            .next()
            .and_then(|f| f.split('-').nth(1))
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0)
    });
    keys.dedup();
    for key in keys {
        if key.starts_with(&format!("vault/journals/{stream_device}/")) {
            continue;
        }
        if let Some((device, name)) = key
            .strip_prefix("vault/journals/")
            .and_then(|s| s.split_once('/'))
        {
            let mut fields = name.split('-');
            if let (Some(epoch),Some(seq),Some(hash))=(fields.next(),fields.next(),fields.next().and_then(|v|v.strip_suffix(".ndjson"))) &&
                p.db.query_row("SELECT EXISTS(SELECT 1 FROM journal_heads WHERE device=? AND epoch=? AND seq=? AND digest=?)",rusqlite::params![device,epoch,seq,hash],|r|r.get::<_,bool>(0))?{continue}
        }
        let bytes = remote.get(&key)?;
        let tx = p.db.unchecked_transaction()?;
        journal.replay_in(&tx, &key, &bytes, Some(destination))?;
        tx.commit()?;
    }
    journal.apply_cloud()?;
    Ok(())
}

fn upload(
    p: &mut ps_db::Partition,
    remote: &Remote,
    status: &mut V,
    destination: &str,
) -> Result<()> {
    let journal = Journal::open(&p.db)?;
    let device = get(p, "device", json!(id()))?;
    set(p, "device", &device)?;
    let device = device.as_str().context("device")?;
    let stream_device_key = state_key(destination, "streamDevice");
    let stream_device = get(p, &stream_device_key, json!(stream_id(device, destination)))?;
    set(p, &stream_device_key, &stream_device)?;
    let stream_device = stream_device.as_str().context("stream device")?;
    for dir in [
        "vault/",
        "vault/journals/",
        &format!("vault/journals/{stream_device}/"),
    ] {
        remote.collection(dir)?;
    }
    transfer_metadata(p, remote, stream_device, destination)?;
    status["conflicts"] = serde_json::to_value(journal.pending_conflicts()?)?;
    status["pendingOps"] = json!(journal.queued()?);
    if status["syncBookFiles"] == true {
        sync_originals(p, remote, device, destination)?;
    }
    status["lastSyncAt"] = json!(now());
    Ok(())
}
// Count rows by identity, including a missing book repaired by this archive.
// Net table sizes undercount when the same backup also carries tombstones.
fn library_state(p: &ps_db::Partition) -> Result<std::collections::HashSet<(usize, String, bool)>> {
    let mut stmt=p.db.prepare("SELECT 0,id,availability='ready' FROM local_books
      WHERE source_kind IN ('local','personal_cloud') AND availability!='quarantine' AND status!='taken_down'
      UNION ALL SELECT 1,id,1 FROM marks WHERE state='active'
      UNION ALL SELECT 2,id,1 FROM shelves WHERE deleted_at IS NULL")?;
    Ok(stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

// A forged size must fail inside the restore transaction, including at
// the final EOF probe. A plain Read::take would silently truncate.
struct ZipMember<R> {
    inner: R,
    remaining: u64,
}
impl<R: Read> Read for ZipMember<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let max = self.remaining.min(buf.len() as u64) as usize;
        let n = self.inner.read(&mut buf[..max.max(1)])?;
        if n > max || (n == 0 && self.remaining != 0) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "backup expansion mismatch",
            ));
        }
        self.remaining -= n as u64;
        Ok(n)
    }
}

#[derive(Default)]
pub(crate) struct BackupSession {
    pending: Option<(String, Prepared)>,
    undo: Option<(String, ps_sync_byos::NoteUndo)>,
}
struct Prepared {
    file: std::fs::File,
    review: ps_sync_byos::BackupReview,
}

impl Prepared {
    fn read(p: &ps_db::Partition, file: impl Read) -> Result<Self> {
        use std::io::{BufReader, Seek};
        ensure!(p.scope == "device");
        // Freeze the selected bytes once. A changed file or a second system
        // picker can never substitute content after the user's review.
        let mut frozen = tempfile::tempfile_in(&p.dir)?;
        let mut input = BufReader::new(file);
        // The native export is a streaming PSV3 archive. A ZIP may wrap exactly one
        // such archive. No entry names are ever extracted onto the filesystem.
        let mut magic = [0; 4];
        input.read_exact(&mut magic)?;
        let stream = magic.as_slice().chain(input);
        if &magic == b"PSV3" {
            let n = std::io::copy(&mut stream.take(MAX_BACKUP_EXPANDED + 1), &mut frozen)?;
            ensure!(n <= MAX_BACKUP_EXPANDED, "backup too large");
        } else {
            ensure!(&magic == b"PK\x03\x04", "invalid backup");
            // Android content providers are not necessarily seekable.
            let mut tmp = tempfile::tempfile_in(&p.dir)?;
            let size = std::io::copy(&mut stream.take(MAX_BACKUP_INPUT + 1), &mut tmp)?;
            ensure!(size <= MAX_BACKUP_INPUT, "backup ZIP too large");
            tmp.rewind()?;
            let mut zip = zip::ZipArchive::new(tmp)?;
            ensure!(zip.len() == 1, "expected one archive");
            let member = zip.by_index(0)?;
            let expanded = member.size();
            let compressed = member.compressed_size();
            ensure!(
                member.is_file()
                    && member.enclosed_name().is_some()
                    && compressed > 0
                    && compressed <= size
                    && expanded <= MAX_BACKUP_EXPANDED
                    && expanded <= compressed.saturating_mul(MAX_BACKUP_RATIO),
                "invalid archive or expansion budget exceeded"
            );
            let mut reader = ZipMember {
                inner: member,
                remaining: expanded,
            };
            ensure!(std::io::copy(&mut reader, &mut frozen)? == expanded);
        }
        frozen.rewind()?;
        let review = ps_sync_byos::preview_library(p, BufReader::new(&mut frozen))?;
        frozen.rewind()?;
        Ok(Self {
            file: frozen,
            review,
        })
    }
    fn apply(self, p: &mut ps_db::Partition) -> Result<V> {
        let before = library_state(p)?;
        let report =
            ps_sync_byos::restore_reviewed(p, std::io::BufReader::new(self.file), &self.review)?;
        let conflicts = report.conflicts;
        let failed = report
            .failed_book_ids
            .into_iter()
            .collect::<std::collections::BTreeSet<_>>();
        let mut added = [0usize; 3];
        for (kind, id, _) in library_state(p)?.difference(&before) {
            if *kind == 0 && failed.contains(id) {
                continue;
            }
            added[*kind] += 1;
        }
        let mut result = json!({
            "restored": true,
            "booksRestored": added[0],
            "marksRestored": added[1],
            "groupsRestored": added[2]
        });
        if !failed.is_empty() {
            result["booksFailed"] = json!(failed.len());
            result["failedBookIds"] = json!(failed);
            result["partial"] = json!(true);
        }
        if !conflicts.is_empty() {
            result["conflicts"] = serde_json::to_value(conflicts)?;
        }
        Ok(result)
    }
}

#[cfg(test)]
pub(crate) fn restore_backup(p: &mut ps_db::Partition, file: impl Read) -> Result<V> {
    Prepared::read(p, file)?.apply(p)
}

impl BackupSession {
    pub fn handle(
        &mut self,
        p: &mut ps_db::Partition,
        request: &V,
        pick: impl FnOnce() -> Result<Option<std::fs::File>>,
    ) -> Result<V> {
        ensure!(p.scope == "device");
        let action = text(request, "action")?;
        let cancelled = json!({"restored":false,"cancelled":true});
        if action == "preview" {
            self.pending = None;
            let Some(file) = pick()? else {
                return Ok(cancelled);
            };
            let prepared = Prepared::read(p, file)?;
            let ticket = id();
            let result = json!({"restored":false,"ticket":ticket,"preview":prepared.review});
            self.pending = Some((ticket, prepared));
            return Ok(result);
        }
        let ticket = text(request, "ticket")?;
        if action == "undo" {
            let (expected, undo) = self.undo.as_ref().context("no import")?;
            ensure!(ticket == expected);
            let removed = undo.undo(p)?;
            let kept = undo.count() - removed;
            self.undo = None;
            return Ok(json!({"restored":false,"undone":removed,"kept":kept}));
        }
        if action == "cancel" && !self.pending.as_ref().is_some_and(|(t, _)| t == ticket) {
            return Ok(cancelled);
        }
        ensure!(
            self.pending.as_ref().is_some_and(|(t, _)| ticket == t),
            "preview expired"
        );
        let (_, prepared) = self.pending.take().context("no preview")?;
        match action {
            "cancel" => Ok(cancelled),
            "restore" => {
                self.undo = None;
                prepared.apply(p)
            }
            "notes" => {
                ensure!(prepared.review.notes.matched > 0, "no exact matches");
                let undo = ps_sync_byos::import_notes(
                    p,
                    std::io::BufReader::new(prepared.file),
                    &prepared.review,
                )?;
                let result = json!({"restored":true,"booksRestored":0,"groupsRestored":0,"marksRestored":undo.count(),"undoTicket":ticket});
                self.undo = Some((ticket.to_owned(), undo));
                Ok(result)
            }
            _ => anyhow::bail!("invalid restore mode"),
        }
    }
}

pub fn execute(c: &mut Client, name: &str, a: &V, app: &AppHandle) -> Result<V> {
    if name == "backup_import_local" {
        use tauri::Manager;
        return app
            .state::<crate::State>()
            .backups
            .lock()
            .map_err(|_| anyhow::anyhow!("locked"))?
            .handle(&mut c.personal, &a["request"], || native::pick_backup(app));
    }
    let p = &c.personal;
    let mut status = get(p, "byos", empty())?;
    {
        let journal = Journal::open(&p.db)?;
        status["conflicts"] = serde_json::to_value(journal.pending_conflicts()?)?;
        status["pendingOps"] = json!(journal.queued()?);
    }
    match name {
        "backup_export_local" => {
            let filename = format!("powlshaw-{}.psv3", &now()[..10]);
            let mut out = native::backup_file(app, &filename)?;
            let mut original = vec![];
            if a["includeOriginals"] == true {
                for path in p.db.prepare("SELECT relative_path FROM assets WHERE kind='source_book' AND state='ready'")?.query_map([],|r|r.get::<_,String>(0))?{
 let path=reader::confined(&p.dir,&path?)?;ensure!(path.starts_with(p.dir.join("originals")));original.push(path)
 }
            }
            Journal::open(&p.db)?.export(
                &mut out,
                &original.iter().map(|p| p.as_path()).collect::<Vec<_>>(),
            )?;
            out.flush()?;
            return Ok(json!({"filename":filename,"bytes":out.metadata()?.len()}));
        }
        "byos_get_status" => return Ok(status),
        "byos_configure" => {
            let input = &a["input"];
            let _ = cloud(input)?;
            let endpoint = reqwest::Url::parse(text(input, "endpointUrl")?)?;
            c.vault.set("byos_config", &input.to_string())?;
            status = empty();
            status["connected"] = json!(true);
            status["provider"] = input["provider"].clone();
            status["endpointLabel"] = json!(endpoint.host_str().context("host")?);
            status["syncBookFiles"] = json!(input["syncBookFiles"] == true);
            status["autoSyncOnLaunch"] = json!(input["autoSyncOnLaunch"].as_bool().unwrap_or(true));
        }
        "byos_test_connection" => {
            let input = &a["input"];
            let started = std::time::Instant::now();
            let result = cloud(input).and_then(|remote| remote.test_connection());
            let latency = started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64;
            let message = match &result {
                Ok(()) => format!("连接成功（{latency} ms）"),
                Err(error)
                    if error.to_string().contains("401") || error.to_string().contains("403") =>
                {
                    "账号或应用密码不正确".to_owned()
                }
                Err(_) => "无法连接到服务器地址，请检查网络或链接".to_owned(),
            };
            return Ok(json!({"ok":result.is_ok(),"message":message,"latencyMs":latency}));
        }
        "byos_disconnect" => {
            c.vault.remove("byos_config")?;
            status = empty();
        }
        "byos_trigger_sync" => {
            let config = serde_json::from_str(&c.vault.get("byos_config")?.context("cloud")?)?;
            let destination = destination_id(&config)?;
            upload(&mut c.personal, &cloud(&config)?, &mut status, &destination)?;
        }
        "byos_resolve_conflict" => {
            let key = text(a, "conflictId")?;
            let journal = Journal::open(&p.db)?;
            match text(a, "resolution")? {
                "keep_both" => journal.keep_both(key)?,
                "keep_local" => journal.resolve_mark(key, false)?,
                "keep_remote" => journal.resolve_mark(key, true)?,
                _ => anyhow::bail!("resolution"),
            }
            status["conflicts"] = serde_json::to_value(journal.pending_conflicts()?)?;
            status["pendingOps"] = json!(journal.queued()?);
        }
        _ => anyhow::bail!("operation"),
    }
    set(&c.personal, "byos", &status)?;
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checkpoint_namespace_follows_destination_without_persisting_credentials() -> Result<()> {
        let first = json!({
            "provider": "webdav",
            "endpointUrl": "https://user:password@example.test/vault",
            "username": "alice"
        });
        let same = json!({
            "provider": "webdav",
            "endpointUrl": "https://example.test/vault",
            "username": "alice"
        });
        let other = json!({
            "provider": "webdav",
            "endpointUrl": "https://example.test/other-vault",
            "username": "alice"
        });
        assert_eq!(destination_id(&first)?, destination_id(&same)?);
        assert_ne!(destination_id(&same)?, destination_id(&other)?);
        let namespace = destination_id(&same)?;
        assert!(!namespace.contains("password"));
        assert_ne!(
            state_key(&namespace, "seq"),
            state_key(&destination_id(&other)?, "seq")
        );
        assert_ne!(
            stream_id("device", &namespace),
            stream_id("device", &destination_id(&other)?)
        );
        assert_ne!(
            stream_id("device-a", &namespace),
            stream_id("device-b", &namespace)
        );
        Ok(())
    }

    #[test]
    fn switching_destination_starts_with_fresh_checkpoints() -> Result<()> {
        let root = tempfile::tempdir()?;
        let p = ps_db::Partition::open(root.path(), "device")?;
        p.db.execute_batch(
            "CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT",
        )?;
        let old = "old-destination";
        let new = "new-destination";
        set(&p, &state_key(old, "seq"), &json!(9))?;
        set(&p, &state_key(old, "lastDigest"), &json!("old-head"))?;
        set(&p, &state_key(old, "initialized"), &json!(true))?;
        assert_eq!(get(&p, &state_key(new, "seq"), json!(0))?, json!(0));
        assert_eq!(get(&p, &state_key(new, "lastDigest"), V::Null)?, V::Null);
        assert_eq!(
            get(&p, &state_key(new, "initialized"), json!(false))?,
            json!(false)
        );
        Ok(())
    }
    #[derive(Default)]
    struct TestCloud(std::cell::RefCell<std::collections::BTreeMap<String, Vec<u8>>>);
    impl Cloud for TestCloud {
        fn list(&self, _: &str) -> Result<Vec<String>> {
            Ok(self.0.borrow().keys().cloned().collect())
        }
        fn get(&self, key: &str) -> Result<Vec<u8>> {
            self.0.borrow().get(key).cloned().context("missing")
        }
        fn put_new(&self, key: &str, body: &[u8]) -> Result<()> {
            ensure!(
                self.0
                    .borrow_mut()
                    .insert(key.into(), body.to_vec())
                    .is_none()
            );
            Ok(())
        }
    }

    #[test]
    fn retry_finishes_reserved_bytes_before_new_edits() -> Result<()> {
        let root = tempfile::tempdir()?;
        let cloud = TestCloud::default();
        {
            let p = ps_db::Partition::open(root.path(), "device")?;
            p.db.execute_batch(
                "CREATE TABLE client_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
            INSERT INTO marks(id,kind,note,updated_at) VALUES('m','note','first',1)",
            )?;
            pending_schema(&p)?;
            Journal::open(&p.db)?.capture_local()?;
            assert!(stage_next(&p, "stream", "dest", &mut 0)?);
            let segment =
                p.db.query_row("SELECT path,bytes FROM byos_pending", [], |r| {
                    Ok(Segment {
                        path: r.get(0)?,
                        bytes: r.get(1)?,
                    })
                })?;
            segment.upload(&cloud)?;
            // Lose the process after PUT and before replay/checkpoint.
        }
        let p = ps_db::Partition::open(root.path(), "device")?;
        p.db.execute("UPDATE marks SET note='second'", [])?;
        flush_pending(&p, &cloud, "stream", "dest", true)?;
        assert_eq!(get(&p, &state_key("dest", "seq"), V::Null)?, 1);
        Journal::open(&p.db)?.capture_local()?;
        assert!(stage_next(&p, "stream", "dest", &mut 0)?);
        flush_pending(&p, &cloud, "stream", "dest", false)?;
        assert!(!stage_next(&p, "stream", "dest", &mut 0)?);
        let files = cloud.0.borrow();
        assert_eq!(files.len(), 2);
        for (i, (path, body)) in files.iter().enumerate() {
            assert!(path.starts_with(&format!("vault/journals/stream/1-{}-", i + 1)));
            assert_eq!(
                serde_json::from_slice::<V>(body)?["row"]["note"],
                ["first", "second"][i]
            );
        }
        assert_eq!(
            p.db.query_row("SELECT count(*) FROM journal_heads", [], |r| r
                .get::<_, usize>(0))?,
            2
        );
        Ok(())
    }

    #[test]
    fn damaged_book_does_not_prevent_other_imports_or_retry() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut src = ps_db::Partition::open(&root.path().join("src"), "device")?;
        let mut dst = ps_db::Partition::open(&root.path().join("dst"), "device")?;
        let first = root.path().join("first.txt");
        let second = root.path().join("second.txt");
        let third = root.path().join("third.txt");
        for (path, bytes) in [
            (&first, "first book"),
            (&second, "second book"),
            (&third, "third book"),
        ] {
            std::fs::write(path, bytes)?;
            ps_importer::import(&mut src, path, ps_importer::Mode::Copy)?;
        }
        let journal = Journal::open(&src.db)?;
        let mut archive = Vec::new();
        journal.export(&mut archive, &[&first, &second, &third])?;
        let mut damaged = archive.clone();
        let offset = damaged
            .windows(11)
            .rposition(|s| s == b"second book")
            .context("book")?;
        damaged[offset] ^= 1;
        let partial = restore_backup(&mut dst, damaged.as_slice())?;
        assert_eq!(partial["booksRestored"], 2);
        assert_eq!(partial["booksFailed"], 1);
        assert_eq!(partial["failedBookIds"].as_array().unwrap().len(), 1);
        assert_eq!(
            restore_backup(&mut dst, archive.as_slice())?["booksRestored"],
            1
        );
        assert_eq!(
            restore_backup(&mut dst, archive.as_slice())?["booksRestored"],
            0
        );
        assert_eq!(
            dst.db
                .query_row("SELECT count(*) FROM journal_restore_failures", [], |r| {
                    r.get::<_, usize>(0)
                })?,
            0
        );
        Ok(())
    }

    #[test]
    fn backup_ticket_binds_a_frozen_file_and_cancel_releases_it() -> Result<()> {
        let t = tempfile::tempdir()?;
        let src = ps_db::Partition::open(&t.path().join("a"), "device")?;
        let mut dst = ps_db::Partition::open(&t.path().join("b"), "device")?;
        src.db.execute(
            "INSERT INTO marks(id,kind,note,updated_at) VALUES('a','note','first',0)",
            [],
        )?;
        let path = t.path().join("test.psv3");
        Journal::open(&src.db)?.export(std::fs::File::create(&path)?, &[])?;
        let mut ui = BackupSession::default();
        let preview = json!({"action":"preview"});
        let pick = || Ok(Some(std::fs::File::open(&path)?));
        let first = ui.handle(&mut dst, &preview, pick)?;
        assert_eq!(first["preview"]["marks"], 1);
        let cancel = json!({"action":"cancel","ticket":first["ticket"]});
        ui.handle(&mut dst, &cancel, || unreachable!())?;
        assert!(ui.pending.is_none());
        let second = ui.handle(&mut dst, &preview, pick)?;
        ui.handle(&mut dst, &cancel, || unreachable!())?;
        assert!(ui.pending.is_some());
        std::fs::write(path, "substitute")?;
        let apply = json!({"action":"restore","ticket":second["ticket"]});
        assert_eq!(
            ui.handle(&mut dst, &apply, || unreachable!())?["marksRestored"],
            1
        );
        assert!(ui.handle(&mut dst, &apply, || unreachable!()).is_err());
        assert!(ui.handle(&mut dst, &preview, || Ok(None))?["cancelled"] == true);
        Ok(())
    }

    #[test]
    fn zip_limit_cannot_turn_trailing_data_into_clean_eof() {
        let mut reader = ZipMember {
            inner: &b"PSV3extra"[..],
            remaining: 4,
        };
        assert!(reader.read_to_end(&mut Vec::new()).is_err());
    }
}
