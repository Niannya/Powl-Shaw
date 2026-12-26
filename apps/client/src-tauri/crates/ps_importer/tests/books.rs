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
fn image_limits_apply_to_first_and_later_pages() -> Result<()> {
    use ps_reader_host::{MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS, image_pixels};
    assert_eq!(image_pixels(5000, 5000)?, MAX_IMAGE_PIXELS);
    assert!(image_pixels(5000, 5001).is_err());
    assert!(image_pixels(0, 1).is_err());
    assert!(image_pixels(1, MAX_IMAGE_DIMENSION + 1).is_err());
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("limits.cbz");
    let mut too_large = Cursor::new(Vec::new());
    image::DynamicImage::new_luma8(5000, 5001).write_to(&mut too_large, image::ImageFormat::Png)?;
    let too_large = too_large.into_inner();
    fs::write(&path, pack(&[("page.png", &too_large)])?)?;
    assert!(import(&mut p, &path, Mode::Link).is_err());
    let wide = picture(16_384, 1, image::ImageFormat::Png)?;
    fs::write(
        &path,
        pack(&[("1.png", &wide), ("2.png", &too_large), ("3.png", &png()?)])?,
    )?;
    let id = import(&mut p, &path, Mode::Link)?;
    let rows = chapters(&p, &id)?;
    assert_eq!(
        rows.iter().map(|r| r.0.as_str()).collect::<Vec<_>>(),
        ["1.png", "3.png"]
    );
    Ok(())
}

#[test]
fn image_validation_agrees_on_formats_truncation_and_mime_mismatches() -> Result<()> {
    use ps_reader_host::{ReaderHost, Resource, validate_image};
    use std::collections::HashMap;
    let host = ReaderHost::default();
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("pages.cbz");
    for (format, mime) in [
        (image::ImageFormat::Jpeg, "image/jpeg"),
        (image::ImageFormat::Png, "image/png"),
        (image::ImageFormat::Gif, "image/gif"),
        (image::ImageFormat::WebP, "image/webp"),
    ] {
        let bytes = picture(3, 2, format)?;
        let info = validate_image(&bytes)?;
        assert_eq!(
            (info.mime, info.width, info.height, info.frames),
            (mime, 3, 2, 1)
        );
        let truncated = &bytes[..bytes.len() - 1];
        assert!(validate_image(truncated).is_err());
        let resource = Resource {
            mime: mime.into(),
            bytes: bytes.clone(),
        };
        let session = host.open("book", HashMap::from([("page".into(), resource)]))?;
        host.close(&session);
        let bad = Resource {
            mime: mime.into(),
            bytes: truncated.to_vec(),
        };
        assert!(
            host.open("book", HashMap::from([("page".into(), bad)]))
                .is_err()
        );
        fs::write(
            &path,
            pack(&[("1.png", &png()?), ("2.png", truncated), ("3.png", &bytes)])?,
        )?;
        let id = import(&mut p, &path, Mode::Copy)?;
        let rows = chapters(&p, &id)?;
        assert_eq!(
            rows.iter().map(|r| r.0.as_str()).collect::<Vec<_>>(),
            ["1.png", "3.png"]
        );
    }
    let wrong = Resource {
        mime: "image/jpeg".into(),
        bytes: png()?,
    };
    assert!(
        host.open("book", HashMap::from([("page".into(), wrong)]))
            .is_err()
    );
    Ok(())
}

