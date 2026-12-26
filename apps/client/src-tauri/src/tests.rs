use super::*;
use crate::commands::{Client, prepare};
use anyhow::Result;
use serde_json::json;
use std::collections::BTreeSet;

#[test]
fn port_matches_registered_names_arguments_and_local_permissions() -> Result<()> {
    let port = include_str!("../../src/ports/client-port.ts");
    let mut found = BTreeSet::new();
    // Check all public adapter paths, including auth and retry-aware writes.
    // The latter append the idempotency key immediately before invoking IPC.
    let direct = port.split("tauriInvoke(\"").skip(1).map(|s| (s, false));
    let auth = port.split("trackSession<").skip(1).filter_map(|s| {
        let (_, call) = s.split_once(">(")?;
        call.strip_prefix('"').map(|s| (s, false))
    });
    let writes = port.split("submit(\"").skip(1).map(|s| (s, true));
    assert!(port.contains("tauriInvoke<T>(command, { ...args, operationId })"));
    for (call, submission) in direct.chain(auth).chain(writes) {
        let (name, tail) = call.split_once('"').unwrap();
        let args = tail
            .split_once(')')
            .unwrap()
            .0
            .trim_start_matches(", { ")
            .trim_end_matches(" }");
        let mut keys = args
            .split(", ")
            .filter(|k| !k.is_empty())
            .collect::<Vec<_>>();
        if submission {
            keys.push("operationId");
        }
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
                if !name.starts_with("core:window:")
                    && !matches!(
                        name,
                        "core:event:allow-listen" | "core:event:allow-unlisten"
                    )
                {
                    allowed.insert(name.to_owned());
                }
            }
        }
        assert_eq!(found, allowed);
    }
    Ok(())
}

