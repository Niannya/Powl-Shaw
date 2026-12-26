use crate::{MAX, Sink, text_line, text_reader};
use anyhow::{Context, Result, bail, ensure};
use encoding_rs::{BIG5, CoderResult, Encoding, GB18030, SHIFT_JIS, UTF_8};
use ps_db::Partition;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, Write},
};

pub(super) fn encoding(label: &str) -> Result<Option<&'static Encoding>> {
    Ok(match label {
        "auto" => None,
        "utf-8" => Some(UTF_8),
        "gb18030" => Some(GB18030),
        "big5" => Some(BIG5),
        "shift_jis" => Some(SHIFT_JIS),
        _ => bail!("unsupported TXT encoding"),
    })
}

// A linked provider may return a non-seekable stream, or change between reads.
// Decode only the bounded snapshot that actually matched the imported identity.
fn snapshot(
    p: &Partition,
    mut source: File,
    identity: &str,
    forced: Option<&'static Encoding>,
) -> Result<File> {
    let mut tmp = tempfile::tempfile_in(&p.dir)?;
    let mut hash = Sha256::new();
    let mut size = 0_u64;
    let mut input = vec![0; 65536];
    let mut output = vec![0; 65536];
    let mut decoder = forced.map(Encoding::new_decoder_without_bom_handling);
    loop {
        let n = source.read(&mut input)?;
        size += n as u64;
        ensure!(size <= MAX, "import_file_too_large");
        let bytes = &input[..n];
        if let Some(decoder) = &mut decoder {
            // The normal import decoder tolerates replacement characters. A manual
            // choice must not silently overwrite a good book with decoding errors.
            let mut remaining = bytes;
            loop {
                let (result, used, _, errors) =
                    decoder.decode_to_utf8(remaining, &mut output, n == 0);
                ensure!(!errors, "invalid TXT encoding");
                if result == CoderResult::InputEmpty {
                    break;
                }
                remaining = &remaining[used..];
            }
        }
        if n == 0 {
            break;
        }
        hash.update(bytes);
        tmp.write_all(bytes)?;
    }
    ensure!(
        size > 0 && format!("sha256:{:x}:{size}", hash.finalize()) == identity,
        "TXT source changed"
    );
    tmp.rewind()?;
    Ok(tmp)
}

struct Mark {
    id: String,
    locator: Value,
    quote: String,
}

// Match the reader's 24 UTF-16 units without splitting a surrogate pair.
pub(super) fn quote_context(chars: impl Iterator<Item = char>) -> String {
    chars
        .scan(24_usize, |left, ch| {
            *left = left.checked_sub(ch.len_utf16())?;
            Some(ch)
        })
        .collect()
}

fn relocate(locator: &mut Value, quote: &str, lines: &[String]) -> Option<()> {
    if locator.get("spans").is_some() {
        return super::restore::same_spans(locator, quote, lines);
    }
    let line = lines.get(usize::try_from(locator["paragraphIndex"].as_u64()?).ok()?)?;
    let mut at = line.find(quote)?;
    if line.rfind(quote)? != at {
        // The previous offset may now point to a different occurrence. Only
        // move a repeated quote if its recorded context identifies one match.
        let prefix = locator["prefix"].as_str().unwrap_or_default();
        let suffix = locator["suffix"].as_str().unwrap_or_default();
        let context = format!("{prefix}{quote}{suffix}");
        let first = line.find(&context)?;
        if line.rfind(&context)? == first {
            at = first + prefix.len();
        } else {
            let original = usize::try_from(locator["startUtf16"].as_u64()?).ok()?;
            let from = original.checked_sub(prefix.encode_utf16().count())?;
            let end = original.checked_add(quote.encode_utf16().count())?;
            return (locator["endUtf16"].as_u64()? == end as u64
                && line
                    .encode_utf16()
                    .skip(from)
                    .take(context.encode_utf16().count())
                    .eq(context.encode_utf16()))
            .then_some(());
        }
    }
    let start = line[..at].encode_utf16().count();
    let end = start + quote.encode_utf16().count();
    let previous = quote_context(line[..at].chars().rev());
    locator["prefix"] = json!(previous.chars().rev().collect::<String>());
    locator["suffix"] = json!(quote_context(line[at + quote.len()..].chars()));
    locator["startUtf16"] = json!(start);
    locator["endUtf16"] = json!(end);
    Some(())
}