#[test]
fn animation_budgets_apply_to_the_entire_image() -> Result<()> {
    use ps_reader_host::{MAX_IMAGE_FRAMES, validate_image};
    // Each 1x1 frame composites onto the entire logical screen.
    let gif = |width: u16, height: u16, frames: u32| {
        let mut bytes = b"GIF89a".to_vec();
        bytes.extend(width.to_le_bytes());
        bytes.extend(height.to_le_bytes());
        bytes.extend(b"\x80\0\0\0\0\0\xff\xff\xff");
        for _ in 0..frames {
            bytes.extend(b"\x2c\0\0\0\0\x01\0\x01\0\0\x02\x02\x44\x01\0");
        }
        bytes.push(0x3b);
        bytes
    };
    assert_eq!(validate_image(&gif(5000, 2500, 2))?.frames, 2);
    assert!(validate_image(&gif(5000, 2501, 2)).is_err());
    assert!(validate_image(&gif(1, 1, MAX_IMAGE_FRAMES)).is_ok());
    assert!(validate_image(&gif(1, 1, MAX_IMAGE_FRAMES + 1)).is_err());
    let mut apng = png()?;
    apng.splice(33..33, *b"\0\0\0\x08acTL\0\0\0\x02\0\0\0\0\0\0\0\0");
    assert!(validate_image(&apng).is_err());
    let mut webp = picture(2, 2, image::ImageFormat::WebP)?;
    webp.extend(b"ANIM\x06\0\0\0\0\0\0\0\0\0");
    let len = (webp.len() as u32 - 8).to_le_bytes();
    webp[4..8].copy_from_slice(&len);
    assert!(validate_image(&webp).is_err());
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
fn comic_directory_aliases_skip_broken_front_page_but_reject_symlinks() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("comic.cbz");
    for symlink in [false, true] {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let opts = SimpleFileOptions::default();
        zip.add_directory("./Pages/", opts)?;
        zip.add_directory("Pages/", opts)?;
        zip.start_file("Pages/1.png", opts)?;
        zip.write_all(b"broken")?;
        zip.start_file("./Pages/2.png", opts)?;
        zip.write_all(&png()?)?;
        if symlink {
            zip.add_symlink("./Pages/3.png", "2.png", opts)?;
        }
        fs::write(&path, zip.finish()?.into_inner())?;
        let result = import(&mut p, &path, Mode::Link);
        if symlink {
            assert!(result.unwrap_err().to_string().contains("unsafe zip entry"));
        } else {
            let rows = chapters(&p, &result?)?;
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].0, "./Pages/2.png");
        }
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
    for bad in [
        "../out",
        "a/../../b",
        "C:/drive",
        "a\\..\\b",
        "./../out",
        ".//abs",
        "./C:/drive",
    ] {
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
fn epub_uses_remaining_rootfiles_then_top_level_opf() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("renamed.zip");
    let package = b"<package><manifest><item id='c' href='page.xhtml'/></manifest>
        <spine><itemref idref='c'/></spine></package>";
    let container = b"<container><rootfiles><rootfile full-path='missing.opf'/>
        <rootfile full-path='bad.opf'/><rootfile full-path='blank.opf'/>
        <rootfile full-path='O/real.opf'/></rootfiles></container>";
    fs::write(
        &path,
        pack(&[
            ("META-INF/container.xml", container),
            ("bad.opf", b"<broken"),
            ("blank.opf", b"<package/>"),
            ("book.opf", package),
            ("page.xhtml", b"<body>Fallback</body>"),
            ("O/real.opf", package),
            ("O/page.xhtml", b"<body>Selected</body>"),
        ])?,
    )?;
    let id = import(&mut p, &path, Mode::Link)?;
    assert_eq!(chapters(&p, &id)?[0].1, ["Selected"]);
    for broken in [
        None,
        Some("<container"),
        Some("<container><rootfile full-path='gone.opf'/></container>"),
    ] {
        let mut files: Vec<(&str, &[u8])> = vec![
            ("./Book.OPF", package),
            ("page.xhtml", b"<body>Fallback</body>"),
            ("unused.png", b"invalid"),
        ];
        if let Some(xml) = broken {
            files.push(("META-INF/container.xml", xml.as_bytes()));
        }
        fs::write(&path, pack(&files)?)?;
        let id = import(&mut p, &path, Mode::Link)?;
        assert_eq!(
            p.books()?.into_iter().find(|b| b.id == id).unwrap().format,
            "EPUB"
        );
        assert_eq!(chapters(&p, &id)?[0].1, ["Fallback"]);
    }
    Ok(())
}

#[test]
fn extensionless_epub_rasters_require_a_matching_manifest_signature() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("pictures.epub");
    let opf = b"<package><manifest>
        <item id='wrong' href='wrong' properties='cover-image' media-type='image/jpeg'/>
        <item id='cover' href='front' properties='cover-image' media-type='image/webp'/>
        <item id='photo' href='photo' media-type='image/jpeg'/>
        <item id='icon' href='icon' media-type='image/png'/>
        <item id='strip' href='strip' media-type='image/gif'/>
        <item id='a' href='a.xhtml'/><item id='b' href='b.svg' media-type='image/svg+xml'/>
        <item id='unlisted' href='unlisted.xhtml'/>
        </manifest><spine><itemref idref='photo'/><itemref idref='a'/>
        <itemref idref='b'/><itemref idref='wrong'/><itemref idref='unlisted'/></spine></package>";
    let body = b"<body>Before<img src='icon'/><img src='unknown'/><img src='wrong'/>After</body>";
    fs::write(&path, pack(&[
        ("META-INF/container.xml", b"<container><rootfile full-path='empty.opf'/></container>"),
        ("empty.opf", b"<package/>"),
        ("book.opf", opf),
        ("front", &picture(37, 13, image::ImageFormat::WebP)?),
        ("photo", &picture(16, 16, image::ImageFormat::Jpeg)?),
        ("icon", &png()?),
        ("strip", &picture(6, 8, image::ImageFormat::Gif)?),
        ("wrong", &png()?),
        ("unknown", &png()?),
        ("a.xhtml", body),
        ("b.svg", b"<svg xmlns:xlink='http://www.w3.org/1999/xlink'><image xlink:href='strip'/></svg>"),
        ("unlisted.xhtml", b"<body><img src='unknown'/></body>"),
    ])?)?;
    let id = import(&mut p, &path, Mode::Copy)?;
    assert_cover(&p, &id, 37, 13)?;
    let rows = chapters(&p, &id)?;
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].0, "photo");
    assert!(rows[0].1.is_empty());
    assert_eq!(rows[1].1, ["Before", "", "After"]);
    assert_eq!(rows[2].1, [""]);
    // Simulate an older cache with a lost illustration binding.
    p.db.execute("DELETE FROM spine_images WHERE href='icon'", [])?;
    p.db.execute(
        "UPDATE spine_items SET html='Before<img>After',content_digest=? WHERE book_id=? AND ordinal=1",
        rusqlite::params![format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(body)), id],
    )?;
    ps_importer::repair_epub_images(&p, &id, &mut fs::File::open(&path)?)?;
    let refs =
        p.db.prepare(
            "SELECT i.href FROM spine_images i JOIN spine_items s ON i.spine_id=s.id
         WHERE s.book_id=? ORDER BY s.ordinal,i.ordinal",
        )?
        .query_map([&id], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    assert_eq!(refs, ["icon", "strip"]);
    Ok(())
}

