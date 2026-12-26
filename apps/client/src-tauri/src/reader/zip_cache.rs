use super::{checked_image, open_archive};
use anyhow::{Result, ensure};
use ps_db::Partition;
use ps_reader_host::{Loader, Resource};
use std::{
    fs::File,
    io::Read,
    sync::{Arc, Mutex},
};
#[cfg(target_os = "android")]
use tauri::AppHandle;
use zip::ZipArchive;

const MAX_PAGE_BYTES: u64 = 32 << 20;

// Readers of a book share a single central directory and seek cursor. No decoded
// pixels are retained. Dropping the last loader releases the archive and its FD.
pub(super) struct Archive {
    open: Box<dyn Fn() -> Result<File> + Send + Sync>,
    zip: Mutex<Option<ZipArchive<File>>>,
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
        let (uri, copy) = p.db.query_row(
            "SELECT uri, storage_mode='copy' FROM file_bindings JOIN local_books ON book_id=id
             WHERE book_id=? AND file_bindings.status='ready'",
            [book],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?)),
        )?;
        let dir = p.dir.clone();
        #[cfg(target_os = "android")]
        let app = app.clone();
        Ok(Arc::new(Self::new(move || {
            open_archive(
                #[cfg(target_os = "android")]
                &app,
                &dir,
                &uri,
                copy,
            )
        })))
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
            *slot = Some(ZipArchive::new((self.open)()?)?);
        }
        let entry = slot.as_mut().expect("archive opened").by_name(name)?;
        ensure!(entry.size() <= MAX_PAGE_BYTES, "image too large");
        let mut bytes = Vec::with_capacity(entry.size() as usize);
        entry.take(MAX_PAGE_BYTES + 1).read_to_end(&mut bytes)?;
        drop(slot);
        ensure!(bytes.len() as u64 <= MAX_PAGE_BYTES);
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

    #[test]
    fn opening_is_lazy_and_one_session_owns_one_archive() -> Result<()> {
        let mut zip = ZipWriter::new(tempfile::tempfile()?);
        let mut image = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01".to_vec();
        image.resize(37, 0);
        image.extend_from_slice(b"IDAT\0\0\0\0");
        for (name, bytes) in [
            ("1.jpg", image.as_slice()),
            ("2.png", &image),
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
        assert!(cache.page("bad.jpg").is_err());
        assert!(cache.page("absent").is_err());
        assert_eq!(first()?.mime, "image/png");
        assert_eq!(opens.load(Ordering::SeqCst), 1);
        let weak = Arc::downgrade(&cache);
        drop((cache, first, last));
        assert!(weak.upgrade().is_none());
        Ok(())
    }
}
