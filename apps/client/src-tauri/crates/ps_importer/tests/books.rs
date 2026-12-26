use anyhow::Result;
use ps_db::Partition;
use ps_importer::{Mode, import, scan};
use std::{
    fs,
    io::{Cursor, Write},
};
use zip::{ZipWriter, write::SimpleFileOptions};

fn pack(entries: &[(&str, &[u8])]) -> Result<Vec<u8>> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, body) in entries {
        zip.start_file(*name, SimpleFileOptions::default())?;
        zip.write_all(body)?;
    }
    Ok(zip.finish()?.into_inner())
}
fn png() -> Result<Vec<u8>> {
    picture(40, 60, image::ImageFormat::Png)
}
fn picture(w: u32, h: u32, format: image::ImageFormat) -> Result<Vec<u8>> {
    let mut out = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(w, h).write_to(&mut out, format)?;
    Ok(out.into_inner())
}

fn assert_cover(p: &Partition, id: &str, width: u32, height: u32) -> Result<()> {
    let book = p.books()?.into_iter().find(|b| b.id == id).unwrap();
    assert!(book.cover_url.is_some());
    for w in [240, 480] {
        let h = (w * height + width / 2) / width;
        let path = p.dir.join(format!("covers/{id}-{w}.png"));
        assert_eq!(image::image_dimensions(&path)?, (w, h));
        let stored: (u32, u32) = p.db.query_row(
            "SELECT width,height FROM cover_variants WHERE book_id=? AND width=?",
            rusqlite::params![id, w],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        assert_eq!(stored, (w, h));
        let ratio = f64::from(stored.0) / f64::from(stored.1);
        assert!((ratio - f64::from(width) / f64::from(height)).abs() < 0.02);
    }
    Ok(())
}

#[test]
fn unusual_image_headers_and_orientation() -> Result<()> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    let path = t.path().join("image.cbz");

    // Minimal 32x8 Adobe CMYK JPEG. Each of the four MCUs is a single
    // all-zero block per channel, with one-bit DC and end-of-block codes.
    let mut cmyk = b"\xff\xd8\xff\xee\0\x0eAdobe\0\x64\0\0\0\0\0".to_vec();
    cmyk.extend(b"\xff\xdb\0\x43\0");
    cmyk.extend([1; 64]);
    cmyk.extend(b"\xff\xc0\0\x14\x08\0\x08\0\x20\x04C\x11\0M\x11\0Y\x11\0K\x11\0");
    cmyk.extend(b"\xff\xc4\0\x26");
    for table in [0, 0x10] {
        cmyk.extend([table, 1]);
        cmyk.extend([0; 16]);
    }
    cmyk.extend(b"\xff\xda\0\x0e\x04C\0M\0Y\0K\0\0\x3f\0\0\0\0\0\xff\xd9");

    let mut rotated = picture(60, 40, image::ImageFormat::Jpeg)?;
    // EXIF orientation 6 (90 degrees clockwise).
    rotated.splice(2..2, *b"\xff\xe1\0\x22Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0");
    let mut png16 = Cursor::new(Vec::new());
    image::DynamicImage::new_rgba16(60, 60).write_to(&mut png16, image::ImageFormat::Png)?;
    for (name, data, w, h) in [
        ("page.jpg", cmyk, 32, 8),
        ("page.jpeg", rotated, 40, 60),
        ("page.png", png16.into_inner(), 60, 60),
    ] {
        fs::write(&path, pack(&[(name, &data)])?)?;
        let id = import(&mut p, &path, Mode::Copy)?;
        assert_cover(&p, &id, w, h)?;
    }
    Ok(())
}

