use anyhow::Result;
use ps_db::Partition;
use ps_importer::{Mode, import, reload_txt_encoding};
use rusqlite::params;
use serde_json::json;
use std::fs::{self, File};

fn reload(p: &Partition, id: &str, label: &str) -> Result<()> {
    reload_txt_encoding(p, id, label, |path| Ok(File::open(path)?), || Ok(()))
}

fn body(p: &Partition, id: &str) -> Result<String> {
    Ok(p.db.query_row(
        "SELECT json_extract(paragraphs_json,'$[1]') FROM spine_items WHERE book_id=? AND ordinal=1",
        [id], |row| row.get(0),
    )?)
}

#[test]
fn txt_reloads_original_bytes_without_replacing_reader_state() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("ambiguous.txt");
    // C2 A1 is legal in all four decoders. Shift-JIS expands each pair to two characters.
    fs::write(&path, "Chapter 1\none\nChapter 2\n¡¡¡focus <tag>\n")?;
    let id = import(&mut p, &path, Mode::Copy)?;
    fs::remove_file(path)?;
    p.navigate(&id, 1, 12)?;
    p.navigate(&id, 1, 4)?;
    p.complete(&id, "ch-0", true)?;
    p.db.execute(
        "INSERT INTO bookmarks VALUES('b',?,1,'ch-1','Chapter 2','my excerpt',1234)",
        [&id],
    )?;
    for (name, quote, start, end) in [("moved", "focus", 3, 8), ("lost", "¡¡¡", 0, 3)] {
        let loc = json!({"chapterIndex":1,"paragraphIndex":1,"chapterKey":"ch-1",
            "startUtf16":start,"endUtf16":end,"extra":"preserve"});
        p.db.execute(
            "INSERT INTO marks(id,book_id,kind,locator_json,quote,note,updated_at)
             VALUES(?,?,'highlight',?,?,'my note',1234)",
            params![name, id, loc.to_string(), quote],
        )?;
    }
    let anchors = || -> Result<(String, i64)> {
        Ok(p.db.query_row(
            "SELECT a.anchor_state,json_extract(b.locator_json,'$.startUtf16') FROM marks a, marks b
             WHERE a.id='lost' AND b.id='moved' AND b.anchor_state='anchored'
             AND a.quote='¡¡¡' AND b.note='my note' AND json_extract(b.locator_json,'$.extra')='preserve'",
            [], |r| Ok((r.get(0)?,r.get(1)?)),
        )?)
    };
    for (label, prefix) in [
        ("gb18030", "隆隆隆"),
        ("big5", "癒癒癒"),
        ("shift_jis", "ﾂ｡ﾂ｡ﾂ｡"),
        ("utf-8", "¡¡¡"),
        ("auto", "¡¡¡"),
    ] {
        reload(&p, &id, label)?;
        assert_eq!(body(&p, &id)?, format!("{prefix}focus <tag>"));
        let (state, offset) = anchors()?;
        assert_eq!(
            state,
            if prefix == "¡¡¡" {
                "anchored"
            } else {
                "needs_relocation"
            }
        );
        assert_eq!(offset, prefix.encode_utf16().count() as i64);
        let context: (String, String) = p.db.query_row(
            "SELECT json_extract(locator_json,'$.prefix'), json_extract(locator_json,'$.suffix')
             FROM marks WHERE id='moved'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        assert_eq!(context.0, prefix);
        assert_eq!(context.1, " <tag>");
        assert_eq!(p.search(Some(&id), prefix)?.len(), 1);
        assert_eq!(
            p.search(Some(&id), "隆隆隆")?.len(),
            usize::from(label == "gb18030")
        );
        let progress = p.progress(&id)?;
        assert_eq!(progress.current_locator.unwrap()["offset"], 4);
        assert_eq!(progress.furthest_locator.unwrap()["offset"], 12);
        assert_eq!(progress.completed_chapter_keys, ["ch-0"]);
        assert!(p.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM bookmarks b JOIN spine_items s ON b.book_id=s.book_id
             AND b.chapter_key=s.stable_chapter_key WHERE b.id='b' AND b.excerpt='my excerpt'
             AND s.id=? AND b.created_at=1234 AND s.html LIKE '%&lt;tag%')",
            [format!("{id}-1")],
            |r| r.get::<_, bool>(0),
        )?);
    }

    // Fail at the very end, after the body, marks, encoding and index have changed.
    let result: Result<()> = reload_txt_encoding(
        &p,
        &id,
        "shift_jis",
        |_| unreachable!(),
        || {
            assert_eq!(anchors()?.1, 6);
            anyhow::bail!("failed to materialize reader view")
        },
    );
    assert!(result.is_err());
    assert_eq!(body(&p, &id)?, "¡¡¡focus <tag>");
    assert_eq!(anchors()?, ("anchored".to_owned(), 3));
    assert_eq!(p.search(Some(&id), "¡¡¡")?.len(), 1);
    assert_eq!(
        p.db.query_row(
            "SELECT txt_encoding FROM local_books WHERE id=?",
            [&id],
            |r| r.get::<_, String>(0)
        )?,
        "auto"
    );
    Ok(())
}

