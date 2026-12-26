use crate::{
    commands::{Client, text},
    reader,
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use ps_reader_host::{Loader, Resource};
use serde_json::{Value as V, json};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    time::Duration,
};
use uuid::Uuid;

fn decode(encoded: &str, limit: usize) -> Result<Vec<u8>> {
    ensure!(encoded.len() <= limit.div_ceil(3) * 4);
    let bytes = STANDARD.decode(encoded)?;
    ensure!(!bytes.is_empty() && bytes.len() <= limit);
    Ok(bytes)
}
fn clean_name(name: &str) -> String {
    let name = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = name
        .chars()
        .filter(|c| c.is_alphanumeric() || " .-_()".contains(*c))
        .take(72)
        .collect();
    let clean = clean.trim_matches([' ', '.']);
    let base = clean.split('.').next().unwrap_or("").to_ascii_uppercase();
    if clean.is_empty()
        || matches!(base.as_str(), "CON" | "NUL" | "PRN" | "AUX")
        || ((base.starts_with("COM") || base.starts_with("LPT"))
            && base.len() == 4
            && base.as_bytes()[3].is_ascii_digit())
    {
        "PowlShaw".into()
    } else {
        clean.into()
    }
}
pub fn png(filename: &str, encoded: &str) -> Result<(String, Vec<u8>)> {
    let bytes = decode(encoded, 16 << 20)?;
    ensure!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    let stem = Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    Ok((format!("{}.png", clean_name(stem)), bytes))
}
fn font_format(ext: &str) -> Result<(&'static str, &'static [u8])> {
    match ext {
        "ttf" => Ok(("font/ttf", b"\x00\x01\x00\x00")),
        "otf" => Ok(("font/otf", b"OTTO")),
        "woff2" => Ok(("font/woff2", b"wOF2")),
        _ => anyhow::bail!("font format"),
    }
}
fn named_file(name: &str) -> Result<(String, String)> {
    let (stem, ext) = name.rsplit_once('.').context("extension")?;
    ensure!(ext.len() <= 8 && ext.bytes().all(|b| b.is_ascii_alphanumeric()));
    Ok((clean_name(stem), ext.to_ascii_lowercase()))
}

pub fn fonts(c: &mut Client, command: &str, args: &V) -> Result<V> {
    let dir = c.personal.dir.join("fonts");
    ensure!(!dir.is_symlink() && dir.is_dir());
    let mut imported = None;
    if command == "fonts_import_custom" {
        let (name, ext) = named_file(text(args, "filename")?)?;
        let (_, magic) = font_format(&ext)?;
        let bytes = decode(text(args, "base64Font")?, 32 << 20)?;
        ensure!(bytes.len() >= 12 && bytes.starts_with(magic));
        let id = Uuid::new_v4().simple().to_string();
        let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
        tmp.write_all(&bytes)?;
        tmp.as_file().sync_all()?;
        tmp.persist_noclobber(dir.join(format!("{id}_{name}.{ext}")))?;
        imported = Some(id);
    }
    let mut result = vec![];
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let file = entry.file_name().to_string_lossy().into_owned();
        let Some((id, filename)) = file.split_once('_') else {
            continue;
        };
        if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        let slot = format!("font:{id}");
        if command == "fonts_remove_custom" {
            if id == text(args, "id")? {
                fs::remove_file(entry.path())?;
                if let Some(token) = c.sessions.remove(&slot) {
                    c.host.close(&token);
                }
                return Ok(V::Null);
            }
            continue;
        }
        if imported.as_ref().is_some_and(|key| key != id) {
            continue;
        }
        let Ok((name, ext)) = named_file(filename) else {
            continue;
        };
        let Ok((mime, magic)) = font_format(&ext) else {
            continue;
        };
        let len = entry.metadata()?.len();
        if !(12..=32 << 20).contains(&len) {
            continue;
        }
        let token = if let Some(t) = c.sessions.get(&slot) {
            t.clone()
        } else {
            let path = entry.path();
            let loader: Loader = Box::new(move || {
                ensure!(!path.is_symlink());
                let mut bytes = vec![];
                File::open(&path)?
                    .take((32 << 20) + 1)
                    .read_to_end(&mut bytes)?;
                ensure!(bytes.len() as u64 == len && bytes.starts_with(magic));
                Ok(Resource {
                    mime: mime.into(),
                    bytes,
                })
            });
            let t = c
                .host
                .open_pages(&slot, HashMap::from([("font".into(), loader)]))?;
            c.sessions.insert(slot, t.clone());
            t
        };
        result.push(json!({"id":id,"name":name,"family":format!("PowlShawCustom_{id}"),"fileName":filename,"url":reader::url(&token,"font"),"bytes":len}));
    }
    if imported.is_some() {
        return result.pop().context("font");
    }
    ensure!(command == "fonts_list_custom", "unknown font");
    result.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(V::Array(result))
}

