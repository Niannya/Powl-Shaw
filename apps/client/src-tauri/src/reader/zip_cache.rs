use super::{checked_image, open_archive};
use anyhow::{Result, ensure};
use ps_db::Partition;
use ps_reader_host::{Loader, Resource};
use std::{
    collections::HashMap,
    fs::File,
    io::{BufReader, Read},
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex, Weak},
};
#[cfg(target_os = "android")]
use tauri::AppHandle;
use zip::ZipArchive;

const MAX_PAGE_BYTES: u64 = 32 << 20;

#[derive(Eq, Hash, PartialEq)]
struct Binding {
    dir: PathBuf,
    scope: String,
    book: String,
    uri: String,
    copy: bool,
    fingerprint: String,
    modified_ns: Option<i64>,
    permission_ref: Option<String>,
}

static ARCHIVES: LazyLock<Mutex<HashMap<Binding, Weak<Archive>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

// Readers of a book share a single central directory and seek cursor. No decoded
// pixels are retained. Dropping the last loader releases the archive and its FD.
pub(super) struct Archive {
    open: Box<dyn Fn() -> Result<File> + Send + Sync>,
    zip: Mutex<Option<ZipArchive<BufReader<File>>>>,
}

impl Archive {
    fn new(open: impl Fn() -> Result<File> + Send + Sync + 'static) -> Self {
        Self {
            open: Box::new(open),
            zip: Mutex::new(None),
        }
    }

    pub(super) fn for_book(
        p: &Partition,
        book: &str,
        #[cfg(target_os = "android")] app: &AppHandle,
    ) -> Result<Arc<Self>> {
        let binding =
            p.db.prepare_cached(
                "SELECT f.uri,b.storage_mode='copy',f.fingerprint,f.modified_ns,f.permission_ref
             FROM file_bindings f JOIN local_books b ON f.book_id=b.id
             WHERE f.book_id=? AND f.status='ready'",
            )?
            .query_row([book], |row| {
                Ok(Binding {
                    dir: p.dir.clone(),
                    scope: p.scope.clone(),
                    book: book.to_owned(),
                    uri: row.get(0)?,
                    copy: row.get(1)?,
                    fingerprint: row.get(2)?,
                    modified_ns: row.get(3)?,
                    permission_ref: row.get(4)?,
                })
            })?;
        // Serialize only lookup and construction. Opening the file and reading
        // the directory remain lazy and use the per-archive lock.
        let mut cache = ARCHIVES
            .lock()
            .map_err(|_| anyhow::anyhow!("archive cache unavailable"))?;
        if let Some(archive) = cache.get(&binding).and_then(Weak::upgrade) {
            return Ok(archive);
        }
        // Forget superseded versions even while their old windows are live.
        cache.retain(|k, v| {
            v.strong_count() > 0
                && (k.dir != binding.dir || k.scope != binding.scope || k.book != binding.book)
        });
        let dir = binding.dir.clone();
        let uri = binding.uri.clone();
        let copy = binding.copy;
        #[cfg(target_os = "android")]
        let app = app.clone();
        let archive = Arc::new(Self::new(move || {
            open_archive(
                #[cfg(target_os = "android")]
                &app,
                &dir,
                &uri,
                copy,
            )
        }));
        cache.insert(binding, Arc::downgrade(&archive));
        Ok(archive)
    }
    pub(super) fn loader(self: &Arc<Self>, name: String) -> Loader {
        let archive = Arc::clone(self);
        Box::new(move || archive.page(&name))
    }

