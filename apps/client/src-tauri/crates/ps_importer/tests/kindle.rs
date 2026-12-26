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
