use anyhow::{Context, Result, ensure};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, RwLock},
};
use uuid::Uuid;

pub const CSP: &str = "default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; img-src 'self'; font-src 'self'; style-src 'self' 'unsafe-inline'; sandbox allow-same-origin";
fn parse_url(url: &str) -> Option<(&str, &str)> {
    [
        "psreader://localhost/v3/",
        "http://psreader.localhost/v3/",
        "https://psreader.localhost/v3/",
    ]
    .iter()
    .find_map(|prefix| url.strip_prefix(prefix))?
    .split_once('/')
}

/// The only source URLs retained are those returned by the caller's
/// chapter-specific allowlist. No publisher links or styles survive.
pub fn sanitize_images(
    html: &str,
    resolve: impl Fn(&str) -> Option<String> + Send + Sync + 'static,
) -> String {
    ammonia::Builder::default()
        .url_schemes(HashSet::from(["psreader", "http", "https", "psimg"]))
        .url_relative(ammonia::UrlRelative::PassThrough)
        .rm_generic_attributes(&["style"])
        .attribute_filter(move |tag, attr, value| match (tag, attr) {
            ("img", "src") => resolve(value).map(std::borrow::Cow::Owned),
            (
                _,
                "src" | "href" | "srcset" | "cite" | "action" | "poster" | "background"
                | "longdesc",
            ) => None,
            _ => Some(std::borrow::Cow::Borrowed(value)),
        })
        .clean(html)
        .to_string()
}

pub fn image_index(src: &str) -> Option<usize> {
    src.strip_prefix("psimg:")?.parse().ok()
}

/// Image-only paragraphs keep the existing reader and FTS ordinals aligned.
pub fn illustrated_lines(html: &str) -> Vec<(String, Option<usize>)> {
    let fragment = scraper::Html::parse_fragment(html);
    let mut lines = Vec::new();
    let mut buf = String::new();
    let flush = |buf: &mut String, lines: &mut Vec<(String, Option<usize>)>| {
        if !buf.trim().is_empty() {
            lines.push((buf.trim().to_owned(), None));
        }
        buf.clear();
    };
    for node in fragment.root_element().descendants() {
        match node.value() {
            scraper::Node::Text(t) => {
                if node.prev_sibling().is_some_and(|n| {
                    n.value().as_element().is_some_and(|e| {
                        matches!(
                            e.name(),
                            "p" | "div"
                                | "li"
                                | "figure"
                                | "blockquote"
                                | "pre"
                                | "h1"
                                | "h2"
                                | "h3"
                                | "h4"
                                | "h5"
                                | "h6"
                        )
                    })
                }) {
                    flush(&mut buf, &mut lines);
                }
                buf.push_str(t);
            }
            scraper::Node::Element(e) => match e.name() {
                "img" => {
                    if let Some(i) = e.attr("src").and_then(image_index) {
                        flush(&mut buf, &mut lines);
                        lines.push((String::new(), Some(i)));
                    }
                }
                "p" | "div" | "li" | "figure" | "figcaption" | "blockquote" | "pre" | "br"
                | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => flush(&mut buf, &mut lines),
                _ => {}
            },
            _ => {}
        }
    }
    flush(&mut buf, &mut lines);
    lines
}
pub fn sanitize(html: &str) -> String {
    ammonia::Builder::default()
        .url_schemes(HashSet::new())
        .url_relative(ammonia::UrlRelative::Deny)
        .rm_generic_attributes(&["style"])
        .clean(html)
        .to_string()
}
#[derive(Clone)]
pub struct Resource {
    pub mime: String,
    pub bytes: Vec<u8>,
}
pub struct Response {
    pub body: Resource,
    pub headers: [(&'static str, &'static str); 3],
}
pub type Loader = Box<dyn Fn() -> Result<Resource> + Send + Sync>;
struct Session {
    lazy: HashMap<String, Loader>,
    book: String,
    resources: HashMap<String, Resource>,
}
#[derive(Default)]
struct State {
    sessions: HashMap<String, Arc<Session>>,
    denied: HashSet<String>,
}
#[derive(Default)]
pub struct ReaderHost(RwLock<State>);
fn valid(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 160
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
}
impl ReaderHost {
    pub fn open(&self, book: &str, resources: HashMap<String, Resource>) -> Result<String> {
        self.open_chapters(book, resources, None)
    }
    pub fn open_chapters(
        &self,
        book: &str,
        mut resources: HashMap<String, Resource>,
        images: Option<&str>,
    ) -> Result<String> {
        ensure!(!resources.is_empty() && !book.is_empty());
        for (key, r) in &mut resources {
            ensure!(valid(key));
            match r.mime.as_str() {
                "text/html" | "application/xhtml+xml" => {
                    let html = std::str::from_utf8(&r.bytes)?;
                    r.bytes = if let Some(token) = images {
                        let token = token.to_owned();
                        sanitize_images(html, move |src| {
                            let (t, key) = parse_url(src)?;
                            (t == token && valid(key)).then(|| src.to_string())
                        })
                    } else {
                        sanitize(html)
                    }
                    .into_bytes();
                    r.mime = "text/html".into();
                }
                "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "font/woff2"
                | "font/woff" | "font/ttf" | "font/otf" => {}
                _ => anyhow::bail!("unsupported media"),
            }
        }
        let mut state = self.0.write().unwrap();
        ensure!(!state.denied.contains(book));
        let token = Uuid::new_v4().simple().to_string();
        state.sessions.insert(
            token.clone(),
            Arc::new(Session {
                lazy: HashMap::new(),
                book: book.into(),
                resources,
            }),
        );
        Ok(token)
    }
    pub fn open_pages(&self, book: &str, lazy: HashMap<String, Loader>) -> Result<String> {
        ensure!(!book.is_empty() && !lazy.is_empty() && lazy.keys().all(|s| valid(s)));
        let mut state = self.0.write().unwrap();
        ensure!(!state.denied.contains(book));
        let token = Uuid::new_v4().simple().to_string();
        state.sessions.insert(
            token.clone(),
            Arc::new(Session {
                book: book.into(),
                lazy,
                resources: HashMap::new(),
            }),
        );
        Ok(token)
    }
    pub fn handle(&self, url: &str) -> Result<Response> {
        let (token, key) = parse_url(url).context("invalid request")?;
        ensure!(valid(token) && valid(key));
        // Clone only the session handle. Never pin the registry lock across I/O.
        let session = self
            .0
            .read()
            .unwrap()
            .sessions
            .get(token)
            .cloned()
            .context("session unavailable")?;
        let body = if let Some(load) = session.lazy.get(key) {
            let r = load()?;
            ensure!(matches!(
                r.mime.as_str(),
                "image/jpeg"
                    | "image/png"
                    | "image/webp"
                    | "image/gif"
                    | "font/ttf"
                    | "font/otf"
                    | "font/woff2"
            ));
            r
        } else {
            session
                .resources
                .get(key)
                .context("resource unavailable")?
                .clone()
        };
        ensure!(
            self.0
                .read()
                .unwrap()
                .sessions
                .get(token)
                .is_some_and(|current| Arc::ptr_eq(current, &session)),
            "revoked"
        );
        Ok(Response {
            body,
            headers: [
                ("Content-Security-Policy", CSP),
                ("Cache-Control", "no-store"),
                ("X-Content-Type-Options", "nosniff"),
            ],
        })
    }
    pub fn has_session(&self, token: &str) -> bool {
        self.0.read().unwrap().sessions.contains_key(token)
    }
    pub fn close(&self, token: &str) {
        self.0.write().unwrap().sessions.remove(token);
    }
    pub fn revoke_book_immediately(&self, book: &str) {
        let mut state = self.0.write().unwrap();
        state.denied.insert(book.into());
        state.sessions.retain(|_, s| s.book != book);
    }
    /// The caller must verify access under the reconciliation lock. Only new
    /// sessions are allowed through, never sessions removed during revocation.
    pub fn authorize_after_reconciliation(&self, book: &str) {
        self.0.write().unwrap().denied.remove(book);
    }
}
#[test]
fn protocol() {
    let host = ReaderHost::default();
    let res = |mime: &str| {
        HashMap::from([(
            "page".into(),
            Resource {
                mime: mime.into(),
                bytes: b"<script>evil()</script><p onclick='bad()'>safe</p>".to_vec(),
            },
        )])
    };
    for mime in ["image/svg+xml", "text/javascript", "text/html\r\nX: a"] {
        assert!(host.open("a", res(mime)).is_err());
    }
    let t = host.open("a", res("text/html")).unwrap();
    let url = format!("psreader://localhost/v3/{t}/page");
    assert!(host.handle(&url.replace(&t, "bad")).is_err());
    assert!(host.handle(&format!("{url}/..")).is_err());
    let resp = host.handle(&url).unwrap();
    assert_eq!(resp.body.bytes, b"<p>safe</p>");
    assert!(resp.headers[0].1.contains("script-src 'none'"));
    host.revoke_book_immediately("a");
    assert!(host.handle(&url).is_err());
    assert!(host.open("a", res("text/html")).is_err());
    host.authorize_after_reconciliation("a");
    assert!(host.open("a", res("text/html")).is_ok());
    assert!(host.handle(&url).is_err());
}