    fn page(&self, name: &str) -> Result<Resource> {
        let mut slot = self
            .zip
            .lock()
            .map_err(|_| anyhow::anyhow!("archive unavailable"))?;
        if slot.is_none() {
            // Reuse one small read buffer for the central directory and all
            // subsequent entries, including reads over Android descriptors.
            *slot = Some(ZipArchive::new(BufReader::new((self.open)()?))?);
        }
        let mut entry = slot.as_mut().expect("archive opened").by_name(name)?;
        let size = entry.size();
        ensure!(size <= MAX_PAGE_BYTES, "image too large");
        // Don't grow a full page buffer to probe for EOF. The extra read also
        // lets the ZIP reader check its CRC before releasing the shared cursor.
        let mut bytes = vec![0; size as usize];
        entry.read_exact(&mut bytes)?;
        ensure!(entry.read(&mut [0])? == 0, "incorrect image size");
        drop(entry);
        drop(slot);
        checked_image(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::Write,
        sync::atomic::{AtomicUsize, Ordering},
    };
    use zip::{ZipWriter, write::SimpleFileOptions};

    #[cfg(not(target_os = "android"))]
    #[test]
    fn windows_share_only_the_current_binding_until_the_last_loader_drops() -> Result<()> {
        let root = tempfile::tempdir()?;
        let open = |dir: &str| -> Result<Partition> {
            let p = Partition::open(&root.path().join(dir), "device")?;
            p.db.execute_batch(
                "INSERT INTO local_books(id,source_kind,stable_identity,title,format,created_at)
                 VALUES('b','local','b','Book','EPUB',0);
                 INSERT INTO file_bindings(book_id,uri,fingerprint) VALUES('b','a.zip','v1');",
            )?;
            Ok(p)
        };
        let p = open("one")?;
        let other = open("two")?;
        let first = Archive::for_book(&p, "b")?;
        let loader = first.loader("page".into());
        let weak = Arc::downgrade(&first);
        drop(first);
        let next = Archive::for_book(&p, "b")?;
        assert!(Arc::ptr_eq(&weak.upgrade().unwrap(), &next));
        assert!(!Arc::ptr_eq(&next, &Archive::for_book(&other, "b")?));
        p.db.execute("UPDATE file_bindings SET fingerprint='v2'", [])?;
        let rebound = Archive::for_book(&p, "b")?;
        assert!(!Arc::ptr_eq(&next, &rebound));
        p.db.execute("UPDATE file_bindings SET modified_ns=123", [])?;
        assert!(!Arc::ptr_eq(&rebound, &Archive::for_book(&p, "b")?));
        drop((next, loader));
        assert!(weak.upgrade().is_none());
        let latest = Archive::for_book(&p, "b")?;
        let weak = Arc::downgrade(&latest);
        drop(latest);
        assert!(weak.upgrade().is_none());
        Ok(())
    }

    #[test]
    fn opening_is_lazy_and_one_session_owns_one_archive() -> Result<()> {
        let mut zip = ZipWriter::new(tempfile::tempfile()?);
        let image = include_bytes!("../../icons/32x32.png").as_slice();
        for (name, bytes) in [
            ("1.jpg", image),
            ("2.png", image),
            ("incomplete.png", &image[..image.len() - 12]),
            ("bad.jpg", b"not an image".as_slice()),
        ] {
            zip.start_file(name, SimpleFileOptions::default())?;
            zip.write_all(bytes)?;
        }
        let file = zip.finish()?;
        let opens = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&opens);
        let cache = Arc::new(Archive::new(move || {
            count.fetch_add(1, Ordering::SeqCst);
            Ok(file.try_clone()?)
        }));
        let first = cache.loader("1.jpg".into());
        let last = cache.loader("2.png".into());
        assert_eq!(opens.load(Ordering::SeqCst), 0);
        assert_eq!(last()?.bytes, image);
        assert!(cache.page("incomplete.png").is_err());
        assert!(cache.page("bad.jpg").is_err());
        assert!(cache.page("absent").is_err());
        assert_eq!(first()?.mime, "image/png");
        assert_eq!(last()?.bytes, image);
        assert_eq!(opens.load(Ordering::SeqCst), 1);
        let weak = Arc::downgrade(&cache);
        drop((cache, first, last));
        assert!(weak.upgrade().is_none());
        Ok(())
    }
}