fn marks(db: &Connection, book: &str, chapters: usize) -> Result<HashMap<usize, Vec<Mark>>> {
    let mut groups = HashMap::<usize, Vec<Mark>>::new();
    let mut st = db.prepare(
        "SELECT id, locator_json, quote FROM marks WHERE book_id=? AND anchor_state!='detached'
         AND kind IN ('highlight','note','draft_quote') AND length(quote)>0",
    )?;
    let rows = st
        .query_map([book], |r| {
            let raw = r.get::<_, Option<String>>(1)?;
            Ok(Mark {
                id: r.get(0)?,
                locator: raw
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default(),
                quote: r.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for mark in rows {
        if let Some(index) = mark.locator["chapterIndex"]
            .as_u64()
            .filter(|&i| i < chapters as u64)
        {
            groups.entry(index as usize).or_default().push(mark);
        } else {
            db.execute(
                "UPDATE marks SET anchor_state='needs_relocation' WHERE id=?",
                [mark.id],
            )?;
        }
    }
    Ok(groups)
}

pub(super) fn chapter_layout(db: &Connection, book: &str) -> Result<Vec<(usize, usize, String)>> {
    Ok(db
        .prepare(
            "SELECT ordinal, json_array_length(paragraphs_json), coalesce(stable_chapter_key,href)
         FROM spine_items WHERE book_id=? ORDER BY ordinal",
        )?
        .query_map([book], |r| {
            Ok((
                r.get::<_, usize>(0)?,
                r.get::<_, usize>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Keep the imported paragraph boundaries even when a different decoder now
/// recognises a heading. Chapter ids, keys, completions and both progress locators
/// therefore remain valid. Build the reader response before committing any writes.
pub fn reload_txt_encoding<T>(
    p: &Partition,
    book: &str,
    label: &str,
    open_link: impl FnOnce(&str) -> Result<File>,
    read_view: impl FnOnce() -> Result<T>,
) -> Result<T> {
    ensure!(p.scope == "device" && ps_db::safe_key(book));
    let forced = encoding(label)?;
    let tx = p.db.unchecked_transaction()?;
    let (uri, copy, identity) = tx.query_row(
        "SELECT f.uri, b.storage_mode='copy', b.stable_identity
         FROM local_books b JOIN file_bindings f ON f.book_id=b.id
         WHERE b.id=? AND b.source_kind='local' AND b.format='TXT' AND b.availability='ready'
           AND b.status!='taken_down' AND b.local_file_released=0 AND f.status='ready'
           AND f.fingerprint=b.stable_identity",
        [book],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, bool>(1)?,
                r.get::<_, String>(2)?,
            ))
        },
    )?;
    let source = if copy {
        let file = p.dir.join(&uri).canonicalize()?;
        ensure!(file.starts_with(p.dir.canonicalize()?.join("originals")) && file.is_file());
        File::open(file)?
    } else {
        open_link(&uri)?
    };
    let mut file = snapshot(p, source, &identity, forced)?;
    let mut reader = text_reader(&mut file, forced)?;
    let layout = chapter_layout(&tx, book)?;
    ensure!(!layout.is_empty());
    let mut groups = marks(&tx, book, layout.len())?;
    // book_id and ordinal are UNINDEXED in the FTS virtual table. Delete once,
    // otherwise every chapter would trigger another full scan of the library.
    tx.execute("DELETE FROM chapter_fts WHERE book_id=?", [book])?;
    let mut index_line =
        tx.prepare("INSERT INTO chapter_fts(book_id,ordinal,paragraph,body) VALUES(?,?,?,?)")?;
    let mut buf = String::new();
    for (index, (ordinal, count, key)) in layout.into_iter().enumerate() {
        ensure!(ordinal == index && count > 0);
        let mut lines = Vec::new();
        while lines.len() < count {
            ensure!(text_line(&mut reader, &mut buf)? != 0, "TXT layout changed");
            ensure!(!buf.contains('\0'), "invalid TXT encoding");
            if !buf.trim().is_empty() {
                lines.push(buf.trim().to_owned());
            }
        }
        let title: String = lines[0]
            .trim_start_matches('#')
            .trim()
            .chars()
            .take(100)
            .collect();
        let html = Sink::plain_html(&lines);
        let digest = format!("{:x}", Sha256::digest(&html));
        let clean = ps_reader_host::sanitize(&html);
        tx.execute(
            "UPDATE spine_items SET title=?, html=?, paragraphs_json=?, content_digest=?,
             content_revision=content_revision+1 WHERE book_id=? AND ordinal=?",
            params![
                title,
                clean,
                serde_json::to_string(&lines)?,
                digest,
                book,
                ordinal
            ],
        )?;
        for (paragraph, line) in lines.iter().enumerate() {
            index_line.execute(params![book, ordinal, paragraph, line])?;
        }
        tx.execute(
            "UPDATE bookmarks SET chapter_title=? WHERE book_id=? AND chapter_index=?",
            params![title, book, ordinal],
        )?;
        for mut mark in groups.remove(&ordinal).unwrap_or_default() {
            let attached = relocate(&mut mark.locator, &mark.quote, &lines).is_some();
            mark.locator["chapterKey"] = json!(key);
            mark.locator["chapterTitle"] = json!(title);
            mark.locator["anchorState"] = json!(if attached {
                "attached"
            } else {
                "needs_relocation"
            });
            tx.execute(
                "UPDATE marks SET locator_json=?, anchor_state=? WHERE id=?",
                params![
                    mark.locator.to_string(),
                    if attached {
                        "anchored"
                    } else {
                        "needs_relocation"
                    },
                    mark.id
                ],
            )?;
        }
    }
    drop(index_line);
    while text_line(&mut reader, &mut buf)? > 0 {
        ensure!(buf.trim().is_empty(), "TXT layout changed");
    }
    tx.execute(
        "UPDATE local_books SET txt_encoding=?, content_revision=content_revision+1 WHERE id=?",
        params![label, book],
    )?;
    let view = read_view()?;
    tx.commit().context("commit TXT reload")?;
    Ok(view)
}