#[test]
fn epub_repeated_illustrations_preserve_reader_fts_and_note_positions() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("repeated.epub");
    let opf = br#"<package><manifest>
        <item id="main" href="main.xhtml" media-type="application/xhtml+xml"/>
        <item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/>
        <item id="a" href="a.png" media-type="image/png"/>
        <item id="b" href="b.png" media-type="image/png"/>
        </manifest><spine><itemref idref="main"/></spine></package>"#;
    let main = r#"<html><body><p>Start<img src="a.png"/>中<a role="doc-noteref" href="notes.xhtml#fn1">1</a><img src="b.png"/>next<img src="a.png"/>𠮷<a role="doc-noteref" href="notes.xhtml#fn2">2</a><a href="https://outside.invalid/">end</a><img src="psimg:0"/><img src="https://outside.invalid/x.png"/></p></body></html>"#;
    let notes =
        br#"<html><body><aside id="fn1">First</aside><aside id="fn2">Second</aside></body></html>"#;
    fs::write(
        &path,
        pack(&[
            ("book.opf", opf),
            ("main.xhtml", main.as_bytes()),
            ("notes.xhtml", notes),
            ("a.png", &png()?),
            ("b.png", &picture(2, 3, image::ImageFormat::Png)?),
        ])?,
    )?;
    let id = import(&mut p, &path, Mode::Copy)?;
    let html: String = p.db.query_row(
        "SELECT html FROM spine_items WHERE book_id=? AND ordinal=0",
        [&id],
        |r| r.get(0),
    )?;
    assert!(!html.contains("href=") && !html.contains("outside.invalid"));
    // Reproduce the old second pass, which lost sources but kept both bindings.
    let stripped = ps_reader_host::sanitize_images(&html, |_| None);
    assert!(!stripped.contains("psimg:"));
    let digest = format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(&stripped));
    p.db.execute(
        "UPDATE spine_items SET html=?,content_digest=? WHERE book_id=? AND ordinal=0",
        rusqlite::params![stripped, digest, id],
    )?;
    let mut source = fs::File::open(&path)?;
    ps_importer::repair_epub_images(&p, &id, &mut source)?;
    let repaired: String = p.db.query_row(
        "SELECT html FROM spine_items WHERE book_id=? AND ordinal=0",
        [&id],
        |r| r.get(0),
    )?;
    assert!(repaired == html);
    let slots = ps_reader_host::illustrated_lines(&html);
    let bindings =
        p.db.prepare(
            "SELECT i.href FROM spine_images i JOIN spine_items s ON i.spine_id=s.id
         WHERE s.book_id=? AND s.ordinal=0 ORDER BY i.ordinal",
        )?
        .query_map([&id], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    assert_eq!(bindings, ["a.png", "b.png"]);
    let images: Vec<_> = slots
        .iter()
        .filter_map(|(_, i)| i.map(|j| bindings[j].as_str()))
        .collect();
    assert_eq!(images, ["a.png", "b.png", "a.png"]);
    let expected = ["Start", "", "中1", "", "next", "", "𠮷2end"];
    assert_eq!(chapters(&p, &id)?[0].1, expected);
    assert_eq!(
        slots.iter().map(|(s, _)| s.as_str()).collect::<Vec<_>>(),
        expected
    );
    let indexed = p.db.prepare(
        "SELECT paragraph,body FROM chapter_fts WHERE book_id=? AND ordinal=0 ORDER BY paragraph",
    )?.query_map([&id], |r| Ok((r.get::<_,usize>(0)?, r.get::<_,String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    assert_eq!(
        indexed,
        expected
            .into_iter()
            .map(str::to_owned)
            .enumerate()
            .collect::<Vec<_>>()
    );
    let notes =
        p.db.prepare(
            "SELECT paragraph_index,start_utf16,end_utf16,body_text FROM epub_notes
         WHERE book_id=? ORDER BY paragraph_index",
        )?
        .query_map([&id], |r| {
            Ok((
                r.get::<_, usize>(0)?,
                r.get::<_, usize>(1)?,
                r.get::<_, usize>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    assert_eq!(
        notes,
        [
            (2, 1, 2, "First".to_owned()),
            (6, 2, 3, "Second".to_owned())
        ]
    );
    Ok(())
}

#[test]
fn epub_repair_keeps_sparse_bindings_for_repeated_images() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("sparse-images.epub");
    let opf = b"<package><manifest>
        <item id='main' href='main.xhtml'/>
        <item id='bad' href='bad.png'/><item id='pic' href='pic.png'/>
        </manifest><spine><itemref idref='main'/></spine></package>";
    let page =
        b"<body>Before<img src='bad.png'/><img src='pic.png'/>After<img src='pic.png'/></body>";
    fs::write(
        &path,
        pack(&[
            ("book.opf", opf),
            ("main.xhtml", page),
            ("bad.png", b"broken"),
            ("pic.png", &png()?),
        ])?,
    )?;
    let id = import(&mut p, &path, Mode::Copy)?;
    let read_html = || {
        p.db.query_row("SELECT html FROM spine_items WHERE book_id=?", [&id], |r| {
            r.get::<_, String>(0)
        })
    };
    let html = read_html()?;
    assert_eq!(html.matches("psimg:1").count(), 2);
    assert_eq!(chapters(&p, &id)?[0].1, ["Before", "", "", "After", ""]);
    let stripped = ps_reader_host::sanitize_images(&html, |_| None);
    let digest = format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(&stripped));
    p.db.execute(
        "UPDATE spine_items SET html=?,content_digest=? WHERE book_id=?",
        rusqlite::params![stripped, digest, id],
    )?;
    // The right file in the wrong slot must not authorize a repair.
    let move_binding = |ordinal: i64| {
        p.db.execute(
            "UPDATE spine_images SET ordinal=? WHERE href='pic.png'",
            [ordinal],
        )
    };
    assert_eq!(move_binding(0)?, 1);
    ps_importer::repair_epub_images(&p, &id, &mut fs::File::open(&path)?)?;
    assert!(read_html()? == stripped);
    assert_eq!(move_binding(1)?, 1);
    ps_importer::repair_epub_images(&p, &id, &mut fs::File::open(&path)?)?;
    assert!(read_html()? == html);
    Ok(())
}

#[test]
fn epub_non_linear_footnotes_resolve_without_becoming_chapters() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("notes.epub");
    fs::write(
        &path,
        pack(&[
            (
                "book.opf",
                b"<package><manifest>
            <item id='notes' href='notes.xhtml'/><item id='main' href='main.xhtml'/>
            </manifest><spine><itemref idref='notes' linear='no'/>
            <itemref idref='main' linear='yes'/></spine></package>",
            ),
            (
                "main.xhtml",
                b"<body><p>Main<a role='doc-noteref' href='notes.xhtml#n1'>1</a></p></body>",
            ),
            (
                "notes.xhtml",
                b"<body><aside><a id='n1'></a><p>Note body</p></aside></body>",
            ),
        ])?,
    )?;
    let id = import(&mut p, &path, Mode::Link)?;
    for rebuild in [false, true] {
        if rebuild {
            p.db.execute("DELETE FROM epub_notes WHERE book_id=?", [&id])?;
            assert_eq!(import(&mut p, &path, Mode::Link)?, id);
        }
        let rows = chapters(&p, &id)?;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].1, ["Main1"]);
        let note: (usize, usize, String, String) = p.db.query_row(
            "SELECT chapter_index,paragraph_index,label,body_text FROM epub_notes WHERE book_id=?",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        assert_eq!(note, (0, 0, "1".into(), "Note body".into()));
    }
    Ok(())
}

#[test]
fn epub_non_linear_fallback_requires_no_readable_primary_chapter() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("fallback.epub");
    for primary in ["", "<itemref idref='bad'/><itemref idref='empty'/>"] {
        let opf = format!(
            "<package><manifest>
            <item id='a' href='a.xhtml'/><item id='b' href='b.xhtml'/>
            <item id='bad' href='bad.png'/><item id='empty' href='empty.xhtml'/>
            </manifest><spine><itemref idref='a' linear='no'/>{primary}
            <itemref idref='b' linear=' NO '/><itemref idref='a' linear='no'/></spine></package>"
        );
        fs::write(
            &path,
            pack(&[
                ("book.opf", opf.as_bytes()),
                ("a.xhtml", b"<body>First</body>"),
                ("bad.png", b"broken"),
                ("empty.xhtml", b"<body><img src='bad.png'/></body>"),
                ("b.xhtml", b"<body>Second</body>"),
            ])?,
        )?;
        let id = import(&mut p, &path, Mode::Copy)?;
        let rows = chapters(&p, &id)?;
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].1, ["First"]);
        assert_eq!(rows[1].1, ["Second"]);
    }
    Ok(())
}

