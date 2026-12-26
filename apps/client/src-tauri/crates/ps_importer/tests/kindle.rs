use anyhow::Result;
use ps_db::Partition;
use ps_importer::{Mode, import};
use std::io::Cursor;
fn set32(b: &mut [u8], at: usize, n: u32) {
    b[at..at + 4].copy_from_slice(&n.to_be_bytes());
}
fn palmdb(huffman: bool) -> Result<Vec<u8>> {
    kindle(huffman, &[(if huffman { 202 } else { 201 }, 0)], false)
}
fn kindle(huffman: bool, offsets: &[(u32, u32)], corrupt: bool) -> Result<Vec<u8>> {
    let mut header = vec![0u8; 244];
    let compression = if huffman { 17480u16 } else { 2 };
    header[..2].copy_from_slice(&compression.to_be_bytes());
    header[9] = 1;
    header[16..20].copy_from_slice(b"MOBI");
    set32(&mut header, 20, 228);
    set32(&mut header, 28, 65001);
    set32(&mut header, 36, if huffman { 8 } else { 6 });
    set32(&mut header, 108, 2);
    set32(&mut header, 128, 64);
    header.extend(b"EXTH");
    header.extend([0; 8]);
    set32(&mut header, 252, 2 + offsets.len() as u32);
    for (k, v) in [(503u32, &b"Atlas"[..]), (100, b"Alex")] {
        header.extend(k.to_be_bytes());
        header.extend(((v.len() + 8) as u32).to_be_bytes());
        header.extend(v);
    }
    for &(tag, offset) in offsets {
        header.extend(tag.to_be_bytes());
        header.extend(12u32.to_be_bytes());
        header.extend(offset.to_be_bytes());
    }
    let len = header.len() as u32 - 244;
    set32(&mut header, 248, len);
    let mut image = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(32, 48).write_to(&mut image, image::ImageFormat::Png)?;
    let html = b"<p>Sample</p>";
    set32(&mut header, 4, html.len() as u32);
    let mut records = vec![header, html.to_vec(), image.into_inner()];
    if corrupt {
        records[2] = b"not an image".to_vec();
    }
    if huffman {
        set32(&mut records[0], 112, 3);
        set32(&mut records[0], 116, 2);
        records[1] = vec![0];
        let mut h = vec![0u8; 1304];
        h[..4].copy_from_slice(b"HUFF");
        set32(&mut h, 4, 24);
        set32(&mut h, 8, 24);
        set32(&mut h, 12, 1048);
        for i in 0..256 {
            set32(&mut h, 24 + 4 * i, 0x88 + ((i as u32) << 8));
        }
        let mut d = vec![0u8; 18];
        d[..4].copy_from_slice(b"CDIC");
        set32(&mut d, 4, 16);
        set32(&mut d, 8, 1);
        set32(&mut d, 12, 1);
        d[17] = 2;
        d.extend((0x8000 | html.len() as u16).to_be_bytes());
        d.extend(html);
        records.extend([h, d]);
    } else {
        let mut thumb = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(32, 16).write_to(&mut thumb, image::ImageFormat::Jpeg)?;
        records.push(thumb.into_inner());
    }
    let mut out = vec![0; 78 + records.len() * 8];
    out[60..68].copy_from_slice(b"BOOKMOBI");
    out[77] = records.len() as u8;
    for (i, r) in records.into_iter().enumerate() {
        let pos = out.len() as u32;
        set32(&mut out, 78 + i * 8, pos);
        out.extend(r);
    }
    Ok(out)
}
#[test]
fn cover_beats_thumb_and_invalid_offsets_are_optional() -> Result<()> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    for (offset, thumb, corrupt, expected_height) in [
        (0, 1, false, Some(360)),
        (u32::MAX, 1, false, Some(120)),
        (2, 1, false, Some(120)),
        (0, 1, true, Some(120)),
        (u32::MAX, u32::MAX, false, None),
        (0, 50, true, None),
    ] {
        let file = t.path().join("sample.azw3");
        std::fs::write(
            &file,
            kindle(false, &[(202, thumb), (201, offset)], corrupt)?,
        )?;
        let id = import(&mut p, &file, Mode::Copy)?;
        let cover = p.dir.join(format!("covers/{id}-240.png"));
        assert_eq!(cover.exists(), expected_height.is_some());
        if let Some(h) = expected_height {
            assert_eq!(image::image_dimensions(cover)?, (240, h));
        }
        assert_eq!(p.search(Some(&id), "Sample")?.len(), 1);
    }
    Ok(())
}
#[test]
fn palm_and_huff_import() -> Result<()> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    for (h, ext) in [(false, "mobi"), (true, "azw3")] {
        let file = t.path().join(format!("sample.{ext}"));
        std::fs::write(&file, palmdb(h)?)?;
        let id = import(&mut p, &file, Mode::Copy)?;
        let book = p.books()?.into_iter().find(|b| b.id == id).unwrap();
        assert_eq!(book.author, "Alex");
        assert_eq!(book.title, "Atlas");
        assert!(book.cover_url.is_some());
        assert_eq!(p.search(Some(&id), "Sample")?.len(), 1);
    }
    Ok(())
}