#[test]
fn revoke_while_read_is_in_flight_discards_response() -> Result<()> {
    let host = Arc::new(ReaderHost::default());
    let (send, recv) = std::sync::mpsc::channel();
    let (finish, wait) = std::sync::mpsc::channel();
    let wait = std::sync::Mutex::new(wait);
    let load: Loader = Box::new(move || {
        send.send(())?;
        wait.lock()
            .unwrap()
            .recv_timeout(std::time::Duration::from_secs(3))?;
        Ok(Resource {
            mime: "image/png".into(),
            bytes: vec![1],
        })
    });
    let token = host.open_pages("book", HashMap::from([("a".into(), load)]))?;
    let reader = host.clone();
    let worker =
        std::thread::spawn(move || reader.handle(&format!("psreader://localhost/v3/{token}/a")));
    recv.recv_timeout(std::time::Duration::from_secs(3))?;
    host.revoke_book_immediately("book");
    finish.send(())?;
    assert!(worker.join().unwrap().is_err());
    Ok(())
}

#[test]
fn repeated_inline_images_keep_their_exact_positions() {
    let html = sanitize_images(
        r#"<p>left<img src="a.png" onerror="bad()">right</p><img src="https://invalid/"><img src="a.png"><p>end</p>"#,
        |s| (s == "a.png").then(|| "psimg:0".into()),
    );
    assert!(!html.contains("onerror") && !html.contains("https:"));
    assert_eq!(
        illustrated_lines(&html),
        [
            ("left".into(), None),
            ("".into(), Some(0)),
            ("right".into(), None),
            ("".into(), Some(0)),
            ("end".into(), None)
        ]
    );
}
