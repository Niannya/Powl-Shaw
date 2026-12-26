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
    io::{self, Read, Seek, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tempfile::{NamedTempFile, TempPath};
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
const MAX_FONT_BYTES: u64 = 96 << 20;
const TTF_MAGICS: &[[u8; 4]] = &[*b"\x00\x01\x00\x00", *b"true", *b"typ1"];
const OTF_MAGICS: &[[u8; 4]] = &[*b"OTTO", *b"\x00\x01\x00\x00"];
const WOFF_MAGICS: &[[u8; 4]] = &[*b"wOFF"];
const WOFF2_MAGICS: &[[u8; 4]] = &[*b"wOF2"];
const TTC_MAGICS: &[[u8; 4]] = &[*b"ttcf"];

fn font_format(ext: &str) -> Result<(&'static str, &'static [[u8; 4]])> {
    match ext {
        "ttf" => Ok(("font/ttf", TTF_MAGICS)),
        "otf" => Ok(("font/otf", OTF_MAGICS)),
        "woff" => Ok(("font/woff", WOFF_MAGICS)),
        "woff2" => Ok(("font/woff2", WOFF2_MAGICS)),
        "ttc" => Ok(("font/collection", TTC_MAGICS)),
        _ => anyhow::bail!("font format"),
    }
}

fn check_font_header(ext: &str, bytes: &[u8]) -> Result<&'static str> {
    let (mime, signatures) = font_format(ext)?;
    ensure!(
        signatures.iter().any(|magic| bytes.starts_with(magic)),
        "invalid font header"
    );
    Ok(mime)
}

fn font_dir(c: &Client) -> Result<PathBuf> {
    let dir = c.personal.dir.join("fonts");
    ensure!(c.personal.scope == "device" && c.personal.dir.symlink_metadata()?.is_dir());
    ensure!(dir.symlink_metadata()?.is_dir());
    Ok(dir)
}

// Read only the header when listing fonts. The loader rechecks the file at use time.
fn open_font(path: &Path, ext: &str) -> Result<(File, u64, &'static str)> {
    ensure!(path.symlink_metadata()?.is_file());
    let mut file = File::open(path)?;
    let metadata = file.metadata()?;
    let len = metadata.len();
    ensure!(
        metadata.is_file() && (12..=MAX_FONT_BYTES).contains(&len),
        "invalid font size"
    );
    let mut header = [0; 4];
    file.read_exact(&mut header)?;
    let mime = check_font_header(ext, &header)?;
    file.rewind()?;
    Ok((file, len, mime))
}

fn named_file(name: &str) -> Result<(String, String)> {
    let (stem, ext) = name.rsplit_once('.').context("extension")?;
    ensure!(ext.len() <= 8 && ext.bytes().all(|b| b.is_ascii_alphanumeric()));
    Ok((clean_name(stem), ext.to_ascii_lowercase()))
}

fn register_font(
    c: &mut Client,
    dir: &Path,
    id: &str,
    filename: &str,
    staged: Option<(TempPath, u64)>,
) -> Result<V> {
    let (name, ext) = named_file(filename)?;
    let path = dir.join(format!("{id}_{filename}"));
    let source = staged
        .as_ref()
        .map_or(path.as_path(), |(tmp, _)| tmp.as_ref());
    let (_, len, mime) = open_font(source, &ext)?;
    let importing = staged.is_some();
    if let Some((tmp, expected)) = staged {
        ensure!(len == expected, "incomplete font");
        tmp.persist_noclobber(&path)?;
    }
    let slot = format!("font:{id}");
    let token = if let Some(t) = c.sessions.get(&slot).filter(|t| c.host.has_session(t)) {
        t.clone()
    } else {
        let file_path = path.clone();
        let loader: Loader = Box::new(move || {
            ensure!(
                file_path
                    .parent()
                    .context("font directory")?
                    .symlink_metadata()?
                    .is_dir()
            );
            let (mut file, size, _) = open_font(&file_path, &ext)?;
            ensure!(size == len);
            let mut bytes = vec![0; len as usize];
            file.read_exact(&mut bytes)?;
            check_font_header(&ext, &bytes)?;
            Ok(Resource {
                mime: mime.into(),
                bytes,
            })
        });
        let t = c
            .host
            .open_pages(&slot, HashMap::from([("font".into(), loader)]))
            .inspect_err(|_| {
                if importing {
                    let _ = fs::remove_file(&path);
                }
            })?;
        c.sessions.insert(slot, t.clone());
        t
    };
    Ok(
        json!({"id":id,"name":name,"family":format!("PowlShawCustom_{id}"),"fileName":filename,"url":reader::url(&token,"font"),"bytes":len}),
    )
}