#[test]
fn later_broken_epub_images_never_make_blank_chapters() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("broken.epub");
    let mut broken = png()?;
    broken.truncate(45);
    fs::write(
        &path,
        pack(&[
            (
                "book.opf",
                b"<package><manifest>
            <item id='a' href='a.xhtml'/><item id='i' href='broken.png'/>
            <item id='b' href='b.xhtml'/><item id='c' href='c.xhtml'/>
            </manifest><spine><itemref idref='a'/><itemref idref='i'/>
            <itemref idref='b'/><itemref idref='c'/></spine></package>",
            ),
            ("a.xhtml", b"<body>First</body>"),
            ("broken.png", &broken),
            (
                "b.xhtml",
                b"<body><img src='broken.png'/><svg><image href='broken.png'/></svg></body>",
            ),
            (
                "c.xhtml",
                b"<body><img src='broken.png'/><p>Last</p></body>",
            ),
        ])?,
    )?;
    let id = import(&mut p, &path, Mode::Link)?;
    let rows = chapters(&p, &id)?;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].1, ["First"]);
    assert_eq!(rows[1].1, ["", "Last"]);
    assert_eq!(
        p.db.query_row("SELECT count(*) FROM spine_images", [], |r| r
            .get::<_, usize>(0))?,
        0
    );
    Ok(())
}

