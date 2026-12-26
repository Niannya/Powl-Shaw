//! MOBI 分章、分段的回归用例；v3.0.1 把整兆正文记成一段。
use anyhow::Result;
use ps_db::Partition;
use ps_importer::{Mode, import};

fn mobi(html: &str) -> Vec<u8> {
    let records: Vec<&[u8]> = html.as_bytes().chunks(4096).collect();
    let mut head = vec![0u8; 248];
    head[1] = 1;
    head[8..10].copy_from_slice(&(records.len() as u16).to_be_bytes());
    head[16..20].copy_from_slice(b"MOBI");
    head[20..24].copy_from_slice(&228u32.to_be_bytes());
    head[28..32].copy_from_slice(&65001u32.to_be_bytes());
    head[84..88].copy_from_slice(&244u32.to_be_bytes());
    head[88..92].copy_from_slice(&4u32.to_be_bytes());
    head[244..].copy_from_slice(b"Book");
    let end = [0u8; 4];
    let all: Vec<&[u8]> = std::iter::once(&head[..])
        .chain(records)
        .chain([&end[..]])
        .collect();
    let mut out = vec![0; 78 + all.len() * 8];
    out[60..68].copy_from_slice(b"BOOKMOBI");
    out[76..78].copy_from_slice(&(all.len() as u16).to_be_bytes());
    let mut pos = out.len();
    for (i, r) in all.iter().enumerate() {
        out[78 + i * 8..82 + i * 8].copy_from_slice(&(pos as u32).to_be_bytes());
        pos += r.len();
    }
    all.iter().for_each(|r| out.extend(*r));
    out
}
fn load(html: &str) -> Result<Vec<(String, String, Vec<String>)>> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    let file = t.path().join("a.mobi");
    std::fs::write(&file, mobi(html))?;
    let id = import(&mut p, &file, Mode::Copy)?;
    p.db
        .prepare("SELECT stable_chapter_key,title,paragraphs_json FROM spine_items WHERE book_id=? ORDER BY ordinal")?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?)))?
        .map(|r| {
            let (key, title, lines) = r?;
            Ok((key, title, serde_json::from_str(&lines)?))
        })
        .collect()
}
#[test]
fn page_breaks_and_paragraphs() -> Result<()> {
    let r = load(
        "<html><head><title>x</title></head><body><h1>第一章 <b>渡口</b></h1><p width=1em>他<i>慢慢</i>走过。<p>R&amp;D &lt;灯&gt;<br>第二行<mbp:pagebreak/><p>没有标题的一节<MBP:PAGEBREAK /></body></html>",
    )?;
    let text: Vec<_> = r
        .iter()
        .map(|r| (r.0.as_str(), r.1.as_str(), r.2.clone()))
        .collect();
    assert_eq!(
        text,
        [
            (
                "part-1",
                "第一章 渡口",
                ["第一章 渡口", "他慢慢走过。", "R&D <灯>\n第二行"]
                    .map(String::from)
                    .to_vec()
            ),
            ("part-1-1", "没有标题的一节", vec!["没有标题的一节".into()]),
        ]
    );
    Ok(())
}
#[test]
fn long_text_is_split_between_paragraphs() -> Result<()> {
    let html: String = (0..30000)
        .map(|n| format!("<p>第{n:05}段，江上有灯，渡口无人。</p>"))
        .collect();
    let r = load(&html)?;
    assert!(r.len() > 1);
    let lines: Vec<_> = r.iter().flat_map(|r| &r.2).collect();
    assert_eq!(lines.len(), 30000);
    assert!(
        lines
            .iter()
            .enumerate()
            .all(|(n, s)| **s == format!("第{n:05}段，江上有灯，渡口无人。"))
    );
    Ok(())
}
