use anyhow::Result;
use ps_db::{Partition, TextLocator};
use ps_importer::{Mode, import};
use std::{fs, io::Cursor};

fn tiny_png() -> Result<Vec<u8>> {
    let mut out = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(40, 60).write_to(&mut out, image::ImageFormat::Png)?;
    Ok(out.into_inner())
}

#[test]
fn fresh_import_restore_missing_delete_and_rollback() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let d = tmp.path();
    let mut p = Partition::open(&d.join("personal"), "device")?;

    let book_path = d.join("novel.txt");
    let cover_path = d.join("novel.png");
    fs::write(
        &book_path,
        "序章\n开始的故事\n第一章 初遇\n他推开了门。\n第二章 尾声\n故事结束。",
    )?;
    fs::write(&cover_path, tiny_png()?)?;

    // Fresh Copy import
    let id = import(&mut p, &book_path, Mode::Copy)?;
    let enc: Option<String> = p.db.query_row(
        "SELECT txt_encoding FROM local_books WHERE id=?",
        [&id],
        |r| r.get(0),
    )?;
    // Auto-detected text must not override the user’s per-book encoding choice.
    assert!(enc.is_none());
    assert_eq!(p.books()?.len(), 1);
    assert_eq!(p.books()?[0].total_chapters, 3);
    assert_eq!(p.search(Some(&id), "初遇")?.len(), 1);

    // Attach all user state that must survive a missing-book restore
    p.save_group("fav", "收藏", 1)?;
    p.membership("fav", &id, true)?;
    p.override_metadata(&id, Some("自定义标题"), Some("作者甲"), None, None)?;
    p.navigate_locator(
        &id,
        &TextLocator {
            chapter_index: 1,
            chapter_key: "ch-1".into(),
            paragraph_index: 1,
            offset_utf16: 3,
        },
    )?;
    p.complete(&id, "ch-0", true)?;
    p.db.execute(
        "INSERT INTO marks(id,book_id,kind,quote,note,updated_at) VALUES('mk1',?1,'note','推开了门','好句子',10)",
        [&id],
    )?;
    p.db.execute(
        "INSERT INTO bookmarks(id,book_id,chapter_index,chapter_key,chapter_title,excerpt,created_at)
         VALUES('bm1',?1,1,'ch-1','第一章 初遇','他推开了门。',10)",
        [&id],
    )?;

    // Mark book missing and restore (first Copy, then Link) — must NEVER hit UNIQUE constraint failed
    for mode in [Mode::Copy, Mode::Link] {
        p.db.execute(
            "UPDATE local_books SET availability='missing' WHERE id=?",
            [&id],
        )?;
        let restored_id = import(&mut p, &book_path, mode)?;
        assert_eq!(restored_id, id);

        let book = &p.books()?[0];
        assert_eq!(book.title, "自定义标题");
        assert_eq!(book.author, "作者甲");
        assert_eq!(book.group_ids, vec!["fav"]);
        assert_eq!(book.completed_chapter_keys, vec!["ch-0"]);
        assert_eq!(book.total_chapters, 3);
        assert_eq!(
            book.current_locator,
            Some(TextLocator {
                chapter_index: 1,
                chapter_key: "ch-1".into(),
                paragraph_index: 1,
                offset_utf16: 3,
            })
        );
        // No duplicate FTS rows after restore
        assert_eq!(p.search(Some(&id), "推开了门")?.len(), 1);
        assert_eq!(
            p.db.query_row("SELECT count(*) FROM marks WHERE book_id=?", [&id], |r| {
                r.get::<_, usize>(0)
            })?,
            1
        );
        assert_eq!(
            p.db.query_row(
                "SELECT count(*) FROM bookmarks WHERE book_id=?",
                [&id],
                |r| r.get::<_, usize>(0)
            )?,
            1
        );
    }

    // Transaction rollback: empty TXT fails cleanly with zero leftover rows
    let empty_txt = d.join("empty.txt");
    fs::write(&empty_txt, "   \n\r\n   ")?;
    assert!(import(&mut p, &empty_txt, Mode::Copy).is_err());
    assert_eq!(
        p.db.query_row("SELECT count(*) FROM local_books", [], |r| r
            .get::<_, usize>(0))?,
        1
    );

    // Delete book cleans FTS/spine/bindings and detaches mark
    p.delete_book(&id)?;
    assert!(p.books()?.is_empty());
    assert!(p.search(None, "推开了门")?.is_empty());
    assert_eq!(
        p.db.query_row("SELECT count(*) FROM chapter_fts", [], |r| r
            .get::<_, usize>(0))?,
        0
    );
    assert!(p.db.query_row(
        "SELECT book_id IS NULL AND anchor_state='detached' AND note='好句子' FROM marks WHERE id='mk1'",
        [],
        |r| r.get::<_, bool>(0),
    )?);

    Ok(())
}