#[test]
fn zipped_epub_recovers_html_entities_inline_runs_and_svg() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("renamed.zip");
    let page = concat!(
        "\u{feff}<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.1//EN\" \"xhtml11.dtd\">",
        "<html><head><title>第一章</title><meta charset='utf-8'></head>",
        "<body epub:type='chapter'><p>你好<em>世界</em>！</p>",
        "<p>A&nbsp;B &mdash; &ldquo;C&rdquo;<br>Next &copy;</p>",
        "<script>bad()</script><img src='https://example.invalid/x.png'>",
        "<svg><image xlink:href='../art.png'/></svg><img src='../art.png'>",
        "</body></html>"
    );
    fs::write(&path, pack(&[
        ("./META-INF/container.xml", b"\xef\xbb\xbf<container><rootfile full-path='O/book.opf'/></container>"),
        ("./O/book.opf", b"\xef\xbb\xbf<package><manifest><item id='c' href='text/ch:1.xhtml'/><item id='a' href='art.png'/></manifest><spine><itemref idref='c'/></spine></package>"),
        ("./O/text/ch:1.xhtml", page.as_bytes()),
        ("./O/art.png", &png()?),
    ])?)?;
    let id = import(&mut p, &path, Mode::Link)?;
    assert_eq!(p.books()?[0].format, "EPUB");
    let rows = chapters(&p, &id)?;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0, "第一章");
    assert_eq!(
        rows[0].1,
        ["你好世界！", "A\u{a0}B — “C”", "Next ©", "", ""]
    );
    let (html, href): (String, String) = p.db.query_row(
        "SELECT s.html,i.href FROM spine_items s JOIN spine_images i ON i.spine_id=s.id WHERE s.book_id=?",
        [&id], |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    assert_eq!(href, "./O/art.png");
    assert_eq!(html.matches("psimg:0").count(), 2);
    assert!(!html.contains("bad()") && !html.contains("example.invalid"));
    Ok(())
}

#[test]
fn epub_skips_empty_missing_and_repeated_spine_entries() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("book.epub");
    let opf = "\u{feff}<package><metadata><title>中文</title></metadata><manifest>
        <item id='blank' href='blank.xhtml'/><item id='one' href='one.xhtml'/>
        <item id='one' href='other.xhtml'/></manifest>
        <spine><itemref idref='blank'/><itemref idref='missing'/>
        <itemref idref='one'/><itemref idref='one'/></spine></package>";
    let opf: Vec<u8> = opf.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let page = encoding_rs::GB18030
        .encode("<html><body><p>第一章<em>你好</em>世界。</p><p>这是中文。</p></body></html>")
        .0;
    fs::write(
        &path,
        pack(&[
            (
                "META-INF/container.xml",
                b"<container><rootfile full-path='book.opf'/></container>",
            ),
            ("book.opf", &opf),
            (
                "blank.xhtml",
                b"<html><head><title>Spacer</title></head><body><br/><p> </p></body></html>",
            ),
            ("one.xhtml", &page),
            ("other.xhtml", b"<html><body>Wrong</body></html>"),
        ])?,
    )?;
    let id = import(&mut p, &path, Mode::Copy)?;
    assert_eq!(p.books()?[0].title, "中文");
    let rows = chapters(&p, &id)?;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].1, ["第一章你好世界。", "这是中文。"]);
    assert_eq!(p.search(Some(&id), "你好")?[0].chapter_index, 0);
    Ok(())
}