#[test]
fn guide_can_point_outside_spine_to_svg_cover_page() -> Result<()> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    let path = t.path().join("guide.epub");
    fs::write(&path, pack(&[
        ("META-INF/container.xml", b"<container><rootfile full-path='book.opf'/></container>"),
        ("book.opf", br#"<package><manifest><item id='s' href='start.xhtml'/></manifest>
            <spine><itemref idref='s'/></spine>
            <guide><reference type="cover" href="Text\cover.xhtml#title"/></guide></package>"#),
        ("start.xhtml", b"<html><body><img src='small.png'/></body></html>"),
        ("small.png", &png()?),
        ("Text/cover.xhtml", br#"<html><body><svg><image xlink:href="../Images/cover.png"/></svg></body></html>"#),
        ("Images/cover.png", &picture(40, 40, image::ImageFormat::Png)?),
    ])?)?;
    let id = import(&mut p, &path, Mode::Link)?;
    assert_cover(&p, &id, 40, 40)
}

#[test]
fn epub_cover_priority_and_relative_urls() -> Result<()> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    let decoy = png()?;
    let wide = picture(37, 13, image::ImageFormat::WebP)?;
    let src = "../images/%E5%B0%81%E9%9D%A2%20A.webp?rev=1#page";
    let path = t.path().join("covers.epub");
    for (metadata, props, guide, first, second) in [
        (
            "<meta name='cover' content='other'/>",
            "svg cover-image scripted",
            "",
            "<img src='../first.png'/>",
            "",
        ),
        (
            "<meta content='art' name='cover'/>",
            "",
            "",
            "<img src='../first.png'/>",
            "",
        ),
        (
            "<meta content='Images/封面%20A.webp' name='cover'/>",
            "",
            "",
            "<img src='../first.png'/>",
            "",
        ),
        (
            "",
            "",
            "<guide><reference type='cover' href='Text/b.xhtml#title'/></guide>",
            "<img src='../first.png'/>",
            "<img src='URL'/>",
        ),
        (
            "",
            "",
            "",
            "<svg xmlns:xlink='http://www.w3.org/1999/xlink'><image xlink:href='URL'/></svg>",
            "",
        ),
        ("", "", "", "<svg><image href='URL'/></svg>", ""),
        ("", "", "", "<svg><image xlink:href='URL'/></svg>", ""),
        ("", "", "", "<img src='URL'/>", ""),
        ("", "", "", "<img alt='a > b' src='URL'>", ""),
        ("", "", "", "", "<img src='URL'/>"),
    ] {
        let opf = format!(
            "<package><metadata>{metadata}</metadata><manifest>
            <item id='other' href='first.png' media-type='image/png'/>
            <item id='art' href='Images/封面%20A.webp' properties='{props}' media-type='image/webp'/>
            <item id='a' href='Text/a.xhtml'/><item id='b' href='Text/b.xhtml'/>
            </manifest><spine><itemref idref='a'/><itemref idref='b'/></spine>{guide}</package>"
        );
        let page = |body: &str| format!("<html><body>{}</body></html>", body.replace("URL", src));
        fs::write(
            &path,
            pack(&[
                (
                    "META-INF/container.xml",
                    b"<container><rootfile full-path='o/book.opf'/></container>",
                ),
                ("O/book.opf", opf.as_bytes()),
                ("O/first.png", &decoy),
                (r"O\Images\封面 A.WEBP", &wide),
                ("O/Text/a.xhtml", page(first).as_bytes()),
                ("O/Text/b.xhtml", page(second).as_bytes()),
            ])?,
        )?;
        let id = import(&mut p, &path, Mode::Copy)?;
        assert_cover(&p, &id, 37, 13)?;
    }
    Ok(())
}

#[test]
fn epub_skips_broken_covers_and_uses_manifest_then_archive() -> Result<()> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    let path = t.path().join("fallback.epub");
    for (id, name, shape) in [
        ("BookCover", "art.gif", (10, 10)),
        ("art", "FCOVER.gif", (10, 10)),
        ("art", "last.gif", (40, 60)),
    ] {
        let opf = format!("<package><metadata><meta name='cover' content='bad'/></metadata>
            <manifest><item id='a' href='a.xhtml'/><item id='missing' properties='cover-image' href='oops.jpg'/>
            <item id='bad' href='bad.jpg'/><item id='{id}' media-type='image/gif' href='{name}'/></manifest>
            <spine><itemref idref='a'/></spine></package>");
        fs::write(
            &path,
            pack(&[
                (
                    "META-INF/container.xml",
                    b"<container><rootfile full-path='book.opf'/></container>",
                ),
                ("book.opf", opf.as_bytes()),
                ("a.xhtml", b"<html><body>hello</body></html>"),
                ("bad.jpg", b"\xff\xd8\xff"),
                ("first.png", &png()?),
                (name, &picture(10, 10, image::ImageFormat::Gif)?),
            ])?,
        )?;
        let book = import(&mut p, &path, Mode::Link)?;
        assert_cover(&p, &book, shape.0, shape.1)?;
    }
    Ok(())
}