#[test]
fn txt_headings_dialogue_guard_cr_only_encoding_and_1mb_split() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let d = tmp.path();
    let mut p = Partition::open(&d.join("personal"), "device")?;

    // 1. Expanded headings + anti-false-positive dialogue/prose guard
    let novel = [
        "楔子",
        "前言不搭后语，这是一句普通正文。",
        "序章 黎明前",
        "“第一章我还没看完呢。”",
        "第一章写得很好。",
        "卷一 风云起",
        "卷一起走了很远。",
        "第一章 初见",
        "后记住了这件事，千万别忘。",
        "Chapter IV: The Storm",
        "Prologue was written in 1990.",
        "Prologue: Before",
        "番外 一",
        "后记",
        "终章",
        "完结撒花。",
    ]
    .join("\n");
    let novel_path = d.join("headings.txt");
    fs::write(&novel_path, &novel)?;
    let id = import(&mut p, &novel_path, Mode::Link)?;
    let titles: Vec<String> =
        p.db.prepare("SELECT title FROM spine_items WHERE book_id=? ORDER BY ordinal")?
            .query_map([&id], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
    assert_eq!(
        titles,
        vec![
            "楔子",
            "序章 黎明前",
            "卷一 风云起",
            "第一章 初见",
            "Chapter IV: The Storm",
            "Prologue: Before",
            "番外 一",
            "后记",
            "终章",
        ]
    );

    // 2. Classic Mac \r-only line endings & \r\n line endings
    let cr_only = "第一章 起点\r第一段内容\r第二章 终点\r第二段内容";
    let cr_path = d.join("cr_only.txt");
    fs::write(&cr_path, cr_only)?;
    let cr_id = import(&mut p, &cr_path, Mode::Link)?;
    let cr_titles: Vec<String> =
        p.db.prepare("SELECT title FROM spine_items WHERE book_id=? ORDER BY ordinal")?
            .query_map([&cr_id], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
    assert_eq!(cr_titles, vec!["第一章 起点", "第二章 终点"]);
    assert_eq!(p.search(Some(&cr_id), "第二段")?.len(), 1);

    // 3. GB18030 detection when first 80 KiB is pure ASCII
    let ascii_prefix = "Preface line of pure ASCII text.\n".repeat(2600); // ~85 KiB
    assert!(ascii_prefix.len() > 65536 && ascii_prefix.is_ascii());
    let mut gb_bytes = ascii_prefix.into_bytes();
    gb_bytes.extend_from_slice(&encoding_rs::GB18030.encode("第一章 远方\n山海皆可平。\n").0);
    let gb_path = d.join("late_gb.txt");
    fs::write(&gb_path, &gb_bytes)?;
    let gb_id = import(&mut p, &gb_path, Mode::Link)?;
    let enc: Option<String> = p.db.query_row(
        "SELECT txt_encoding FROM local_books WHERE id=?",
        [&gb_id],
        |r| r.get(0),
    )?;
    assert!(enc.is_none());
    assert_eq!(p.search(Some(&gb_id), "山海皆可平")?.len(), 1);

    // 4. 1 MiB chunk-split sticky-title fix (distinct titles on forced splits!)
    let mut big = String::with_capacity(2_400_000);
    big.push_str("第一章 漫长之旅\n");
    let line = "这是一段用于测试超过一兆字节自动分片的长文本内容，确保标题不会粘连重复。\n";
    while big.len() < 2_250_000 {
        big.push_str(line);
    }
    big.push_str("第二章 新篇章\n正文结束。\n");
    let big_path = d.join("big.txt");
    fs::write(&big_path, &big)?;
    let big_id = import(&mut p, &big_path, Mode::Link)?;
    let big_titles: Vec<String> =
        p.db.prepare("SELECT title FROM spine_items WHERE book_id=? ORDER BY ordinal")?
            .query_map([&big_id], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
    assert_eq!(
        big_titles,
        vec![
            "第一章 漫长之旅",
            "第一章 漫长之旅 (2)",
            "第一章 漫长之旅 (3)",
            "第二章 新篇章",
        ]
    );

    Ok(())
}

#[test]
fn markdown_fenced_code_blocks_and_blank_line_paragraphs() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let d = tmp.path();
    let mut p = Partition::open(&d.join("personal"), "device")?;

    let md = "\
# Intro

First paragraph line one
First paragraph line two

Second paragraph alone

```rust
# Not a heading inside backticks
第一章 假章节

fn main() {
    println!(\"hi\");
}
```

#### Subheading stays inside Intro

~~~markdown
## Not a heading inside tildes
~~~

## Chapter Two

Final paragraph here.
";
    let md_path = d.join("guide.md");
    fs::write(&md_path, md)?;
    let id = import(&mut p, &md_path, Mode::Link)?;

    let rows: Vec<(String, String)> = p
        .db
        .prepare("SELECT title, paragraphs_json FROM spine_items WHERE book_id=? ORDER BY ordinal")?
        .query_map([&id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].0, "Intro");
    assert_eq!(rows[1].0, "Chapter Two");

    let ch0_paras: Vec<String> = serde_json::from_str(&rows[0].1)?;
    assert!(
        ch0_paras
            .iter()
            .any(|s| s == "First paragraph line one\nFirst paragraph line two")
    );
    assert!(ch0_paras.iter().any(|s| s == "Second paragraph alone"));
    assert!(
        ch0_paras
            .iter()
            .any(|s| s.contains("# Not a heading inside backticks") && s.contains("    println!"))
    );
    assert!(
        ch0_paras
            .iter()
            .any(|s| s.contains("## Not a heading inside tildes"))
    );
    assert!(
        ch0_paras
            .iter()
            .any(|s| s == "#### Subheading stays inside Intro")
    );

    // Verify FTS finds text inside fenced code block
    assert_eq!(p.search(Some(&id), "Not a heading")?.len(), 2);

    // Markdown opening with a fenced code block must still produce a non-empty chapter title
    let code_first_md = "```\nhello_from_opening_fence()\n```\n\n# Next Section\nBody text.\n";
    let cf_path = d.join("code_first.md");
    fs::write(&cf_path, code_first_md)?;
    let cf_id = import(&mut p, &cf_path, Mode::Link)?;
    let cf_titles: Vec<String> =
        p.db.prepare("SELECT title FROM spine_items WHERE book_id=? ORDER BY ordinal")?
            .query_map([&cf_id], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
    assert_eq!(
        cf_titles,
        vec!["hello_from_opening_fence()", "Next Section"]
    );

    Ok(())
}