fn copy_font(c: &mut Client, name: &str, ext: &str, input: impl Read, len: u64) -> Result<V> {
    let dir = font_dir(c)?;
    let mut tmp = NamedTempFile::new_in(&dir)?;
    let copied = io::copy(&mut input.take(MAX_FONT_BYTES + 1), &mut tmp)?;
    ensure!(
        copied == len && copied <= MAX_FONT_BYTES,
        "font size changed"
    );
    tmp.as_file().sync_all()?;
    register_font(
        c,
        &dir,
        &Uuid::new_v4().simple().to_string(),
        &format!("{name}.{ext}"),
        Some((tmp.into_temp_path(), len)),
    )
}

/// Import an absolute local file selected by the native picker. SAF streams use chunks.
pub fn fonts_import_from_path(c: &mut Client, path_str: &str) -> Result<V> {
    let path = Path::new(path_str);
    ensure!(path.is_absolute(), "local font path required");
    #[cfg(windows)]
    ensure!(
        matches!(path.components().next(), Some(std::path::Component::Prefix(p))
        if matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    );
    let (name, ext) = named_file(
        path.file_name()
            .and_then(|f| f.to_str())
            .context("filename")?,
    )?;
    font_format(&ext)?;
    let (file, len, _) = open_font(path, &ext)?;
    copy_font(c, &name, &ext, file, len)
}

pub fn fonts(c: &mut Client, command: &str, args: &V) -> Result<V> {
    match command {
        "fonts_import_from_path" => return fonts_import_from_path(c, text(args, "path")?),
        "fonts_import_chunk" => return fonts_import_chunk(c, args),
        "fonts_import_custom" => {
            let (name, ext) = named_file(text(args, "filename")?)?;
            font_format(&ext)?;
            let bytes = decode(text(args, "base64Font")?, MAX_FONT_BYTES as usize)?;
            ensure!(bytes.len() >= 12, "invalid font size");
            check_font_header(&ext, &bytes)?;
            return copy_font(c, &name, &ext, bytes.as_slice(), bytes.len() as u64);
        }
        "fonts_list_custom" | "fonts_remove_custom" => {}
        _ => anyhow::bail!("unknown font"),
    }
    let dir = font_dir(c)?;
    if command == "fonts_list_custom" {
        prune_abandoned_drops(&dir);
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
        if let Ok(font) = register_font(c, &dir, id, filename, None) {
            result.push(font);
        }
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

fn with_drop<T>(
    root: &Path,
    transfer: Option<Uuid>,
    offset: u64,
    write: impl FnOnce(&Path) -> Result<Option<T>>,
) -> Result<Option<T>> {
    let dir = root.join(format!(
        "drop-{}",
        transfer.unwrap_or_else(Uuid::new_v4).simple()
    ));
    if offset == 0 {
        // On an ID collision the existing transfer belongs to another request.
        fs::create_dir(&dir)?;
    }
    ensure!(dir.symlink_metadata()?.is_dir());
    let result = write(&dir);
    if !matches!(result, Ok(None)) {
        let _ = clear_drop(&dir, false);
    }
    result
}

fn append_chunk(path: &Path, offset: u64, bytes: &[u8]) -> Result<File> {
    if offset != 0 {
        ensure!(path.symlink_metadata()?.is_file());
    }
    let mut out = File::options()
        .create_new(offset == 0)
        .append(true)
        .open(path)?;
    ensure!(out.metadata()?.len() == offset);
    out.write_all(bytes)?;
    Ok(out)
}

/// Append up to 4 MiB of decoded data. Reuse the UUID, filename and total;
/// the result is null until the final chunk publishes the font descriptor.
pub fn fonts_import_chunk(c: &mut Client, args: &V) -> Result<V> {
    let root = font_dir(c)?;
    let offset = args["offset"].as_u64().context("offset")?;
    let transfer = Uuid::parse_str(text(args, "transferId")?)?;
    if offset == 0 {
        prune_abandoned_drops(&root);
    }
    // Separate from book drops. Including the declared length in the staging
    // name prevents a retry from silently shortening a partial upload.
    let font = with_drop(&root, Some(transfer), offset, |dir| {
        let (name, ext) = named_file(text(args, "filename")?)?;
        font_format(&ext)?;
        let total = args["total"].as_u64().context("total")?;
        ensure!(
            (12..=MAX_FONT_BYTES).contains(&total) && offset < total,
            "invalid font size"
        );
        let bytes = decode(text(args, "base64")?, 4 << 20)?;
        ensure!(bytes.len() as u64 <= total - offset, "invalid font chunk");
        if offset == 0 && bytes.len() >= 4 {
            check_font_header(&ext, &bytes)?;
        }
        let filename = format!("{name}.{ext}");
        let path = dir.join(format!("{total}_{filename}"));
        let out = append_chunk(&path, offset, &bytes)?;
        if offset + bytes.len() as u64 != total {
            return Ok(None);
        }
        out.sync_all()?;
        drop(out);
        let tmp = TempPath::try_from_path(path)?;
        register_font(
            c,
            &root,
            &Uuid::new_v4().simple().to_string(),
            &filename,
            Some((tmp, total)),
        )
        .map(Some)
    })?;
    Ok(font.unwrap_or(V::Null))
}

fn import_chunk(p: &mut ps_db::Partition, file: &V) -> Result<Option<String>> {
    let offset = file["offset"].as_u64().unwrap_or(0);
    let transfer = file["transferId"]
        .as_str()
        .map(Uuid::parse_str)
        .transpose()?;
    with_drop(&p.dir.clone(), transfer, offset, |dir| {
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
        drop(append_chunk(&path, offset, &bytes)?);
        if complete {
            Ok(Some(ps_importer::import(
                p,
                &path,
                ps_importer::Mode::Copy,
            )?))
        } else {
            Ok(None)
        }
    })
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
    fn font_signatures_match_their_extensions() -> Result<()> {
        for (ext, magic, mime) in [
            ("ttf", b"\x00\x01\x00\x00", "font/ttf"),
            ("ttf", b"true", "font/ttf"),
            ("ttf", b"typ1", "font/ttf"),
            ("otf", b"OTTO", "font/otf"),
            ("otf", b"\x00\x01\x00\x00", "font/otf"),
            ("woff", b"wOFF", "font/woff"),
            ("woff2", b"wOF2", "font/woff2"),
            ("ttc", b"ttcf", "font/collection"),
        ] {
            assert_eq!(check_font_header(ext, magic)?, mime);
            assert!(check_font_header(ext, b"bad!").is_err());
        }
        assert!(check_font_header("woff2", b"wOFF").is_err());
        assert!(check_font_header("otf", b"true").is_err());
        assert!(check_font_header("bin", b"ttcf").is_err());
        assert_eq!(named_file("../霞鹜文楷.TTF")?.0, "霞鹜文楷");
        Ok(())
    }

    #[cfg(desktop)]
    fn font_client(root: &Path) -> Result<Client> {
        Ok(Client {
            root: root.to_owned(),
            personal: ps_db::Partition::open(&root.join("personal"), "device")?,
            account: None,
            vault: ps_keystore::native::SystemStore,
            host: Default::default(),
            sessions: Default::default(),
            reconciler: Default::default(),
            epoch: Default::default(),
            verified: false,
        })
    }

    #[cfg(desktop)]
    #[test]
    fn all_font_imports_survive_restart_and_keep_their_names() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut c = font_client(root.path())?;
        let path = root.path().join("霞鹜文楷.TTF");
        fs::write(&path, b"true12345678")?;
        let local = fonts_import_from_path(&mut c, path.to_str().unwrap())?;
        assert_eq!(local["name"], "霞鹜文楷");
        assert_eq!(local["fileName"], "霞鹜文楷.ttf");
        let web = fonts(
            &mut c,
            "fonts_import_custom",
            &json!({
                "filename": "Web.woff", "base64Font": STANDARD.encode(b"wOFF12345678")
            }),
        )?;
        let mut chunk = json!({"transferId":Uuid::new_v4().to_string(), "filename":"合辑.ttc",
            "offset":0, "total":12, "base64":STANDARD.encode(b"tt")});
        assert!(fonts_import_chunk(&mut c, &chunk)?.is_null());
        assert_eq!(
            fonts(&mut c, "fonts_list_custom", &json!({}))?
                .as_array()
                .unwrap()
                .len(),
            2
        );
        chunk["offset"] = json!(2);
        chunk["base64"] = json!(STANDARD.encode(b"cf12345678"));
        let collection = fonts_import_chunk(&mut c, &chunk)?;
        drop(c);

        let mut c = font_client(root.path())?;
        let list = fonts(&mut c, "fonts_list_custom", &json!({}))?;
        let list = list.as_array().unwrap();
        assert_eq!(list.len(), 3);
        for (before, mime) in [
            (local, "font/ttf"),
            (web, "font/woff"),
            (collection, "font/collection"),
        ] {
            let font = list.iter().find(|item| item["id"] == before["id"]).unwrap();
            for key in ["name", "family", "fileName", "bytes"] {
                assert_eq!(font[key], before[key]);
            }
            assert_eq!(font["bytes"], 12);
            assert_ne!(font["url"], before["url"]);
            let body = c.host.handle(font["url"].as_str().unwrap())?.body;
            assert_eq!(body.mime, mime);
            assert_eq!(body.bytes.len(), 12);
        }
        Ok(())
    }

    #[cfg(desktop)]
    #[test]
    fn failed_font_chunks_cannot_publish_partial_files() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut c = font_client(root.path())?;
        let dir = font_dir(&c)?;
        let mut chunk = json!({"transferId":Uuid::new_v4().to_string(), "filename":"a.otf",
            "offset":0, "total":12, "base64":STANDARD.encode(b"OTTO")});
        assert!(fonts_import_chunk(&mut c, &chunk)?.is_null());
        assert!(fonts_import_chunk(&mut c, &chunk).is_err());
        assert_eq!(fs::read_dir(&dir)?.count(), 1);
        chunk["offset"] = json!(5);
        assert!(fonts_import_chunk(&mut c, &chunk).is_err());
        assert_eq!(fs::read_dir(&dir)?.count(), 0);
        chunk["offset"] = json!(0);
        chunk["total"] = json!(MAX_FONT_BYTES + 1);
        assert!(fonts_import_chunk(&mut c, &chunk).is_err());
        chunk["total"] = json!(12);
        chunk["base64"] = json!(STANDARD.encode(b"ttcf12345678"));
        assert!(fonts_import_chunk(&mut c, &chunk).is_err());
        assert_eq!(fs::read_dir(&dir)?.count(), 0);
        fs::write(
            dir.join(format!("{}_bad.otf", Uuid::new_v4().simple())),
            b"ttcf12345678",
        )?;
        assert_eq!(fonts(&mut c, "fonts_list_custom", &json!({}))?, json!([]));
        Ok(())
    }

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