#[test]
fn comic_pages_ignore_resource_forks_before_natural_sort() -> Result<()> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    for ext in ["cbz", "zip"] {
        let path = t.path().join(format!("comic.{ext}"));
        fs::write(
            &path,
            pack(&[
                ("__MACOSX/._001.png", b"junk"),
                ("__MACOSX/001.png", b"junk"),
                ("._001.png", b"junk"),
                ("nested/.cache/0.jpg", b"junk"),
                ("10.png", &png()?),
                ("2.png", &png()?),
                ("001.png", &picture(9, 9, image::ImageFormat::Png)?),
                ("marker", ext.as_bytes()),
            ])?,
        )?;
        let id = import(&mut p, &path, Mode::Link)?;
        assert_cover(&p, &id, 9, 9)?;
        let pages =
            p.db.prepare("SELECT href FROM spine_items WHERE book_id=? ORDER BY ordinal")?
                .query_map([&id], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(pages, ["001.png", "2.png", "10.png"]);
    }
    Ok(())
}
#[test]
fn illustrated_books() -> Result<()> {
    let root = tempfile::tempdir()?;
    let d = root.path();
    let mut p = Partition::open(&d.join("personal"), "device")?;
    let image = png()?;
    for fixed in [true, false] {
        let spec = if fixed {
            "<meta property='rendition:layout'>pre-paginated</meta><meta name='cover' content='img'/>"
        } else {
            ""
        };
        let prop = if fixed {
            ""
        } else {
            "properties='cover-image'"
        };
        let opf = format!(
            "<package xmlns:dc='http://purl.org/dc/elements/1.1/'><metadata><dc:title>Paper</dc:title><dc:creator>Alice</dc:creator><dc:identifier>urn:isbn:1234567890</dc:identifier><dc:publisher>P</dc:publisher><dc:description>D</dc:description><dc:language>en</dc:language>{spec}</metadata><manifest><item id='img' href='c.png' {prop}/><item id='a' href='1.xhtml'/><item id='b' href='2.xhtml'/></manifest><spine><itemref idref='a'/><itemref idref='b'/></spine></package>"
        );
        let bytes = pack(&[
            ("mimetype", b"application/epub+zip"),
            (
                "META-INF/container.xml",
                b"<container><rootfiles><rootfile full-path='O/book.opf'/></rootfiles></container>",
            ),
            ("O/book.opf", opf.as_bytes()),
            ("O/c.png", &image),
            (
                "O/1.xhtml",
                b"<html><body><p>forest<img src='c.png'/>after</p></body></html>",
            ),
            ("O/2.xhtml", b"<html><body><p>ocean</p></body></html>"),
        ])?;
        let path = d.join("a.epub");
        fs::write(&path, bytes)?;
        let id = import(&mut p, &path, Mode::Copy)?;
        let book = p.books()?.into_iter().find(|b| b.id == id).unwrap();
        let (html,entry):(String,String)=p.db.query_row("SELECT html,i.href FROM spine_items s JOIN spine_images i ON i.spine_id=s.id WHERE s.book_id=?",[&id],|r|Ok((r.get(0)?,r.get(1)?)))?;
        assert_eq!(entry, "O/c.png");
        p.db.execute("DELETE FROM spine_images WHERE spine_id=(SELECT id FROM spine_items WHERE book_id=? AND ordinal=0)",[&id])?;
        p.db.execute("UPDATE spine_items SET html='<p>forest<img>after</p>',content_digest=? WHERE book_id=? AND ordinal=0",rusqlite::params![format!("{:x}",<sha2::Sha256 as sha2::Digest>::digest(b"<body><p>forest<img src='c.png'/>after</p></body>")),id])?;
        ps_importer::repair_epub_images(&p, &id, &mut fs::File::open(&path)?)?;
        assert_eq!(
            p.db.query_row(
                "SELECT html FROM spine_items WHERE book_id=? AND ordinal=0",
                [&id],
                |r| r.get::<_, String>(0)
            )?,
            html
        );
        assert_eq!(p.search(Some(&id), "after")?[0].paragraph_index, 2);
        assert!(html.contains(r#"forest<img src="psimg:0">after"#), "{html}");
        assert_eq!(book.title, "Paper");
        assert_eq!(book.author, "Alice");
        assert_eq!(book.total_chapters, 2);
        assert_eq!(book.format, if fixed { "FIXED_EPUB" } else { "EPUB" });
        for w in [240, 480] {
            assert_eq!(
                image::image_dimensions(p.dir.join(format!("covers/{id}-{w}.png")))?,
                (w, w * 3 / 2)
            );
        }
        assert_eq!(p.search(Some(&id), "ocean")?.len(), 1);
        p.navigate(&id, 1, 0)?;
        p.db.execute(
            "INSERT INTO marks(id,book_id,kind,note,updated_at) VALUES(?1,?1,'note','mine',1)",
            [&id],
        )?;
        assert_eq!(import(&mut p, &path, Mode::Link)?, id);
        assert_eq!(
            p.db.query_row(
                "SELECT count(*) FROM marks JOIN reading_progress USING(book_id) WHERE book_id=?",
                [id],
                |r| r.get::<_, usize>(0)
            )?,
            1
        );
    }
    for ext in ["cbz", "zip"] {
        let path = d.join(format!("pages.{ext}"));
        fs::write(
            &path,
            pack(&[
                ("10.png", b"invalid"),
                ("2.png", &image),
                ("file", ext.as_bytes()),
            ])?,
        )?;
        let id = import(&mut p, &path, Mode::Link)?;
        assert!(p.dir.join(format!("covers/{id}-240.png")).exists());
    }
    for bad in ["../out", "a/../../b", "C:/drive", "a\\..\\b"] {
        let path = d.join("evil.cbz");
        fs::write(&path, pack(&[(bad, b"x"), ("1.png", &image)])?)?;
        assert!(import(&mut p, &path, Mode::Link).is_err());
    }
    Ok(())
}
#[test]
fn encodings_and_scan() -> Result<()> {
    let t = tempfile::tempdir()?;
    let d = t.path();
    let mut p = Partition::open(&d.join("personal"), "device")?;
    let s = "第一章\n你好\n第二章\n再见";
    fs::write(d.join("gb.txt"), encoding_rs::GB18030.encode(s).0)?;
    fs::write(
        d.join("u.txt"),
        format!("\u{feff}{s}")
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>(),
    )?;
    fs::write(d.join("m.md"), "# Hello\nA\n## End\nB")?;
    assert_eq!(scan(&mut p, d)?.len(), 3);
    assert!(scan(&mut p, d)?.is_empty());
    assert!(p.books()?.iter().all(|b| b.total_chapters == 2));
    assert_eq!(p.search(None, "你好")?.len(), 2);
    fs::rename(d.join("m.md"), d.join("m.saved"))?;
    assert!(scan(&mut p, d)?.is_empty());
    assert!(p.books()?.iter().any(|b| b.binding_status == "missing"));
    fs::rename(d.join("m.saved"), d.join("m.md"))?;
    scan(&mut p, d)?;
    assert!(p.books()?.iter().all(|b| b.binding_status == "ready"));
    Ok(())
}

fn chapters(p: &Partition, id: &str) -> Result<Vec<(String, Vec<String>)>> {
    let mut stmt = p.db.prepare(
        "SELECT title,paragraphs_json FROM spine_items WHERE book_id=? ORDER BY ordinal",
    )?;
    let mut rows = stmt.query([id])?;
    let mut result = Vec::new();
    while let Some(r) = rows.next()? {
        result.push((r.get(0)?, serde_json::from_str(&r.get::<_, String>(1)?)?));
    }
    Ok(result)
}

#[test]
fn gbk_novel_keeps_preface_and_splits_headings() -> Result<()> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    let file = t.path().join("novel.txt");
    let titles = [
        "第一章 春",
        "第二回",
        "第３卷",
        "第 4 节",
        "第五幕",
        "第六部",
        "序章",
        "楔子",
        "尾声",
        "番外一",
        "Chapter 11",
        "# Heading",
    ];
    let mut text = String::from("献给读者\r\n写在故事之前。\r\n");
    for title in titles {
        text.push_str(&format!("　{title}\r\n正文。\r\n"));
    }
    let (bytes, _, errors) = encoding_rs::GBK.encode(&text);
    assert!(!errors);
    fs::write(&file, bytes)?;
    let id = import(&mut p, &file, Mode::Link)?;
    let rows = chapters(&p, &id)?;
    assert_eq!(rows[0].1, ["献给读者", "写在故事之前。"]);
    assert_eq!(rows.len(), titles.len() + 1);
    for ((title, lines), expected) in rows[1..].iter().zip(titles) {
        assert_eq!(title, expected.trim_start_matches("# "));
        assert_eq!(lines, &[expected, "正文。"]);
    }
    Ok(())
}

#[test]
fn east_asian_text_and_boms_preserve_exact_characters() -> Result<()> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    let file = t.path().join("novel.bin");
    let mut check = |bytes: &[u8], text: &str| -> Result<()> {
        fs::write(&file, bytes)?;
        let id = import(&mut p, &file, Mode::Copy)?;
        let rows = chapters(&p, &id)?;
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].0, "第一章");
        assert_eq!(
            rows.into_iter()
                .flat_map(|(_, lines)| lines)
                .collect::<Vec<_>>()
                .join("\n"),
            text
        );
        Ok(())
    };
    for (enc, text) in [
        (
            encoding_rs::BIG5,
            "第一章\n這裡是繁體中文的故事。\n第二章\n再見",
        ),
        (
            encoding_rs::SHIFT_JIS,
            "第一章\n今日はいい天気ですね。\n第二章\nさようなら",
        ),
        (encoding_rs::GB18030, "第一章\n春天𠀀\n第二章\n再见"),
    ] {
        let (bytes, _, errors) = enc.encode(text);
        assert!(!errors);
        check(&bytes, text)?;
    }
    let text = "第一章\n早安\n第二章\n晚安";
    let bom = format!("\u{feff}{text}");
    check(bom.as_bytes(), text)?;
    for order in [u16::to_le_bytes, u16::to_be_bytes] {
        check(
            &bom.encode_utf16().flat_map(order).collect::<Vec<_>>(),
            text,
        )?;
    }
    Ok(())
}