const DROP_TTL: Duration = Duration::from_secs(24 * 60 * 60);

// A transfer owns one ordinary file. Never descend into a link, a subdirectory
// or an unexpected group of files. Appending chunks updates the file's mtime.
fn clear_drop(dir: &Path, stale_only: bool) -> Result<()> {
    let metadata = dir.symlink_metadata()?;
    ensure!(metadata.is_dir());
    let mut entries = fs::read_dir(dir)?;
    let entry = entries.next().transpose()?;
    ensure!(entries.next().is_none());
    drop(entries);
    if let Some(entry) = &entry {
        ensure!(entry.file_type()?.is_file());
    }
    if stale_only {
        let modified = match &entry {
            Some(entry) => entry.metadata()?.modified()?,
            None => metadata.modified()?,
        };
        if modified.elapsed()? < DROP_TTL {
            return Ok(());
        }
    }
    if let Some(entry) = entry {
        fs::remove_file(entry.path())?;
    }
    fs::remove_dir(dir)?;
    Ok(())
}

pub(crate) fn prune_abandoned_drops(root: &Path) {
    if root.is_symlink() {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if let Some(id) = name.to_str().and_then(|name| name.strip_prefix("drop-"))
            && id.len() == 32
            && id.bytes().all(|c| c.is_ascii_hexdigit())
        {
            let _ = clear_drop(&entry.path(), true);
        }
    }
}

fn import_chunk(p: &mut ps_db::Partition, file: &V) -> Result<Option<String>> {
    let offset = file["offset"].as_u64().unwrap_or(0);
    let transfer = file["transferId"]
        .as_str()
        .map(Uuid::parse_str)
        .transpose()?;
    let dir = p.dir.join(format!(
        "drop-{}",
        transfer.unwrap_or_else(Uuid::new_v4).simple()
    ));
    if offset == 0 {
        // On an ID collision the existing transfer belongs to another request.
        fs::create_dir(&dir)?;
    }
    ensure!(dir.symlink_metadata()?.is_dir());
    let result = (|| -> Result<Option<String>> {
        let raw_name = text(file, "filename")?;
        let (stem, ext) = raw_name
            .rsplit_once('.')
            .filter(|(_, ext)| {
                ext.len() <= 12 && ext.bytes().all(|b| b.is_ascii_alphanumeric()) && !ext.is_empty()
            })
            .unwrap_or((raw_name, "bin"));
        let path = dir.join(format!("{}.{}", clean_name(stem), ext.to_ascii_lowercase()));
        let bytes = decode(text(file, "base64")?, 4 << 20)?;
        let total = file["total"].as_u64().unwrap_or(bytes.len() as u64);
        ensure!(
            offset <= total && total <= ps_importer::MAX && bytes.len() as u64 <= total - offset,
            "import_file_too_large"
        );
        let complete = offset + bytes.len() as u64 == total;
        ensure!(complete || transfer.is_some(), "missing transfer ID");
        if offset != 0 {
            ensure!(path.symlink_metadata()?.is_file());
        }
        let mut out = File::options()
            .create_new(offset == 0)
            .append(true)
            .open(&path)?;
        ensure!(out.metadata()?.len() == offset);
        out.write_all(&bytes)?;
        drop(out);
        if complete {
            Ok(Some(ps_importer::import(
                p,
                &path,
                ps_importer::Mode::Copy,
            )?))
        } else {
            Ok(None)
        }
    })();
    if !matches!(result, Ok(None)) {
        let _ = clear_drop(&dir, false);
    }
    result
}

