//! When a missing source returns, the current parser can yield different
//! paragraph boundaries. Keep every note, including ambiguous quotations.
use super::*;
use serde_json::{Value, json};
use std::collections::HashMap;

pub(super) struct PriorMark {
    id: String,
    anchor: Value,
    quote: String,
    old_text: Option<String>,
}

pub(super) fn before_rebuild(db: &Connection, book: &str) -> Result<Vec<PriorMark>> {
    let mut st = db.prepare(
        "SELECT m.id,m.locator_json,m.quote,
            CASE WHEN json_valid(s.paragraphs_json) AND json_type(m.locator_json,'$.paragraphIndex')='integer'
                 AND json_extract(m.locator_json,'$.paragraphIndex')>=0
            THEN json_extract(s.paragraphs_json,'$['||json_extract(m.locator_json,'$.paragraphIndex')||']') END
         FROM marks m LEFT JOIN spine_items s ON s.book_id=m.book_id AND s.ordinal=
              CASE WHEN json_valid(m.locator_json) THEN json_extract(m.locator_json,'$.chapterIndex') END
         WHERE m.book_id=? AND m.anchor_state='anchored' AND m.owned=1
              AND m.kind IN ('highlight','note','draft_quote') AND length(m.quote)>0")?;
    Ok(st
        .query_map([book], |r| {
            Ok(PriorMark {
                id: r.get(0)?,
                anchor: serde_json::from_str(&r.get::<_, Option<String>>(1)?.unwrap_or_default())
                    .unwrap_or_default(),
                quote: r.get(2)?,
                old_text: r.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?)
}

fn only_hit(lines: &[String], text: &str) -> Option<(usize, usize)> {
    let mut result = None;
    for (i, line) in lines.iter().enumerate() {
        if let Some(byte) = line.find(text) {
            if result.is_some() || line.rfind(text) != Some(byte) {
                return None;
            }
            result = Some((i, byte));
        }
    }
    result
}

fn position(mark: &PriorMark, lines: &[String]) -> Option<(usize, usize)> {
    let q = &mark.quote;
    let v = &mark.anchor;
    if let Some(para) = v["paragraphIndex"]
        .as_u64()
        .and_then(|a| usize::try_from(a).ok())
        && let Some(line) = lines.get(para)
        && mark.old_text.as_ref() == Some(line)
        && let Some(offset) = v["startUtf16"]
            .as_u64()
            .and_then(|a| usize::try_from(a).ok())
    {
        let mut start = 0;
        for (byte, c) in line.char_indices() {
            if start == offset && line[byte..].starts_with(q) {
                return Some((para, byte));
            }
            start += c.len_utf16();
        }
    }
    let pre = v["prefix"].as_str().unwrap_or_default();
    let post = v["suffix"].as_str().unwrap_or_default();
    if (!pre.is_empty() || !post.is_empty())
        && let Some((para, byte)) = only_hit(lines, &format!("{pre}{q}{post}"))
    {
        return Some((para, byte + pre.len()));
    }
    only_hit(lines, q)
}

// A multi-paragraph highlight is one note. Reuse its exact ranges together
// after a reparse, or keep the quotation for manual relocation.
pub(super) fn same_spans(anchor: &Value, quote: &str, lines: &[String]) -> Option<()> {
    let spans = anchor["spans"].as_array()?;
    if spans.len() < 2 || spans.len() > lines.len() {
        return None;
    }
    for field in ["paragraphIndex", "startUtf16", "endUtf16"] {
        if spans[0][field] != anchor[field] {
            return None;
        }
    }
    let mut last = None;
    let mut expected = quote.encode_utf16();
    for span in spans {
        let index = usize::try_from(span["paragraphIndex"].as_u64()?).ok()?;
        if let Some(prev) = last
            && (index <= prev || expected.next() != Some(10))
        {
            return None;
        }
        last = Some(index);
        let line = lines.get(index)?;
        let start = usize::try_from(span["startUtf16"].as_u64()?).ok()?;
        let end = usize::try_from(span["endUtf16"].as_u64()?).ok()?;
        if start >= end || end > line.len() {
            return None;
        }
        let mut units = line.encode_utf16().skip(start);
        for _ in start..end {
            if expected.next()? != units.next()? {
                return None;
            }
        }
    }
    expected.next().is_none().then_some(())
}

pub(super) fn reanchor(db: &Connection, book: &str, prior: Vec<PriorMark>) -> Result<()> {
    let mut groups = HashMap::new();
    for m in prior {
        let key = m.anchor["chapterKey"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        let chapter = m.anchor["chapterIndex"].as_i64().unwrap_or(-1);
        groups
            .entry((key, chapter))
            .or_insert_with(Vec::new)
            .push(m);
    }
    for ((key, index), marks) in groups {
        let chapter: Option<(i64, String, String)> = db
            .query_row(
                "SELECT ordinal,coalesce(stable_chapter_key,href),paragraphs_json FROM spine_items
             WHERE book_id=?1 AND ordinal=?2 AND (?3='' OR coalesce(stable_chapter_key,href)=?3)
             AND paragraphs_json IS NOT NULL",
                params![book, index, key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let lines = chapter
            .as_ref()
            .map(|(_, _, raw)| serde_json::from_str::<Vec<String>>(raw))
            .transpose()?
            .unwrap_or_default();
        for m in marks {
            if m.anchor.get("spans").is_some() && same_spans(&m.anchor, &m.quote, &lines).is_some()
            {
                continue;
            }
            if m.anchor.get("spans").is_none()
                && let Some((paragraph, byte)) = position(&m, &lines)
                && let Some((ordinal, stable, _)) = &chapter
                && m.anchor.is_object()
            {
                let mut loc = m.anchor;
                let line = &lines[paragraph];
                let start = line[..byte].encode_utf16().count();
                let prefix = txt::quote_context(line[..byte].chars().rev());
                loc["chapterIndex"] = json!(ordinal);
                loc["chapterKey"] = json!(stable);
                loc["paragraphIndex"] = json!(paragraph);
                loc["startUtf16"] = json!(start);
                loc["endUtf16"] = json!(start + m.quote.encode_utf16().count());
                loc["prefix"] = json!(prefix.chars().rev().collect::<String>());
                loc["suffix"] = json!(txt::quote_context(line[byte + m.quote.len()..].chars()));
                db.execute(
                    "UPDATE marks SET locator_json=? WHERE id=?",
                    params![loc.to_string(), m.id],
                )?;
            } else {
                db.execute(
                    "UPDATE marks SET anchor_state='needs_relocation' WHERE id=?",
                    [m.id],
                )?;
            }
        }
    }
    Ok(())
}

#[test]
fn a_cross_paragraph_note_requires_every_utf16_range() {
    let loc = json!({"paragraphIndex":0,"startUtf16":1,"endUtf16":4,"spans":[
       {"paragraphIndex":0,"startUtf16":1,"endUtf16":4},
       {"paragraphIndex":1,"startUtf16":0,"endUtf16":2}]});
    let mut lines = vec!["甲𠮷山".to_owned(), "古道长".to_owned()];
    assert!(same_spans(&loc, "𠮷山\n古道", &lines).is_some());
    lines[1] = "别处".into();
    assert!(same_spans(&loc, "𠮷山\n古道", &lines).is_none());
}
