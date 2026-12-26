//! One coordinate system for indexed text, inline notes and the reader.
//! Keep ruby pronunciation out of the selectable text and count each bound
//! image as one paragraph, even when it repeats an earlier asset.
use ego_tree::iter::Edge;
use scraper::Node;

pub fn illustrated_lines(html: &str) -> Vec<(String, Option<usize>)> {
    let fragment = scraper::Html::parse_fragment(html);
    let mut lines = Lines::default();
    for edge in fragment.root_element().traverse() {
        match edge {
            Edge::Open(n) => match n.value() {
                Node::Text(t) => lines.text(t),
                Node::Element(e) => {
                    lines.open(e.name());
                    if e.name() == "img"
                        && lines.skip == 0
                        && let Some(i) = e.attr("src").and_then(super::image_index)
                    {
                        lines.flush();
                        lines.out.push((String::new(), Some(i)));
                    }
                }
                _ => {}
            },
            Edge::Close(n) => {
                if let Some(e) = n.value().as_element() {
                    lines.close(e.name())
                }
            }
        }
    }
    lines.finish()
}

fn is_block(tag: &str) -> bool {
    matches!(
        tag,
        "address"
            | "article"
            | "aside"
            | "blockquote"
            | "body"
            | "caption"
            | "center"
            | "dd"
            | "details"
            | "div"
            | "dl"
            | "dt"
            | "fieldset"
            | "figcaption"
            | "figure"
            | "footer"
            | "form"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "header"
            | "hgroup"
            | "hr"
            | "li"
            | "main"
            | "nav"
            | "ol"
            | "p"
            | "pre"
            | "section"
            | "summary"
            | "table"
            | "tbody"
            | "td"
            | "tfoot"
            | "th"
            | "thead"
            | "tr"
            | "ul"
    )
}
fn is_skipped(tag: &str) -> bool {
    matches!(tag, "script" | "style" | "template" | "rt" | "rp" | "rtc")
}
fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0c')
}
/// 源文件在汉字、假名之间折行时，折行处不应多出空格。
fn is_wide(c: char) -> bool {
    matches!(c as u32,
        0x2014 | 0x2018..=0x201D | 0x2026 | 0x2E80..=0xA4CF | 0xF900..=0xFAFF
        | 0xFE30..=0xFE4F | 0xFF00..=0xFFEF | 0x20000..=0x3FFFF)
}

#[derive(Default)]
struct Lines {
    out: Vec<(String, Option<usize>)>,
    buf: String,
    gap: Option<bool>,
    pre: usize,
    skip: usize,
}
impl Lines {
    fn open(&mut self, tag: &str) {
        if self.skip > 0 || is_skipped(tag) {
            self.skip += 1;
        } else if tag == "br" {
            self.line_break();
        } else if is_block(tag) {
            self.flush();
            self.pre += usize::from(tag == "pre");
        }
    }
    fn close(&mut self, tag: &str) {
        if self.skip > 0 {
            self.skip -= 1;
        } else if is_block(tag) {
            self.flush();
            if tag == "pre" {
                self.pre = self.pre.saturating_sub(1);
            }
        }
    }
    fn line_break(&mut self) {
        self.gap = None;
        if self.pre == 0 && self.buf.ends_with('\n') {
            self.flush();
        } else {
            self.buf.push('\n');
        }
    }
    fn text(&mut self, s: &str) {
        if self.skip > 0 {
            return;
        }
        if self.pre > 0 {
            self.buf.push_str(s);
            return;
        }
        for c in s.chars() {
            if is_space(c) {
                let newline = self.gap.unwrap_or(false) || c == '\n';
                self.gap = Some(newline);
                continue;
            }
            if let Some(newline) = self.gap.take()
                && let Some(last) = self.buf.chars().next_back()
                && last != '\n'
                && !(newline && is_wide(last) && is_wide(c))
            {
                self.buf.push(' ');
            }
            self.buf.push(c);
        }
    }
    fn flush(&mut self) {
        self.gap = None;
        let line = if self.pre > 0 {
            self.buf.trim_matches(['\n', '\r']).trim_end()
        } else {
            self.buf.trim()
        };
        if !line.trim().is_empty() {
            self.out.push((line.to_owned(), None));
        }
        self.buf.clear();
    }
    fn finish(mut self) -> Vec<(String, Option<usize>)> {
        self.flush();
        self.out
    }
}