#[test]
fn desktop_chrome_has_one_owner_for_window_actions() {
    let plugin = include_str!("window.js");
    let shell = include_str!("../../src/components/layout/AppShell.tsx");
    let app = include_str!("../../src/App.tsx");
    // A capture listener in the injected plugin used to intercept React clicks.
    assert!(!plugin.contains("\"click\"") && !plugin.contains("'click'"));
    assert!(!shell.contains("getCurrentWindow"));
    assert!(plugin.contains("plugin:window|set_decorations"));
    assert!(plugin.contains(".ps-reader-root"));
    assert!(plugin.contains("[data-ps-window-controls]"));
    assert!(shell.contains("data-ps-window-controls"));
    for (prop, action) in [
        ("Minimize", "minimize"),
        ("Maximize", "toggleMaximize"),
        ("Close", "close"),
    ] {
        let handler = format!("onClick={{onWindow{prop}}}");
        assert_eq!(shell.matches(handler.as_str()).count(), 1);
        let callback = format!("onWindow{prop}={{() => void windowAction(\"{action}\")}}");
        assert_eq!(app.matches(callback.as_str()).count(), 1);
    }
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
    let font = media::fonts(
        &mut c,
        "fonts_import_custom",
        &json!({"filename":"../paper.ttf","base64Font":"AAEAAAAAAAAAAAAA"}),
    )?;
    assert_eq!(font["fileName"], "paper.ttf");
    let url = font["url"].as_str().unwrap();
    assert_eq!(c.host.handle(url)?.body.mime, "font/ttf");
    assert_eq!(
        media::fonts(&mut c, "fonts_list_custom", &json!({}))?[0],
        font
    );
    media::fonts(&mut c, "fonts_remove_custom", &json!({"id":font["id"]}))?;
    assert!(c.host.handle(url).is_err());
    assert_eq!(
        media::fonts(&mut c, "fonts_list_custom", &json!({}))?,
        json!([])
    );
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
    let exact = json!({"bookId":book,"chapterIndex":0,"chapterKey":"ch-0","chapterTitle":"Chapter 1","paragraphIndex":1,"offsetUtf16":8,"excerpt":"before dawn.","progressPercent":42.5});
    reader::execute(&c, "reader_save_progress", &json!({"params":exact}))?;
    let current = &c.shelf(Some(std::slice::from_ref(&book)))?[0]["currentLocator"];
    assert_eq!(current["paragraphIndex"], 1);
    assert_eq!(current["offsetUtf16"], 8);
    let bm = json!({"input":input});
    assert_eq!(reader::execute(&c, "reader_toggle_bookmark", &bm)?, true);
    let bookmarks = reader::execute(&c, "reader_list_bookmarks", &json!({"bookId":book}))?;
    assert_eq!(bookmarks[0]["excerpt"], "Reading");
    let mark = json!({"id":"m","bookId":book,"note":"mine","exact":"Reading","anchorState":"attached","visibility":"private_self","chapterIndex":0,"paragraphIndex":1,"startUtf16":2,"endUtf16":9});
    let saved = reader::execute(&c, "reader_upsert_mark", &json!({"mark":mark}))?;
    assert_eq!(saved["anchorState"], "attached");
    assert_eq!(saved["startUtf16"], 2);
    let multi = json!({"id":"span","bookId":book,"note":"","exact":"1\nReading","anchorState":"attached","visibility":"private_self","chapterKey":"ch-0","chapterIndex":0,"paragraphIndex":0,"startUtf16":8,"endUtf16":9,"spans":[{"paragraphIndex":0,"startUtf16":8,"endUtf16":9},{"paragraphIndex":1,"startUtf16":0,"endUtf16":7}]});
    reader::execute(&c, "reader_upsert_mark", &json!({"mark":multi}))?;
    let saved = reader::execute(&c, "reader_list_marks", &json!({"bookId":book}))?;
    let span = saved
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == "span")
        .unwrap();
    assert_eq!(span["spans"], multi["spans"]);
    assert_eq!(span["exact"], "1\nReading");
    reader::execute(
        &c,
        "reader_delete_mark",
        &json!({"markId":"span","partition":"personal"}),
    )?;
    let view = c.reload_txt(&json!({"bookId":book,"encoding":"auto"}), |uri| {
        Ok(std::fs::File::open(uri)?)
    })?;
    assert_eq!(
        view["chapters"][0]["paragraphs"][1]["text"],
        "Reading before dawn."
    );
    assert_eq!(view["marks"][0]["startUtf16"], 0);
    assert_eq!(view["marks"][0]["suffix"], " before dawn.");
    assert_eq!(view["marks"][0]["note"], "mine");
    assert_eq!(view["bookmarks"][0]["id"], bookmarks[0]["id"]);
    assert_eq!(view["bookmarks"][0]["excerpt"], "Reading");
    assert_eq!(view["bookmarks"][0]["chapterTitle"], "Chapter 1");
    assert_eq!(reader::execute(&c, "reader_toggle_bookmark", &bm)?, false);
    assert_eq!(c.shelf(None)?[0]["completedChapterKeys"], json!(["ch-0"]));
    let bm = json!({"input":exact});
    assert_eq!(reader::execute(&c, "reader_toggle_bookmark", &bm)?, true);
    let list = reader::execute(&c, "reader_list_bookmarks", &json!({"bookId":book}))?;
    assert_eq!(list[0]["paragraphIndex"], 1);
    assert_eq!(list[0]["startUtf16"], 8);
    let mut outdated = exact.clone();
    outdated["bookmarkId"] = json!("missing");
    assert_eq!(
        reader::execute(&c, "reader_toggle_bookmark", &json!({"input":outdated}))?,
        false
    );
    assert_eq!(
        reader::execute(&c, "reader_list_bookmarks", &json!({"bookId":book}))?,
        list
    );
    assert_eq!(reader::execute(&c, "reader_toggle_bookmark", &bm)?, false);
    // Inject a late failure after updating the current position.
    let before = c.shelf(None)?[0]["currentLocator"].clone();
    c.personal.db.execute_batch("CREATE TEMP TRIGGER refuse_time BEFORE INSERT ON reading_sessions BEGIN SELECT RAISE(ABORT,'time unavailable'); END;")?;
    assert!(reader::execute(&c, "reader_save_progress", &json!({"params":input})).is_err());
    assert_eq!(c.shelf(None)?[0]["currentLocator"], before);
    assert!(!view.to_string().contains("sample.txt"));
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
fn native_backup_import_counts_new_rows_and_replays_cleanly() -> Result<()> {
    use std::io::{Cursor, Write};
    let root = tempfile::tempdir()?;
    let mut src = ps_db::Partition::open(&root.path().join("src"), "device")?;
    let file = root.path().join("first.txt");
    std::fs::write(&file, b"First chapter\nBody")?;
    let book = ps_importer::import(&mut src, &file, ps_importer::Mode::Copy)?;
    src.save_group("g", "Shelf", 0)?;
    src.membership("g", &book, true)?;
    src.db.execute(
        "INSERT INTO marks(id,book_id,kind,note,updated_at) VALUES('m',?,'note','hello',1)",
        [&book],
    )?;
    let mut data = Vec::new();
    ps_sync_byos::Journal::open(&src.db)?.export(&mut data, &[&file])?;
    let mut dst = ps_db::Partition::open(&root.path().join("dst"), "device")?;
    assert!(sync::restore_backup(&mut dst, &data[..data.len() - 1]).is_err());
    assert!(dst.books()?.is_empty());
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file("backup.psbak", zip::write::SimpleFileOptions::default())?;
    zip.write_all(&data)?;
    let archive = zip.finish()?.into_inner();
    assert_eq!(
        sync::restore_backup(&mut dst, archive.as_slice())?,
        json!({"restored":true,"booksRestored":1,"marksRestored":1,"groupsRestored":1})
    );
    let books = dst.books()?;
    assert!(books[0].offline_ready);
    assert_eq!(books[0].group_ids, ["g"]);
    assert_eq!(
        sync::restore_backup(&mut dst, data.as_slice())?,
        json!({"restored":true,"booksRestored":0,"marksRestored":0,"groupsRestored":0})
    );
    let mut account = ps_db::Partition::open(&root.path().join("acct"), "acct:user")?;
    assert!(sync::restore_backup(&mut account, data.as_slice()).is_err());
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

#[cfg(desktop)]
#[test]
fn windows_send_only_requested_text_and_keep_concurrent_images_live() -> Result<()> {
    use std::io::Write;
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
    let path = c.root.join("book.txt");
    let data = (1..=1000)
        .map(|i| format!("第{i}章 章节{i}\n第{i}段内容。{}\n", "窗前灯影".repeat(50)))
        .collect::<String>();
    std::fs::write(&path, data)?;
    let book = ps_importer::import(&mut c.personal, &path, ps_importer::Mode::Copy)?;
    let contents = c.load_window(&book, &json!({"mode":"contents"}))?;
    let toc = contents["toc"].as_array().unwrap();
    assert_eq!(toc.len(), 1000);
    assert!(contents.get("chapters").is_none() && !contents.to_string().contains("窗前灯影"));
    let start = c.load_window(
        &book,
        &json!({"mode":"open","chapterIndex":2,"chapterKey":toc[720]["key"]}),
    )?;
    assert_eq!(start["chapters"].as_array().unwrap().len(), 1);
    assert_eq!(start["chapters"][0]["index"], 720);
    assert!(
        start["chapters"][0]["html"]
            .as_str()
            .unwrap()
            .contains("第721段")
    );
    assert!(start.get("windowId").is_none());
    assert!(
        c.load_window(&book, &json!({"mode":"chapter","chapterIndex":2000}))
            .is_err()
    );
    let next = c.load_window(&book, &json!({"mode":"chapter","chapterIndex":346}))?;
    assert!(next.get("toc").is_none());
    assert_eq!(next["chapters"][0]["index"], 346);
    let cbz = c.root.join("comic.cbz");
    let mut archive = zip::ZipWriter::new(std::fs::File::create(&cbz)?);
    for name in ["1.png", "2.png"] {
        archive.start_file(name, zip::write::SimpleFileOptions::default())?;
        archive.write_all(include_bytes!("../icons/32x32.png"))?;
    }
    archive.finish()?;
    let comic = ps_importer::import(&mut c.personal, &cbz, ps_importer::Mode::Copy)?;
    let a = c.load_window(&comic, &json!({"mode":"open","chapterIndex":1}))?;
    let b = c.load_window(&comic, &json!({"mode":"chapter","chapterIndex":1}))?;
    assert_eq!(a["chapters"].as_array().unwrap().len(), 2);
    let token = a["windowId"].as_str().unwrap();
    let first = a["chapters"][0]["imageUrl"].as_str().unwrap();
    let second = b["chapters"][0]["imageUrl"].as_str().unwrap();
    c.release_window(&book, token);
    assert!(c.host.handle(first).is_ok());
    c.release_window(&comic, token);
    assert!(c.host.handle(first).is_err());
    assert!(c.host.handle(second).is_ok());
    c.close_book(&comic);
    assert!(c.host.handle(second).is_err() && c.sessions.is_empty());
    Ok(())
}