/// WebView drops supply bytes, never trusted filesystem paths. Chunks keep
/// the IPC body bounded even at the importer's full book size limit.
pub fn import_files(p: &mut ps_db::Partition, files: &V) -> Result<Vec<String>> {
    ensure!(p.scope == "device" && !p.dir.is_symlink());
    let files = files.as_array().context("files")?;
    if files
        .iter()
        .any(|file| file["offset"].as_u64().unwrap_or(0) == 0)
    {
        prune_abandoned_drops(&p.dir);
    }
    let mut ids = Vec::new();
    let mut failures = Vec::new();
    let mut has_pending_chunk = false;
    for file in files {
        match import_chunk(p, file) {
            Ok(None) => has_pending_chunk = true,
            Ok(Some(id)) => ids.push(id),
            Err(error) => failures.push(error),
        }
    }
    if ids.is_empty()
        && !has_pending_chunk
        && let Some(error) = failures.into_iter().next()
    {
        return Err(error);
    }
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn png_header_length_and_basename() -> Result<()> {
        let valid = STANDARD.encode(b"\x89PNG\r\n\x1a\n");
        assert_eq!(png("../a\\b:?.png", &valid)?.0, "b.png");
        assert!(png("a.png", "YmFk").is_err());
        assert!(decode("YWJj", 2).is_err());
        Ok(())
    }
    #[test]
    fn drop_imports_into_sqlite_in_chunks() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut p = ps_db::Partition::open(dir.path(), "device")?;
        let transfer = Uuid::new_v4();
        let stage = p.dir.join(format!("drop-{}", transfer.simple()));
        let mut file = json!({"filename":"../book.txt","total":6,"offset":0,"transferId":transfer.to_string(),"base64":"YWJj"});
        assert!(import_files(&mut p, &json!([file]))?.is_empty());
        assert!(stage.join("book.txt").is_file());
        assert!(import_files(&mut p, &json!([file])).is_err());
        assert!(stage.join("book.txt").is_file());
        file["offset"] = json!(3);
        file["base64"] = json!("ZGVm");
        let ids = import_files(&mut p, &json!([file]))?;
        assert!(!stage.exists());
        assert_eq!(p.books()?[0].id, ids[0]);
        assert_eq!(p.search(None, "abcdef")?.len(), 1);
        Ok(())
    }

    #[test]
    fn bad_chunks_and_mixed_imports_leave_no_staging_copies() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut p = ps_db::Partition::open(root.path(), "device")?;
        let transfer = Uuid::new_v4();
        let mut file = json!({"filename":"bad.epub","total":6,"offset":0,"transferId":transfer.to_string(),"base64":"YWJj"});
        assert!(import_files(&mut p, &json!([file]))?.is_empty());
        file["offset"] = json!(3);
        file["base64"] = json!("!");
        assert!(import_files(&mut p, &json!([file])).is_err());
        assert!(!p.dir.join(format!("drop-{}", transfer.simple())).exists());
        let mixed = json!([
            {"filename":"bad.epub","base64":"YmFkAGJpbg=="},
            {"filename":"book.txt","base64":"YWJjZGVm"}
        ]);
        assert_eq!(import_files(&mut p, &mixed)?.len(), 1);
        assert_eq!(p.books()?.len(), 1);
        for entry in fs::read_dir(&p.dir)? {
            assert!(!entry?.file_name().to_string_lossy().starts_with("drop-"));
        }
        Ok(())
    }

    #[test]
    fn abandoned_drop_cleanup_skips_live_and_unrelated_entries() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut p = ps_db::Partition::open(root.path(), "device")?;
        let transfer = Uuid::new_v4();
        let file = json!({"filename":"book.txt","total":6,"offset":0,"transferId":transfer.to_string(),"base64":"YWJj"});
        assert!(import_files(&mut p, &json!([file]))?.is_empty());
        let stage = p.dir.join(format!("drop-{}", transfer.simple()));
        let path = stage.join("book.txt");
        prune_abandoned_drops(&p.dir);
        assert!(path.exists());
        let old = std::time::SystemTime::now() - DROP_TTL - Duration::from_secs(60);
        File::options().write(true).open(&path)?.set_modified(old)?;
        let unrelated = p.dir.join("drop-not-a-transfer");
        fs::create_dir(&unrelated)?;
        File::create(unrelated.join("keep.txt"))?.set_modified(old)?;
        let nested = p.dir.join(format!("drop-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(nested.join("keep"))?;
        prune_abandoned_drops(&p.dir);
        assert!(!stage.exists());
        assert!(unrelated.join("keep.txt").exists());
        assert!(nested.join("keep").is_dir());
        Ok(())
    }
}