#[test]
fn mixed_scan_reports_basenames_and_watch_is_explicit() -> Result<()> {
    let t = tempfile::tempdir()?;
    let path = t.path();
    let mut p = Partition::open(&path.join("private"), "device")?;
    fs::write(path.join("甲.txt"), "Chapter 1\nfirst book")?;
    fs::write(path.join("坏书.epub"), b"PK\x03\x04\0\0")?;
    fs::write(path.join("乙.txt"), "Chapter 1\nsecond book")?;
    let result = ps_importer::scan_report(&mut p, path, false)?;
    assert_eq!(result.imported.len(), 2);
    assert!(result.changed);
    assert_eq!(result.failures.len(), 1);
    assert_eq!(result.failures[0].0, "坏书.epub");
    assert_eq!(
        p.db.query_row("SELECT count(*) FROM watch_roots", [], |r| r
            .get::<_, usize>(0))?,
        0
    );
    let next = ps_importer::scan_report(&mut p, path, true)?;
    assert!(!next.changed);
    assert_eq!(next.failures.len(), 1);
    drop(p);
    let p = Partition::open(&path.join("private"), "device")?;
    assert_eq!(p.books()?.len(), 2);
    assert_eq!(
        p.db.query_row("SELECT count(*) FROM watch_roots", [], |r| r
            .get::<_, usize>(0))?,
        1
    );
    Ok(())
}
