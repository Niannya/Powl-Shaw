//! EPUB paragraph, navigation and inline reference regression cases.
use anyhow::Result;
use ps_db::Partition;
use ps_importer::{Mode, import};
use std::{fs::File, io::Write, path::Path};
use zip::{ZipWriter, write::SimpleFileOptions};

type Row = (String, String, Vec<String>, String);

fn epub(path: &Path, manifest: &str, spine: &str, files: &[(&str, &str)]) -> Result<()> {
    let mut z = ZipWriter::new(File::create(path)?);
    let opf = format!(
        "<?xml version='1.0'?><package version='3.0' xmlns='http://www.idpf.org/2007/opf' xmlns:dc='http://purl.org/dc/elements/1.1/'><metadata><dc:title>渡口</dc:title></metadata><manifest>{manifest}</manifest>{spine}</package>"
    );
    let container = "<container><rootfiles><rootfile full-path='O/b.opf'/></rootfiles></container>";
    for (name, body) in [("META-INF/container.xml", container), ("O/b.opf", &opf)]
        .into_iter()
        .chain(files.iter().copied())
    {
        z.start_file(name, SimpleFileOptions::default())?;
        z.write_all(body.as_bytes())?;
    }
    z.finish()?;
    Ok(())
}
fn page(head: &str, body: &str) -> String {
    format!(
        "<?xml version='1.0' encoding='utf-8'?><!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.1//EN\" \"http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd\"><html xmlns='http://www.w3.org/1999/xhtml' xmlns:epub='http://www.idpf.org/2007/ops'><head>{head}</head><body>{body}</body></html>"
    )
}
fn rows(p: &Partition, id: &str) -> Result<Vec<Row>> {
    p.db
        .prepare("SELECT stable_chapter_key,title,paragraphs_json,html FROM spine_items WHERE book_id=? ORDER BY ordinal")?
        .query_map([id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?, r.get(3)?))
        })?
        .map(|r| {
            let (key, title, lines, html): (String, String, String, String) = r?;
            Ok((key, title, serde_json::from_str(&lines)?, html))
        })
        .collect()
}
/// 依次装入若干章，返回入库结果。
fn load(
    chapters: &[String],
    manifest: &str,
    spine_attr: &str,
    extra: &[(&str, &str)],
) -> Result<Vec<Row>> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    let names: Vec<_> = (1..=chapters.len())
        .map(|n| format!("O/{n}.xhtml"))
        .collect();
    let mut items = manifest.to_owned();
    let mut spine = format!("<spine {spine_attr}>");
    for n in 1..=chapters.len() {
        items += &format!("<item id='c{n}' href='{n}.xhtml'/>");
        spine += &format!("<itemref idref='c{n}'/>");
    }
    spine += "</spine>";
    let mut files: Vec<_> = names
        .iter()
        .zip(chapters)
        .map(|(n, c)| (n.as_str(), c.as_str()))
        .collect();
    files.extend(extra);
    let path = t.path().join("a.epub");
    epub(&path, &items, &spine, &files)?;
    let id = import(&mut p, &path, Mode::Copy)?;
    rows(&p, &id)
}
fn one(body: &str) -> Result<Row> {
    Ok(load(&[page("", body)], "", "", &[])?.remove(0))
}