#[test]
fn repeated_quotes_require_matching_context_after_a_shift() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("repeated.txt");
    let pad = "abcdefghijklmnopqrstuvwx";
    fs::write(&path, format!("Chapter 1\n¡¡¡X..X\n¡¡¡{pad}same and same"))?;
    let id = import(&mut p, &path, Mode::Copy)?;
    for (name, paragraph, quote, start, prefix, suffix) in [
        ("collision", 1, "X", 6_usize, "¡¡¡X..", ""),
        ("unique", 2, "same", 27, pad, " and same"),
    ] {
        let locator = json!({
            "chapterIndex":0, "paragraphIndex":paragraph, "startUtf16":start,
            "endUtf16":start + quote.len(), "prefix":prefix, "suffix":suffix
        });
        p.db.execute(
            "INSERT INTO marks(id,book_id,kind,locator_json,quote,note,updated_at)
             VALUES(?,?,'highlight',?,?,'original note',1234)",
            params![name, id, locator.to_string(), quote],
        )?;
    }
    let anchor = |name: &str| {
        p.db.query_row(
            "SELECT anchor_state,json_extract(locator_json,'$.startUtf16') FROM marks
             WHERE id=? AND note='original note'",
            [name],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, usize>(1)?)),
        )
    };
    reload(&p, &id, "shift_jis")?;
    // The old offset of the second X now lands on the first X.
    assert_eq!(anchor("collision")?, ("needs_relocation".to_owned(), 6));
    assert_eq!(anchor("unique")?, ("anchored".to_owned(), 30));
    reload(&p, &id, "utf-8")?;
    assert_eq!(anchor("collision")?, ("anchored".to_owned(), 6));
    assert_eq!(anchor("unique")?, ("anchored".to_owned(), 27));
    Ok(())
}

#[test]
fn rejects_bad_encoding_unavailable_or_changed_links_and_non_txt() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("linked.txt");
    fs::write(
        &path,
        encoding_rs::GB18030
            .encode("Chapter 1\none\nChapter 2\n第一行正文。")
            .0,
    )?;
    let id = import(&mut p, &path, Mode::Link)?;
    reload(&p, &id, "gb18030")?;
    let before = body(&p, &id)?;
    assert!(reload(&p, &id, "utf-8").is_err());
    assert!(reload(&p, &id, "windows-1252").is_err());
    fs::write(&path, "Chapter 1\none\nChapter 2\nchanged")?;
    assert!(reload(&p, &id, "auto").is_err());
    fs::remove_file(path)?;
    assert!(reload(&p, &id, "auto").is_err());
    assert_eq!(body(&p, &id)?, before);
    let md = root.path().join("test.md");
    fs::write(&md, "# Test\nmarkdown")?;
    let other = import(&mut p, &md, Mode::Copy)?;
    assert!(reload(&p, &other, "auto").is_err());
    Ok(())
}
