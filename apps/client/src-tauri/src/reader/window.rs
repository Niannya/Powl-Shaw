//! Directory entries carry no book text. Each loaded chapter owns just its
//! own lazy images so flipping forward cannot invalidate the previous page.
use super::*;

fn prefix(book: &str) -> String {
    format!("window:{}:{book}:", book.len())
}

fn contents(p: &Partition, book: &str) -> Result<(Vec<V>, bool)> {
    let mut query = p.db.prepare_cached(
        "SELECT ordinal,coalesce(stable_chapter_key,href),coalesce(title,''),kind
         FROM spine_items WHERE book_id=? ORDER BY ordinal",
    )?;
    let mut rows = query.query([book])?;
    let mut toc = Vec::new();
    let mut comic = true;
    while let Some(row) = rows.next()? {
        comic &= row.get_ref(3)?.as_str()? == "comic_page";
        toc.push(json!({"index":row.get::<_,u64>(0)?, "key":row.get_ref(1)?.as_str()?, "title":row.get_ref(2)?.as_str()?}));
    }
    Ok((toc, comic))
}

impl Client {
    pub(super) fn release_book_windows(&mut self, book: &str) {
        let start = prefix(book);
        self.sessions.retain(|name, token| {
            if name.starts_with(&start) {
                self.host.close(token);
                false
            } else {
                true
            }
        });
    }

    pub fn release_window(&mut self, book: &str, token: &str) {
        let key = format!("{}{token}", prefix(book));
        if let Some(active) = self.sessions.remove(&key) {
            self.host.close(&active);
        }
    }

    pub fn load_window(
        &mut self,
        book: &str,
        #[cfg(target_os = "android")] app: &AppHandle,
        request: &V,
    ) -> Result<V> {
        let mut view = json!({});
        let selected = match text(request, "mode")? {
            "open" | "contents" => {
                let (toc, comic) = contents(self.part(book)?, book)?;
                if request["mode"] == "contents" {
                    self.part(book)?;
                    view["toc"] = V::Array(toc);
                    return Ok(view);
                }
                let target = request["chapterKey"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .and_then(|key| toc.iter().find(|ch| ch["key"] == key))
                    .or_else(|| toc.iter().find(|ch| ch["index"] == request["chapterIndex"]))
                    .or_else(|| toc.first())
                    .context("empty book")?;
                // Comic readers need every page URL for spreads, strips and thumbnails.
                // They contain no decoded pixels and share a single lazy archive.
                if comic {
                    None
                } else {
                    let index = target["index"].as_u64().context("chapter index")?;
                    view["toc"] = V::Array(toc);
                    Some(index)
                }
            }
            "chapter" => Some(request["chapterIndex"].as_u64().context("chapter index")?),
            _ => anyhow::bail!("invalid reader window"),
        };
        let (chapters, token) = self.load_spine(
            book,
            #[cfg(target_os = "android")]
            app,
            selected,
        )?;
        ensure!(
            chapters.as_array().is_some_and(|v| !v.is_empty()),
            "missing chapter"
        );
        if let Some(token) = token {
            self.sessions
                .insert(format!("{}{token}", prefix(book)), token.clone());
            view["windowId"] = V::String(token);
        }
        view["chapters"] = chapters;
        Ok(view)
    }

    // Compatibility for older callers expecting an array and a single image session.
    pub fn chapters(
        &mut self,
        book: &str,
        #[cfg(target_os = "android")] app: &AppHandle,
        index: Option<u64>,
    ) -> Result<V> {
        let (chapters, token) = self.load_spine(
            book,
            #[cfg(target_os = "android")]
            app,
            index,
        )?;
        if let Some(token) = token
            && let Some(old) = self.sessions.insert(format!("pages:{book}"), token)
        {
            self.host.close(&old);
        }
        Ok(chapters)
    }
}