fn uncompressed(records: &[&[u8]], encoding: u32, encrypted: bool) -> Vec<u8> {
    let count = records.len() + 1;
    let mut file = vec![0; 78 + count * 8];
    file[60..68].copy_from_slice(b"BOOKMOBI");
    file[77] = count as u8;
    let mut header = vec![0; 244];
    header[1] = 1;
    header[9] = records.len() as u8;
    header[13] = u8::from(encrypted);
    header[16..20].copy_from_slice(b"MOBI");
    set32(&mut header, 20, 228);
    set32(&mut header, 28, encoding);
    set32(&mut header, 4, records.iter().map(|r| r.len() as u32).sum());
    for (i, data) in std::iter::once(header.as_slice())
        .chain(records.iter().copied())
        .enumerate()
    {
        let offset = file.len() as u32;
        set32(&mut file, 78 + 8 * i, offset);
        file.extend_from_slice(data);
    }
    file.extend_from_slice(&[0; 8]);
    file
}

#[test]
fn image_only_kindle_books_reopen_referenced_records_without_exth() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let mut first = Cursor::new(Vec::new());
    let mut last = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(16, 24).write_to(&mut first, image::ImageFormat::Png)?;
    image::DynamicImage::new_rgb8(20, 30).write_to(&mut last, image::ImageFormat::Jpeg)?;
    let make_book = |body: &[u8], encrypted: bool| {
        let records: [&[u8]; 4] = [body, first.get_ref(), b"not an image", last.get_ref()];
        let mut file = uncompressed(&records, 65001, encrypted);
        file.truncate(file.len() - 8);
        let header = 78 + 8 * (1 + records.len());
        file[header + 9] = 1;
        set32(&mut file, header + 4, body.len() as u32);
        set32(&mut file, header + 108, 2);
        file
    };
    for ext in ["mobi", "azw3"] {
        let path = root.path().join(format!("pages.{ext}"));
        let body = format!(
            "<html><head><title>{ext}</title></head><body>
            <img recindex='0'><img recindex='999999999999999999999'><img recindex='99'>
            <img recindex='2'><IMG RECINDEX='00003'/><mbp:pagebreak/><img recindex=1>
            </body></html>"
        );
        std::fs::write(&path, make_book(body.as_bytes(), false))?;
        let id = import(&mut p, &path, Mode::Link)?;
        let book = p.books()?.into_iter().find(|b| b.id == id).unwrap();
        assert_eq!(book.format, ext.to_ascii_uppercase());
        assert_eq!(book.total_chapters, 2);
        assert!(book.cover_url.is_some());
        let keys =
            p.db.prepare(
                "SELECT href FROM spine_items WHERE book_id=? AND kind='comic_page'
             AND paragraphs_json='[]' ORDER BY ordinal",
            )?
            .query_map([&id], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(keys.len(), 2);
        let mut file = std::fs::File::open(&path)?;
        assert_eq!(
            &ps_importer::read_mobi_image(&mut file, &keys[0])?,
            last.get_ref()
        );
        assert_eq!(
            &ps_importer::read_mobi_image(&mut file, &keys[1])?,
            first.get_ref()
        );
        for invalid in [
            "",
            "mobi-image:1",
            "mobi-image:3",
            "mobi-image:99",
            "page.png",
        ] {
            assert!(ps_importer::read_mobi_image(&mut file, invalid).is_err());
        }
        drop(file);
        std::fs::write(&path, make_book(body.as_bytes(), true))?;
        assert!(ps_importer::read_mobi_image(&mut std::fs::File::open(&path)?, &keys[0]).is_err());
    }
    let path = root.path().join("mixed.mobi");
    std::fs::write(
        &path,
        make_book(b"<img recindex='1'><p>Text only</p>", false),
    )?;
    let id = import(&mut p, &path, Mode::Copy)?;
    assert_eq!(
        p.db.query_row(
            "SELECT group_concat(kind) FROM spine_items WHERE book_id=?",
            [&id],
            |r| r.get::<_, String>(0),
        )?,
        "chapter"
    );
    std::fs::write(&path, make_book(b"<img recindex='2'>", false))?;
    assert!(import(&mut p, &path, Mode::Link).is_err());
    // Image-only markup can run past a decode window without a closing block.
    let split = format!("{}<img recindex=1/>", " ".repeat(1024 * 1024 - 9));
    std::fs::write(&path, make_book(split.as_bytes(), false))?;
    let id = import(&mut p, &path, Mode::Link)?;
    let kind: String =
        p.db.query_row("SELECT kind FROM spine_items WHERE book_id=?", [&id], |r| {
            r.get(0)
        })?;
    assert_eq!(kind, "comic_page");
    Ok(())
}

