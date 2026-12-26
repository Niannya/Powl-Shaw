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
    let bm = json!({"input":input});
    assert_eq!(reader::execute(&c, "reader_toggle_bookmark", &bm)?, true);
    let bookmarks = reader::execute(&c, "reader_list_bookmarks", &json!({"bookId":book}))?;
    assert_eq!(bookmarks[0]["excerpt"], "Reading");
    let mark = json!({"id":"m","bookId":book,"note":"mine","exact":"Reading","anchorState":"attached","visibility":"private_self","chapterIndex":0,"paragraphIndex":1,"startUtf16":2,"endUtf16":9});
    let saved = reader::execute(&c, "reader_upsert_mark", &json!({"mark":mark}))?;
    assert_eq!(saved["anchorState"], "attached");
    assert_eq!(saved["startUtf16"], 2);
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