#[test]
fn shared_segmentation_cases() -> Result<()> {
    let file = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../../tests/fixtures/client-reader-v3/segmentation.json");
    let json: serde_json::Value = serde_json::from_reader(File::open(file)?)?;
    for case in json["cases"].as_array().unwrap() {
        let expected: Vec<String> = serde_json::from_value(case["paragraphs"].clone())?;
        assert_eq!(
            one(case["body"].as_str().unwrap())?.2,
            expected,
            "{}",
            case["name"]
        );
    }
    Ok(())
}
#[test]
fn doctype_and_html_entities() -> Result<()> {
    let r = one(
        "<p>破折&mdash;&mdash;省略&hellip;&nbsp;R&amp;D &lt;b&gt; &eacute;&#8212;&unknown; A&B</p>",
    )?;
    assert_eq!(r.2, ["破折——省略…\u{a0}R&D <b> é—&unknown; A&B"]);
    Ok(())
}
#[test]
fn internal_subset_is_still_rejected() -> Result<()> {
    for doctype in [
        "<!DOCTYPE html [<!ENTITY a 'aaaa'><!ENTITY b '&a;&a;&a;'>]>",
        "<!doctype html [<!ENTITY f SYSTEM 'file:///etc/passwd'>]>",
        "<!DOCTYPE html PUBLIC \"-//x//>\" [<!ENTITY a 'x'>]>",
    ] {
        let bad = format!("{doctype}<html><body><p>&b;&f;&a;</p></body></html>");
        assert!(load(&[bad], "", "", &[]).is_err(), "{doctype}");
    }
    Ok(())
}
#[test]
fn deep_nesting_does_not_overflow() -> Result<()> {
    let body = format!("{}底{}", "<i>".repeat(900), "</i>".repeat(900));
    // 解析器可以拒绝，但进程不能崩溃。
    if let Ok(r) = one(&body) {
        assert_eq!(r.2, ["底"]);
    }
    Ok(())
}
#[test]
fn footnote_relation_survives_sanitizing() -> Result<()> {
    let r = one(
        "<p>灯火<a epub:type='noteref' href='#n1'>1</a>渐远。</p><aside epub:type='footnote' id='n1'><p>渔灯。</p></aside>",
    )?;
    assert_eq!(r.2, ["灯火1渐远。", "渔灯。"]);
    assert!(!r.3.contains("href"));
    Ok(())
}
#[test]
fn titles_come_from_the_table_of_contents() -> Result<()> {
    let book = "<title>渡口</title>";
    let chapters = [
        page(book, "<p>起头的话</p>"),
        page(
            book,
            "<h2>第一章<br/>渡船<a href='#n'><sup>1</sup></a></h2><p>正文</p><p id='n'>注</p>",
        ),
        page(book, "<p id='s'>没有标题的一章，从这句话开始。</p>"),
        page(book, "<h2>第三章</h2><p>甲</p><h3 id='mid'>中间小节</h3>"),
        page(
            book,
            "<p>一段没有章名也没有目录的文字，需要能被认出来才行，不该显示文件名。</p>",
        ),
    ];
    let nav = page(
        "",
        "<nav epub:type='landmarks'><a href='2.xhtml'>错</a></nav><nav epub:type='toc'><ol><li><a href='1.xhtml'>序</a></li><li><a href='3.xhtml#s'>第二章　<b>对岸</b></a></li><li><a href='4.xhtml#mid'>中间小节</a></li></ol></nav>",
    );
    let ncx = "<!DOCTYPE ncx PUBLIC '-//NISO//DTD ncx 2005-1//EN' 'http://www.daisy.org/z3986/2005/ncx-2005-1.dtd'><ncx xmlns='http://www.daisy.org/z3986/2005/ncx/'><navMap><navPoint><navLabel><text>序</text></navLabel><content src='1.xhtml'/></navPoint><navPoint><navLabel><text>第二章　对岸</text></navLabel><content src='3.xhtml#s'/></navPoint></navMap></ncx>";
    let expected = [
        "序",
        "第一章 渡船",
        "第二章 对岸",
        "第三章",
        "一段没有章名也没有目录的文字，需要能被认出来才行…",
    ];
    for (manifest, attr, file) in [
        (
            "<item id='n' href='nav.xhtml' properties='nav'/>",
            "",
            ("O/nav.xhtml", nav.as_str()),
        ),
        (
            "<item id='x' href='toc.ncx' media-type='application/x-dtbncx+xml'/>",
            "toc='x'",
            ("O/toc.ncx", ncx),
        ),
    ] {
        let r = load(&chapters, manifest, attr, &[file])?;
        assert_eq!(r.iter().map(|r| r.1.as_str()).collect::<Vec<_>>(), expected);
        // 章节标识仍是包内路径，旧书的进度与书签可以对上（此项在旧版同样成立）。
        assert_eq!(r[2].0, "O/3.xhtml");
    }
    // 目录损坏时照常导入。
    let r = load(
        &chapters,
        "<item id='n' href='nav.xhtml' properties='nav'/>",
        "",
        &[("O/nav.xhtml", "<nav")],
    )?;
    assert_eq!(r[1].1, "第一章 渡船");
    Ok(())
}
#[test]
fn remote_manifest_items_do_not_block_import() -> Result<()> {
    let r = load(
        &[page("", "<p>正文</p>")],
        "<item id='v' href='https://example.org/a.mp3'/>",
        "",
        &[],
    )?;
    assert_eq!(r[0].2, ["正文"]);
    Ok(())
}
#[test]
fn search_finds_words_across_inline_markup() -> Result<()> {
    let t = tempfile::tempdir()?;
    let mut p = Partition::open(&t.path().join("personal"), "device")?;
    let path = t.path().join("a.epub");
    epub(
        &path,
        "<item id='c' href='1.xhtml'/>",
        "<spine><itemref idref='c'/></spine>",
        &[(
            "O/1.xhtml",
            &page("", "<p>序</p><p>远处<b>灯</b>火<i>渐</i>近</p>"),
        )],
    )?;
    let id = import(&mut p, &path, Mode::Copy)?;
    let hits = p.search(Some(&id), "灯火渐")?;
    assert_eq!(hits.len(), 1);
    assert_eq!(serde_json::to_value(&hits[0])?["paragraphIndex"], 1);
    Ok(())
}

