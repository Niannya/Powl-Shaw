use anyhow::Result;
use ps_db::Partition;
use ps_importer::{MAX, Mode, import};
use std::{fs::File, io::Write};
#[test]
fn oversize_and_zip_bomb_fail_closed() -> Result<()> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    let large = t.path().join("too_big.txt");
    File::create(&large)?.set_len(MAX + 1)?;
    assert!(import(&mut p, &large, Mode::Copy).is_err());
    let path = t.path().join("bomb.zip");
    let mut z = zip::ZipWriter::new(File::create(&path)?);
    z.start_file(
        "cover.png",
        zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated),
    )?;
    z.write_all(&vec![0; 2 << 20])?;
    drop(z.finish()?);
    let err = import(&mut p, &path, Mode::Link).unwrap_err();
    assert!(err.to_string().contains("expansion limit"));
    assert!(p.books()?.is_empty());
    Ok(())
}
