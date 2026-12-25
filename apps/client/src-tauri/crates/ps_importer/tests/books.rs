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
    let mut out = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(40, 60).write_to(&mut out, image::ImageFormat::Png)?;
    Ok(out.into_inner())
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
            ("O/1.xhtml", b"<html><body><p>forest</p></body></html>"),
            ("O/2.xhtml", b"<html><body><p>ocean</p></body></html>"),
        ])?;
        let path = d.join("a.epub");
        fs::write(&path, bytes)?;
        let id = import(&mut p, &path, Mode::Copy)?;
        let book = p.books()?.into_iter().find(|b| b.id == id).unwrap();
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