#[test]
fn epub_without_a_readable_spine_rolls_back() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("empty.epub");
    fs::write(&path, pack(&[
        ("META-INF/container.xml", b"<container><rootfile full-path='book.opf'/></container>"),
        ("book.opf", b"<package><manifest><item id='s' href='s.xhtml'/></manifest><spine><itemref idref='s'/><itemref idref='absent'/></spine></package>"),
        ("s.xhtml", b"<body><p>&nbsp;</p><script>bad()</script></body>"),
    ])?)?;
    assert!(import(&mut p, &path, Mode::Link).is_err());
    assert!(p.books()?.is_empty());
    Ok(())
}

#[test]
fn sparse_xml_allowance_is_shared_across_the_archive() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("oversized.epub");
    let page = vec![b' '; 2 << 20];
    fs::write(
        &path,
        pack(&[("book.opf", &page), ("b.xml", &page), ("c.xml", &page)])?,
    )?;
    let error = import(&mut p, &path, Mode::Link).unwrap_err();
    assert!(error.to_string().contains("expansion limit"));
    assert!(p.books()?.is_empty());
    Ok(())
}

#[test]
fn sparse_xml_and_image_only_front_page_keep_their_spine_positions() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("sparse.epub");
    let page = format!("<body>{}<p>Readable</p></body>", " ".repeat(2 << 20));
    fs::write(&path, pack(&[
        ("META-INF/container.xml", b"<container><rootfile full-path='book.opf'/></container>"),
        ("book.opf", b"<package><manifest><item id='i' href='i.png'/><item id='j' href='j.png'/><item id='bad' href='bad.png'/><item id='a' href='a.xhtml'/><item id='b' href='b.xhtml'/></manifest><spine><itemref idref='bad'/><itemref idref='a'/><itemref idref='b'/></spine></package>"),
        ("bad.png", b"broken"),
        ("a.xhtml", b"<html><body><svg xmlns:xlink='http://www.w3.org/1999/xlink'><image href='i.png'/><image xlink:href='j.png'/></svg></body></html>"),
        ("i.png", &png()?),
        ("j.png", &png()?),
        ("b.xhtml", page.as_bytes()),
    ])?)?;
    let id = import(&mut p, &path, Mode::Link)?;
    let rows = chapters(&p, &id)?;
    assert_eq!(rows[0].1, ["", ""]);
    assert_eq!(rows[1].1, ["Readable"]);
    let html: String = p.db.query_row(
        "SELECT html FROM spine_items WHERE book_id=? AND ordinal=0",
        [&id],
        |r| r.get(0),
    )?;
    assert!(html.contains("psimg:0"));
    assert!(html.contains("psimg:1"));
    Ok(())
}

#[test]
fn renamed_utf16_without_bom_detects_text_and_keeps_lines() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("book.azw3");
    let bytes: Vec<_> = "Chapter 1\nHello 世界"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    fs::write(&path, bytes)?;
    let book = import(&mut p, &path, Mode::Link)?;
    assert_eq!(p.books()?[0].format, "TXT");
    assert_eq!(chapters(&p, &book)?[0].1, ["Chapter 1", "Hello 世界"]);
    Ok(())
}

#[test]
fn bomless_utf16_cjk_import_and_reload_preserve_both_byte_orders() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("novel.txt");
    for (label, order) in [
        ("utf-16le", u16::to_le_bytes as fn(u16) -> [u8; 2]),
        ("utf-16be", u16::to_be_bytes),
    ] {
        for text in [
            "中文测试",
            "简体中文",
            "春风吹过山岗明月照亮故乡",
            "這裡是繁體中文的故事。夜裡，月光照進窗戶。",
            "こんにちは世界",
            "今日はいい天気ですね。明日も晴れるでしょう。",
        ] {
            let bytes: Vec<_> = text.encode_utf16().flat_map(order).collect();
            assert!(!bytes.contains(&0));
            fs::write(&path, bytes)?;
            let id = import(&mut p, &path, Mode::Copy)?;
            assert_eq!(chapters(&p, &id)?[0].1, [text], "{label}");
            ps_importer::reload_txt_encoding(&p, &id, label, |_| unreachable!(), || Ok(()))?;
            assert_eq!(chapters(&p, &id)?[0].1, [text], "{label}");
        }
    }
    Ok(())
}

