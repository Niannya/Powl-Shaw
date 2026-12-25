use anyhow::{Context, Result, ensure};
use std::{
    collections::{HashMap, HashSet},
    sync::RwLock,
};
use uuid::Uuid;

pub const CSP: &str = "default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; img-src 'self'; font-src 'self'; style-src 'self' 'unsafe-inline'; sandbox allow-same-origin";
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
    sessions: HashMap<String, Session>,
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
    pub fn open(&self, book: &str, mut resources: HashMap<String, Resource>) -> Result<String> {
        ensure!(!resources.is_empty() && !book.is_empty());
        for (key, r) in &mut resources {
            ensure!(valid(key));
            match r.mime.as_str() {
                "text/html" | "application/xhtml+xml" => {
                    r.bytes = sanitize(std::str::from_utf8(&r.bytes)?).into_bytes();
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
            Session {
                lazy: HashMap::new(),
                book: book.into(),
                resources,
            },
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
            Session {
                book: book.into(),
                lazy,
                resources: HashMap::new(),
            },
        );
        Ok(token)
    }
    pub fn handle(&self, url: &str) -> Result<Response> {
        let (token, key) = [
            "psreader://localhost/v3/",
            "http://psreader.localhost/v3/",
            "https://psreader.localhost/v3/",
        ]
        .iter()
        .find_map(|prefix| url.strip_prefix(prefix))
        .and_then(|s| s.split_once('/'))
        .context("invalid request")?;
        ensure!(valid(token) && valid(key));
        let state = self.0.read().unwrap();
        let session = state.sessions.get(token).context("session unavailable")?;
        let body = if let Some(load) = session.lazy.get(key) {
            let r = load()?;
            ensure!(matches!(
                r.mime.as_str(),
                "image/jpeg" | "image/png" | "image/webp" | "image/gif"
            ));
            r
        } else {
            session
                .resources
                .get(key)
                .context("resource unavailable")?
                .clone()
        };
        Ok(Response {
            body,
            headers: [
                ("Content-Security-Policy", CSP),
                ("Cache-Control", "no-store"),
                ("X-Content-Type-Options", "nosniff"),
            ],
        })
    }
    pub fn close(&self, token: &str) {
        self.0.write().unwrap().sessions.remove(token);
    }
    pub fn revoke_book_immediately(&self, book: &str) {
        let mut state = self.0.write().unwrap();
        state.denied.insert(book.into());
        state.sessions.retain(|_, s| s.book != book);
    }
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
}