#[test]
fn restoring_an_old_spine_preserves_context_and_flags_ambiguous_notes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut p = Partition::open(dir.path(), "device")?;
    let path = dir.path().join("test.epub");
    let page = page(
        "",
        "<p>甲<em>灯火</em>映水。</p><p>𠮷<em>灯火</em>渐远。</p><p>尾声</p>",
    );
    epub(
        &path,
        "<item id='a' href='1.xhtml'/>",
        "<spine><itemref idref='a'/></spine>",
        &[("O/1.xhtml", &page)],
    )?;
    let book = import(&mut p, &path, Mode::Copy)?;
    p.db.execute(
        "UPDATE local_books SET availability='missing' WHERE id=?",
        [&book],
    )?;
    p.db.execute(r#"UPDATE spine_items SET paragraphs_json='["甲","灯火","映水。","𠮷","灯火","渐远。","尾声"]'"#,[])?;
    for (id, quote, para, suffix) in [
        ("match", "灯火", 4, "渐远"),
        ("ambiguous", "灯火", 1, ""),
        ("last", "尾声", 6, ""),
    ] {
        let loc = serde_json::json!({"chapterIndex":0,"chapterKey":"O/1.xhtml","paragraphIndex":para,"startUtf16":0,"endUtf16":2,"suffix":suffix});
        p.db.execute("INSERT INTO marks(id,book_id,kind,quote,note,locator_json,updated_at) VALUES(?1,?2,'highlight',?3,'在此',?4,1)",
            rusqlite::params![id,&book,quote,loc.to_string()])?;
    }
    assert_eq!(import(&mut p, &path, Mode::Link)?, book);
    let row = |id: &str| {
        p.db.query_row("SELECT anchor_state,json_extract(locator_json,'$.paragraphIndex'),json_extract(locator_json,'$.startUtf16'),quote,note FROM marks WHERE id=?",[id],
        |r| Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?)))
    };
    assert_eq!(
        row("match")?,
        ("anchored".into(), 1, 2, "灯火".into(), "在此".into())
    );
    assert_eq!(
        row("last")?,
        ("anchored".into(), 2, 0, "尾声".into(), "在此".into())
    );
    assert_eq!(
        row("ambiguous")?,
        (
            "needs_relocation".into(),
            1,
            0,
            "灯火".into(),
            "在此".into()
        )
    );
    Ok(())
}