#[test]
fn invalid_bomless_utf16_is_not_sniffed_as_text() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("novel.bin");
    // A sparse NUL rules out the legacy decoders for this renamed file.
    let prefix: Vec<_> = "第一章\n这是中文的故事。"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    for suffix in [
        &[0x41][..],
        &0xd800_u16.to_le_bytes(),
        &0xdc00_u16.to_le_bytes(),
        &0x001b_u16.to_le_bytes(),
        &0xfffd_u16.to_le_bytes(),
        &0xe123_u16.to_le_bytes(),
    ] {
        fs::write(&path, [prefix.as_slice(), suffix].concat())?;
        let error = import(&mut p, &path, Mode::Copy).unwrap_err();
        assert_eq!(error.to_string(), "import_unsupported_format");
    }
    Ok(())
}

#[test]
fn invalid_utf16_reload_leaves_the_original_text_intact() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("novel.txt");
    // Valid UTF-8, but respectively truncated, an unpaired surrogate, and
    // a private-use character when interpreted in the requested byte order.
    for (text, label) in [("abc", "utf-16le"), ("ا", "utf-16be"), ("A中", "utf-16le")] {
        fs::write(&path, text)?;
        let id = import(&mut p, &path, Mode::Copy)?;
        let before = chapters(&p, &id)?;
        let result =
            ps_importer::reload_txt_encoding(&p, &id, label, |_| unreachable!(), || Ok(()));
        assert_eq!(result.unwrap_err().to_string(), "invalid TXT encoding");
        assert_eq!(chapters(&p, &id)?, before);
    }
    Ok(())
}

#[test]
fn utf16_probe_keeps_ascii_and_legacy_text_when_byte_pairs_look_like_han() -> Result<()> {
    use encoding_rs::{BIG5, GB18030, SHIFT_JIS, UTF_8};

    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("novel.txt");
    for (enc, text) in [
        (UTF_8, "B0B0B0"),
        (UTF_8, "B0漢字"),
        (UTF_8, "hello world hello world hello world"),
        (GB18030, "the quick brown fox jumps over the lazy dog\n中文"),
        (GB18030, "hello world hello world hello world 春风"),
        (GB18030, "亐亐亐亐"),
        (GB18030, "ｶﾅ"),
        (GB18030, "[01] 𠮷A"),
        (BIG5, "B0漢字"),
        (BIG5, "A0B0C0山川"),
        (SHIFT_JIS, "[01] 時間A"),
        (SHIFT_JIS, "ABC ﾃｽﾄ test"),
    ] {
        let (bytes, _, errors) = enc.encode(text);
        assert!(!errors);
        fs::write(&path, bytes)?;
        let id = import(&mut p, &path, Mode::Copy)?;
        assert_eq!(chapters(&p, &id)?[0].1.join("\n"), text, "{}", enc.name());
    }
    Ok(())
}

#[test]
fn utf16_probe_allows_a_surrogate_pair_split_by_the_sample_boundary() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("novel.txt");
    let text = format!("{}𠮷文", "語".repeat(32767));
    let bytes: Vec<_> = text.encode_utf16().flat_map(u16::to_be_bytes).collect();
    fs::write(&path, bytes)?;
    let id = import(&mut p, &path, Mode::Copy)?;
    assert!(chapters(&p, &id)?[0].1[0] == text);
    Ok(())
}

#[test]
fn bomless_utf16_cjk_with_cr_headings_uses_the_same_auto_decoder_on_reload() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("novel.txt");
    let text = "第三章\r這裡是繁體中文的故事。\r第四章\r今天的天气很好。";
    for order in [u16::to_le_bytes as fn(u16) -> [u8; 2], u16::to_be_bytes] {
        fs::write(
            &path,
            text.encode_utf16().flat_map(order).collect::<Vec<_>>(),
        )?;
        let id = import(&mut p, &path, Mode::Copy)?;
        let expected = [
            (
                "第三章".to_owned(),
                vec!["第三章".to_owned(), "這裡是繁體中文的故事。".to_owned()],
            ),
            (
                "第四章".to_owned(),
                vec!["第四章".to_owned(), "今天的天气很好。".to_owned()],
            ),
        ];
        assert_eq!(chapters(&p, &id)?, expected);
        ps_importer::reload_txt_encoding(&p, &id, "auto", |_| unreachable!(), || Ok(()))?;
        assert_eq!(chapters(&p, &id)?, expected);
    }
    Ok(())
}

