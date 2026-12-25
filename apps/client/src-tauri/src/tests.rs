use super::*;
use crate::commands::{Client, prepare};
use anyhow::Result;
use serde_json::json;
use std::collections::BTreeSet;

#[test]
fn port_matches_registered_names_arguments_and_local_permissions() -> Result<()> {
    let port = include_str!("../../src/ports/client-port.ts");
    let mut found = BTreeSet::new();
    for call in port.split("tauriInvoke(\"").skip(1) {
        let (name, tail) = call.split_once('"').unwrap();
        let args = tail
            .split_once(')')
            .unwrap()
            .0
            .trim_start_matches(", { ")
            .trim_end_matches(" }");
        let keys = args
            .split(", ")
            .filter(|k| !k.is_empty())
            .collect::<Vec<_>>();
        assert_eq!(fields(name), Some(keys.as_slice()), "{name}");
        assert!(found.insert(format!("allow-{}", name.replace('_', "-"))));
    }
    for platform in [
        include_str!("../capabilities/desktop.json"),
        include_str!("../capabilities/mobile.json"),
    ] {
        let mut allowed = BTreeSet::new();
        for file in [platform, include_str!("../capabilities/default.json")] {
            let cap: Value = serde_json::from_str(file)?;
            assert_eq!(cap["windows"], json!(["main"]));
            assert!(cap.get("remote").is_none());
            for permission in cap["permissions"].as_array().unwrap() {
                let name = permission.as_str().unwrap();
                if !name.starts_with("core:window:") {
                    allowed.insert(name.to_owned());
                }
            }
        }
        assert_eq!(found, allowed);
    }
    Ok(())
}

#[test]
fn shelf_and_reader_round_trip_without_paths() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().to_owned();
    let personal = ps_db::Partition::open(&root.join("personal"), "device")?;
    prepare(&personal)?;
    let mut c = Client {
        root,
        personal,
        account: None,
        vault: ps_keystore::native::SystemStore,
        host: Arc::default(),
        sessions: Default::default(),
        reconciler: Default::default(),
        epoch: Arc::default(),
        verified: false,
    };
    assert_eq!(c.shelf(None)?, json!([]));
    assert_eq!(
        reader::execute(&c, "reader_list_marks", &json!({}))?,
        json!([])
    );
    let path = c.root.join("sample.txt");
    std::fs::write(&path, "Chapter 1\nReading before dawn.\n")?;
    let book = ps_importer::import(&mut c.personal, &path, ps_importer::Mode::Link)?;
    let shelf = c.shelf(None)?;
    assert!(
        !shelf
            .to_string()
            .contains(&c.root.file_name().unwrap().to_string_lossy().to_string())
    );
    assert_eq!(shelf[0]["id"], book);
    let hit = reader::execute(
        &c,
        "reader_search_fts",
        &json!({"query":"before","bookId":book}),
    )?;
    assert_eq!(hit[0]["chapterIndex"], 0);
    let input = json!({"bookId":book,"chapterIndex":0,"chapterKey":"ch-0","chapterTitle":"one","excerpt":"Reading","elapsedSeconds":330,"completedChapterKey":"ch-0"});
    reader::execute(&c, "reader_save_progress", &json!({"params":input}))?;
    let bm = json!({"input":input});
    assert_eq!(reader::execute(&c, "reader_toggle_bookmark", &bm)?, true);
    assert_eq!(
        reader::execute(&c, "reader_list_bookmarks", &json!({"bookId":book}))?[0]["excerpt"],
        "Reading"
    );
    assert_eq!(reader::execute(&c, "reader_toggle_bookmark", &bm)?, false);
    let mark = json!({"id":"m","bookId":book,"note":"mine","exact":"Reading","anchorState":"attached","visibility":"private_self","startUtf16":2,"endUtf16":9});
    let saved = reader::execute(&c, "reader_upsert_mark", &json!({"mark":mark}))?;
    assert_eq!(saved["anchorState"], "attached");
    assert_eq!(saved["startUtf16"], 2);
    let stats = reader::execute(&c, "stats_get_summary", &json!({}))?;
    assert_eq!(stats["totalMinutes"], 5);
    assert_eq!(stats["notesCount"], 1);
    assert_eq!(
        reader::execute(&c, "storage_clear_cache", &json!({}))?["localBooksBytes"],
        0
    );
    c.personal.delete_book(&book)?;
    assert!(path.is_file());
    assert!(c.part(&book).is_err());
    Ok(())
}

#[test]
fn lazy_resources_follow_the_same_revocation_boundary() -> Result<()> {
    use ps_reader_host::{Loader, Resource};
    let host = ReaderHost::default();
    let page: Loader = Box::new(|| {
        Ok(Resource {
            mime: "image/png".into(),
            bytes: vec![1],
        })
    });
    let token = host.open_pages(
        "ref",
        std::collections::HashMap::from([("page".into(), page)]),
    )?;
    let url = format!("http://psreader.localhost/v3/{token}/page");
    assert!(
        host.handle(&url)?.headers[0]
            .1
            .contains("script-src 'none'")
    );
    host.revoke_book_immediately("ref");
    assert!(host.handle(&url).is_err());
    Ok(())
}
