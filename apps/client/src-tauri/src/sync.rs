use crate::{commands::*, native, reader};
use anyhow::{Context, Result, ensure};
use ps_keystore::KeyStore;
use ps_sync_byos::{Cloud, Credentials, Journal, MAX_SEGMENT, Operation, Remote, Segment};
use serde_json::{Value as V, json};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use tauri::AppHandle;
fn empty() -> V {
    json!({"connected":false,"provider":null,"endpointLabel":"","syncBookFiles":false,"lastSyncAt":null,"pendingOps":0,"conflicts":[]})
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
fn sync_originals(p: &mut ps_db::Partition, remote: &Remote, device: &str) -> Result<()> {
    remote.collection("vault/books/")?;
    let bindings=p.db.prepare("SELECT stable_identity,relative_path,format FROM local_books b LEFT JOIN assets a ON a.book_id=b.id AND a.kind='source_book' WHERE b.source_kind='local' AND (b.availability='missing' OR a.state='ready')")?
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
        let completed = format!("uploaded:{device}:{hash}");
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
            ps_importer::import(p, tmp.path(), ps_importer::Mode::Copy)?;
            set(p, &completed, &json!(true))?;
        }
    }
    Ok(())
}
fn upload(p: &mut ps_db::Partition, remote: &Remote, status: &mut V) -> Result<()> {
    let journal = Journal::open(&p.db)?;
    let device = get(p, "device", json!(id()))?;
    set(p, "device", &device)?;
    let device = device.as_str().context("device")?;
    for dir in [
        "vault/",
        "vault/journals/",
        &format!("vault/journals/{device}/"),
    ] {
        remote.collection(dir)?;
    }
    let mut seq = get(p, "seq", json!(0))?.as_u64().context("seq")?;
    let mut last = get(p, "lastDigest", V::Null)?;
    let mut changes = Vec::new();
    let mut snapshot = tempfile::tempfile_in(&p.dir)?;
    journal.export(&mut snapshot, &[])?;
    use std::io::{Seek, SeekFrom};
    snapshot.seek(SeekFrom::Start(4))?;
    loop {
        let mut len = [0; 4];
        snapshot.read_exact(&mut len)?;
        let n = u32::from_be_bytes(len) as usize;
        if n == 0 {
            break;
        }
        ensure!(n <= MAX_SEGMENT);
        let mut bytes = vec![0; n];
        snapshot.read_exact(&mut bytes)?;
        let op: Operation = serde_json::from_slice(&bytes)?;
        if !p.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM journal_ops WHERE id=?)",
            [&op.operation_id],
            |r| r.get::<_, bool>(0),
        )? {
            changes.push(op)
        }
    }
    let mut conflicts = status["conflicts"].as_array().cloned().unwrap_or_default();
    let mut pending = changes.as_slice();
    while !pending.is_empty() {
        let mut n = pending.len().min(100);
        while n > 1 && serde_json::to_vec(&pending[..n])?.len() + 100 > MAX_SEGMENT {
            n /= 2;
        }
        let (chunk, rest) = pending.split_at(n);
        pending = rest;
        seq += 1;
        let segment = Segment::new(device, 1, seq, last.as_str(), chunk)?;
        segment.upload(remote)?;
        conflicts.extend(
            journal
                .replay(&segment.path, &segment.bytes)?
                .into_iter()
                .map(|v| json!(v)),
        );
        last = json!(segment.digest());
        let tx = p.db.unchecked_transaction()?;
        set(p, "seq", &json!(seq))?;
        set(p, "lastDigest", &last)?;
        tx.commit()?;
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
        if key.starts_with(&format!("vault/journals/{device}/")) {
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
        conflicts.extend(
            journal
                .download(remote, &key)?
                .into_iter()
                .map(|v| json!(v)),
        );
    }
    let mut data = b"PSV3".to_vec();
    for op in journal.versions()? {
        let bytes = serde_json::to_vec(&op)?;
        data.extend((bytes.len() as u32).to_be_bytes());
        data.extend(bytes);
    }
    data.extend([0; 12]);
    journal.restore(data.as_slice(), &p.dir.join("originals"))?;
    if status["syncBookFiles"] == true {
        sync_originals(p, remote, device)?;
    }
    status["conflicts"] = V::Array(conflicts);
    status["lastSyncAt"] = json!(now());
    Ok(())
}
pub fn execute(c: &mut Client, name: &str, a: &V, app: &AppHandle) -> Result<V> {
    let p = &c.personal;
    let mut status = get(p, "byos", empty())?;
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
        }
        "byos_disconnect" => {
            c.vault.remove("byos_config")?;
            status = empty();
        }
        "byos_trigger_sync" => {
            let config = serde_json::from_str(&c.vault.get("byos_config")?.context("cloud")?)?;
            upload(&mut c.personal, &cloud(&config)?, &mut status)?;
        }
        "byos_resolve_conflict" => {
            let key = text(a, "conflictId")?;
            let conflicts = status["conflicts"].as_array_mut().context("conflicts")?;
            let index = conflicts
                .iter()
                .position(|v| v["id"] == key)
                .context("conflict")?;
            let item = &conflicts[index];
            match text(a, "resolution")? {
                "keep_both" => {}
                side @ ("keep_local" | "keep_remote") => {
                    let journal = Journal::open(&p.db)?;
                    let ops = journal.versions()?;
                    let remote = ops
                        .iter()
                        .find(|v| v.operation_id == key)
                        .context("version")?;
                    ensure!(remote.table == "marks");
                    let note = if side == "keep_remote" {
                        text(item, "remoteText")?
                    } else {
                        text(item, "localText")?
                    };
                    ensure!(p.db.execute("UPDATE marks SET note=?,updated_at=unixepoch()*1000,revision=revision+1 WHERE id=?",rusqlite::params![note,text(&remote.row,"id")?])?==1);
                }
                _ => anyhow::bail!("resolution"),
            }
            conflicts.remove(index);
        }
        _ => anyhow::bail!("operation"),
    }
    set(&c.personal, "byos", &status)?;
    Ok(status)
}