#[test]
fn pure_cr_txt_preserves_numbered_parts_on_reload_and_restore() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("cr.txt");
    let paragraph = "文".repeat(1024 * 1024 / 3 + 1);
    fs::write(
        &path,
        format!("Chapter 1\r{paragraph}\r{paragraph}\rend\r\rChapter 2\rlast\r"),
    )?;
    let id = import(&mut p, &path, Mode::Copy)?;
    let check = |p: &Partition| -> Result<()> {
        let rows = chapters(p, &id)?;
        let titles: Vec<_> = rows.iter().map(|(title, _)| title.as_str()).collect();
        assert_eq!(
            titles,
            ["Chapter 1", "Chapter 1 (2)", "Chapter 1 (3)", "Chapter 2"]
        );
        assert!(rows[0].1 == ["Chapter 1", &paragraph] && rows[1].1 == [paragraph.as_str()]);
        assert_eq!(rows[2].1, ["end"]);
        assert_eq!(rows[3].1, ["Chapter 2", "last"]);
        Ok(())
    };
    check(&p)?;
    ps_importer::reload_txt_encoding(&p, &id, "utf-8", |_| unreachable!(), || Ok(()))?;
    check(&p)?;
    p.db.execute(
        "UPDATE local_books SET availability='missing' WHERE id=?",
        [&id],
    )?;
    assert_eq!(import(&mut p, &path, Mode::Copy)?, id);
    check(&p)
}

#[test]
fn txt_exact_limit_distinguishes_crlf_from_internal_whitespace() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("boundary.txt");
    let full = "x".repeat(4 * 1024 * 1024);
    let indent = " ".repeat(full.len());
    fs::write(
        &path,
        format!("Chapter 1\r\n{full}\r\n{full}\t  续文\nChapter 2\nend\r{indent}  Chapter 3"),
    )?;
    let id = import(&mut p, &path, Mode::Copy)?;
    let check = || -> Result<()> {
        let rows = chapters(&p, &id)?;
        assert_eq!(rows.len(), 5);
        assert!(rows[0].1 == ["Chapter 1", full.as_str()]);
        assert!(rows[1].1 == [full.as_str()]);
        assert_eq!(rows[1].0, "Chapter 1 (2)");
        assert_eq!(rows[2].0, rows[1].0);
        assert_eq!(rows[2].1, ["\t  续文"]);
        assert_eq!(rows[3].1, ["Chapter 2", "end"]);
        assert_eq!(rows[4].0, "Chapter 3");
        assert_eq!(rows[4].1, ["Chapter 3"]);
        Ok(())
    };
    check()?;
    ps_importer::reload_txt_encoding(&p, &id, "utf-8", |_| unreachable!(), check)
}

#[test]
fn ultra_long_txt_chunks_survive_reload_and_restore_without_false_headings() -> Result<()> {
    const LIMIT: usize = 4 * 1024 * 1024;
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("long.txt");
    // The first boundary cuts a four-byte character. The second lies
    // between internal whitespace and text that looks like a heading.
    let line = format!(
        "{} \t𠮷{}  Chapter 99 continued",
        "x".repeat(LIMIT - 3),
        "y".repeat(LIMIT - 6)
    );
    fs::write(&path, format!("Chapter 1\r\n{line}\r\nChapter 2\r\nend"))?;
    let id = import(&mut p, &path, Mode::Copy)?;
    let check = |p: &Partition| -> Result<()> {
        let rows = chapters(p, &id)?;
        assert_eq!(rows.len(), 4);
        assert!(rows[..3].iter().all(|row| row.0 == "Chapter 1"));
        let chunks: Vec<_> = rows[..3].iter().flat_map(|r| r.1.iter()).skip(1).collect();
        assert_eq!(chunks.len(), 3);
        assert!(chunks.iter().all(|s| s.len() <= LIMIT));
        assert!(chunks[1].starts_with('𠮷'));
        assert_eq!(chunks[2], "Chapter 99 continued");
        assert!(chunks.into_iter().map(String::as_str).collect::<String>() == line);
        assert_eq!(rows[3].1, ["Chapter 2", "end"]);
        Ok(())
    };
    check(&p)?;
    ps_importer::reload_txt_encoding(&p, &id, "utf-8", |_| unreachable!(), || Ok(()))?;
    check(&p)?;
    p.db.execute(
        "UPDATE local_books SET availability='missing' WHERE id=?",
        [&id],
    )?;
    assert_eq!(import(&mut p, &path, Mode::Copy)?, id);
    check(&p)
}

#[test]
fn renamed_long_text_uses_the_same_lines_on_reload() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut p = Partition::open(&root.path().join("personal"), "device")?;
    let path = root.path().join("text.epub");
    let line = "文".repeat(360_000);
    fs::write(&path, &line)?;
    let id = import(&mut p, &path, Mode::Copy)?;
    assert_eq!(p.books()?[0].format, "TXT");
    ps_importer::reload_txt_encoding(&p, &id, "utf-8", |_| unreachable!(), || Ok(()))?;
    assert_eq!(chapters(&p, &id)?[0].1, [line]);
    Ok(())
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
        (encoding_rs::UTF_8, "第一章\n你好世界\n第二章\n再见"),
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
    for order in [u16::to_le_bytes, u16::to_be_bytes] {
        check(
            &text.encode_utf16().flat_map(order).collect::<Vec<_>>(),
            text,
        )?;
    }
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
