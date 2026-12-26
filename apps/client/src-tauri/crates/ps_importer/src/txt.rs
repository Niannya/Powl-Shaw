use crate::{MAX, Sink, text_reader};
use anyhow::{Context, Result, bail, ensure};
use encoding_rs::{BIG5, CoderResult, Encoding, GB18030, SHIFT_JIS, UTF_8, UTF_16BE, UTF_16LE};
use ps_db::Partition;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::{BufRead, Read, Seek, Write},
};

pub(super) struct TextLine {
    pub text: String,
    pub len: usize,
    pub continuation: bool,
    pub more: bool,
}

impl TextLine {
    // A byte limit is not a paragraph boundary. Only trim the outside edges.
    pub fn trimmed(&self) -> &str {
        let s = if self.continuation {
            &self.text[..]
        } else {
            self.text.trim_start()
        };
        if self.more { s } else { s.trim_end() }
    }
}

// Import, restore and manual re-decoding must agree on line boundaries.
pub(super) struct TextLines<R> {
    reader: R,
    pending: Vec<u8>,
}

impl<R: BufRead> TextLines<R> {
    pub fn new(reader: R) -> Self {
        Self {
            reader,
            pending: Vec::new(),
        }
    }

    pub fn next(&mut self) -> Result<Option<TextLine>> {
        const MAX_LINE: usize = 4 * 1024 * 1024;
        let mut bytes = std::mem::take(&mut self.pending);
        let continuation = !bytes.is_empty();
        let mut terminator = 0;
        loop {
            let buf = self.reader.fill_buf()?;
            if buf.is_empty() {
                if bytes.is_empty() {
                    return Ok(None);
                }
                break;
            }
            // Probe one byte beyond the limit to distinguish an exact fit (including
            // CRLF straddling buffers) from a continuation of the same physical line.
            let probe = &buf[..buf.len().min(MAX_LINE + 1 - bytes.len())];
            if let Some(pos) = probe.iter().position(|&b| matches!(b, b'\r' | b'\n')) {
                let cr = probe[pos] == b'\r';
                bytes.extend_from_slice(&probe[..pos]);
                self.reader.consume(pos + 1);
                terminator = 1;
                if cr && self.reader.fill_buf()?.first() == Some(&b'\n') {
                    self.reader.consume(1);
                    terminator += 1;
                }
                break;
            }
            let len = probe.len();
            bytes.extend_from_slice(probe);
            self.reader.consume(len);
            if bytes.len() > MAX_LINE {
                let mut end = MAX_LINE;
                while end > 0 && bytes[end] & 0xc0 == 0x80 {
                    end -= 1;
                }
                ensure!(end > 0, "invalid TXT encoding");
                self.pending = bytes.split_off(end);
                break;
            }
        }
        let len = bytes.len() + terminator;
        Ok(Some(TextLine {
            text: String::from_utf8(bytes)?,
            len,
            continuation,
            more: !self.pending.is_empty(),
        }))
    }
}

pub(super) fn invalid_text_char(c: char) -> bool {
    (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        || matches!(
            c,
            '\u{fffd}'..='\u{ffff}' | '\u{e000}'..='\u{f8ff}' | '\u{f0000}'..='\u{10ffff}'
        )
}

// Arbitrary byte pairs often form legal UTF-16. Require predominantly CJK
// text before letting common words, kana and punctuation influence the result.
fn cjk_prose_score(text: &str, clean_legacy: bool) -> i32 {
    let mut cjk = 0;
    let mut visible = 0;
    for c in text.chars().filter(|c| !c.is_whitespace()) {
        visible += 1;
        if matches!(c, 'ぁ'..='ヿ' | '\u{3400}'..='\u{9fff}' | '\u{20000}'..='\u{323af}') {
            cjk += 1;
        }
    }
    if cjk >= 3 && cjk * 3 >= visible * 2 {
        // ASCII '0' beside another byte looks like U+30xx kana. That alone
        // should never overturn a clean legacy reading of a mixed title.
        crate::prose_score(text, !clean_legacy)
    } else {
        0
    }
}

pub(super) fn detect_encoding(bytes: &[u8], size: u64) -> &'static Encoding {
    if let Some((enc, _)) = Encoding::for_bom(bytes) {
        return enc;
    }
    let complete = bytes.len() as u64 == size;
    let utf8 = crate::valid_utf8(bytes, complete);
    if utf8 && !bytes.contains(&0) {
        return UTF_8;
    }
    let (fallback, legacy_score, clean_legacy) = if utf8 {
        (UTF_8, 0, false)
    } else {
        crate::legacy_encoding(bytes, complete)
    };
    let mut candidates = [(UTF_16LE, 0), (UTF_16BE, 0)];
    if size.is_multiple_of(2) && bytes.len().is_multiple_of(2) {
        let nul = crate::nul_encoding(bytes);
        let mut sample = String::with_capacity(bytes.len() * 2);
        for (enc, score) in &mut candidates {
            sample.clear();
            // A high surrogate at the probe boundary can still have a partner.
            let mut decoder = enc.new_decoder_without_bom_handling();
            let (_, _, errors) = decoder.decode_to_string(bytes, &mut sample, complete);
            if errors || sample.chars().any(invalid_text_char) {
                continue;
            }
            if nul == Some(*enc) {
                return enc;
            }
            *score = cjk_prose_score(&sample, clean_legacy);
        }
    }
    // Leave short or ambiguous samples with the existing detector. A win
    // must beat both the opposite byte order and the best legacy decoding.
    candidates.sort_unstable_by_key(|&(_, score)| score);
    let [(_, runner_up), (enc, score)] = candidates;
    if score - runner_up.max(legacy_score) >= 3.max(score / 5) {
        return enc;
    }
    fallback
}

pub(super) fn encoding(label: &str) -> Result<Option<&'static Encoding>> {
    Ok(match label {
        "auto" => None,
        "utf-8" => Some(UTF_8),
        "utf-16le" => Some(UTF_16LE),
        "utf-16be" => Some(UTF_16BE),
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
                let (result, used, written, errors) =
                    decoder.decode_to_utf8(remaining, &mut output, n == 0);
                ensure!(!errors, "invalid TXT encoding");
                if forced == Some(UTF_16LE) || forced == Some(UTF_16BE) {
                    let text = std::str::from_utf8(&output[..written])?;
                    ensure!(!text.chars().any(invalid_text_char), "invalid TXT encoding");
                }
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
    let mut chapters = crate::plain::TxtChapters::new(text_reader(&mut file, forced)?);
    let layout = chapter_layout(&tx, book)?;
    ensure!(!layout.is_empty());
    let mut groups = marks(&tx, book, layout.len())?;
    // book_id and ordinal are UNINDEXED in the FTS virtual table. Delete once,
    // otherwise every chapter would trigger another full scan of the library.
    tx.execute("DELETE FROM chapter_fts WHERE book_id=?", [book])?;
    let mut index_line =
        tx.prepare("INSERT INTO chapter_fts(book_id,ordinal,paragraph,body) VALUES(?,?,?,?)")?;
    for (index, (ordinal, count, key)) in layout.into_iter().enumerate() {
        ensure!(ordinal == index && count > 0);
        let (title, lines) = chapters.chapter(count)?;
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
    chapters.finish()?;
    tx.execute(
        "UPDATE local_books SET txt_encoding=?, content_revision=content_revision+1 WHERE id=?",
        params![label, book],
    )?;
    let view = read_view()?;
    tx.commit().context("commit TXT reload")?;
    Ok(view)
}