#[test]
fn kindle_headings_pagebreaks_and_inline_text() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("renamed.txt");
    let html = "<h1>First</h1><p>你好<em>世界</em>！</p><p>Two<br>Three</p><script>bad()</script><mbp:pagebreak/><div>Four &amp; five</div><h2>Last</h2><li>六</li>";
    let (a, b) = html.as_bytes().split_at(html.find('你').unwrap() + 1);
    std::fs::write(&path, uncompressed(&[a, b], 65001, false))?;
    let id = import(&mut p, &path, Mode::Link)?;
    let mut query = p.db.prepare(
        "SELECT title,paragraphs_json FROM spine_items WHERE book_id=? ORDER BY ordinal",
    )?;
    let mut rows = query.query([&id])?;
    for (title, lines) in [
        ("First", vec!["First", "你好世界！", "Two", "Three"]),
        ("Four & five", vec!["Four & five"]),
        ("Last", vec!["Last", "六"]),
    ] {
        let row = rows.next()?.unwrap();
        assert_eq!(row.get::<_, String>(0)?, title);
        assert_eq!(
            serde_json::from_str::<Vec<String>>(&row.get::<_, String>(1)?)?,
            lines
        );
    }
    assert!(rows.next()?.is_none());
    Ok(())
}

#[test]
fn kindle_long_run_splits_at_unicode_boundaries() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("long.mobi");
    let text = "文".repeat(25_000);
    std::fs::write(&path, uncompressed(&[text.as_bytes()], 65001, false))?;
    let book = import(&mut p, &path, Mode::Copy)?;
    let lines =
        p.db.prepare("SELECT body FROM chapter_fts WHERE book_id=? ORDER BY ordinal")?
            .query_map([book], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
    assert_eq!(lines.len(), 2);
    assert!(lines.iter().all(|line| line.len() <= 64 * 1024));
    assert_eq!(lines.concat(), text);
    Ok(())
}

#[test]
fn short_text_length_keeps_multibyte_content_before_padding() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("padding.mobi");
    let html = "<p>第一段</p><p>第二段</p>";
    let mut bytes = uncompressed(&[html.as_bytes()], 65001, false);
    let header = u32::from_be_bytes(bytes[78..82].try_into()?) as usize;
    set32(&mut bytes, header + 4, html.chars().count() as u32);
    std::fs::write(&path, bytes)?;
    let book = import(&mut p, &path, Mode::Link)?;
    let lines: String = p.db.query_row(
        "SELECT paragraphs_json FROM spine_items WHERE book_id=?",
        [&book],
        |r| r.get(0),
    )?;
    assert_eq!(
        serde_json::from_str::<Vec<String>>(&lines)?,
        ["第一段", "第二段"]
    );
    Ok(())
}

#[test]
fn kindle_legacy_encodings_and_drm() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("legacy.azw3");
    for (id, enc, text) in [
        (1252, encoding_rs::WINDOWS_1252, "Café — tea"),
        (0, encoding_rs::GB18030, "第一章 中文"),
    ] {
        let bytes = enc.encode(text).0;
        std::fs::write(&path, uncompressed(&[&bytes], id, false))?;
        let book = import(&mut p, &path, Mode::Copy)?;
        let line: String = p.db.query_row(
            "SELECT body FROM chapter_fts WHERE book_id=?",
            [&book],
            |r| r.get(0),
        )?;
        assert_eq!(line, text);
    }
    std::fs::write(&path, uncompressed(&[b"text"], 65001, true))?;
    assert_eq!(
        import(&mut p, &path, Mode::Link).unwrap_err().to_string(),
        "import_drm_protected"
    );
    Ok(())
}
