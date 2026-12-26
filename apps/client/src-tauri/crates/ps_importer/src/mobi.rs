use super::*;
fn slice(b: &[u8], pos: usize, len: usize) -> Result<&[u8]> {
    b.get(pos..pos.checked_add(len).context("offset")?)
        .context("truncated record")
}
fn short(b: &[u8], p: usize) -> Result<usize> {
    Ok(u16::from_be_bytes(slice(b, p, 2)?.try_into()?) as usize)
}
fn long(b: &[u8], p: usize) -> Result<usize> {
    Ok(u32::from_be_bytes(slice(b, p, 4)?.try_into()?) as usize)
}
fn record(f: &mut File, offsets: &[u64], n: usize) -> Result<Vec<u8>> {
    let start = *offsets.get(n).context("record")?;
    let len = offsets.get(n + 1).context("end")? - start;
    ensure!(len <= PART);
    f.seek(SeekFrom::Start(start))?;
    let mut b = vec![0; len as usize];
    f.read_exact(&mut b)?;
    Ok(b)
}
fn palm(b: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        i += 1;
        match c {
            1..=8 => {
                out.extend_from_slice(slice(b, i, c as usize)?);
                i += c as usize;
            }
            0 | 9..=127 => out.push(c),
            128..=191 => {
                let pair = short(b, i - 1)?;
                i += 1;
                let dist = (pair >> 3) & 2047;
                ensure!((1..=out.len()).contains(&dist));
                for _ in 0..3 + (pair & 7) {
                    out.push(out[out.len() - dist]);
                }
            }
            _ => out.extend([b' ', c ^ 128]),
        }
        ensure!(out.len() <= 65536);
    }
    Ok(out)
}
struct Huff {
    prefix: [usize; 256],
    bounds: [(u64, u64); 33],
    dict: Vec<(bool, Vec<u8>)>,
}
impl Huff {
    fn load(f: &mut File, offsets: &[u64], first: usize, count: usize) -> Result<Self> {
        ensure!((2..=256).contains(&count) && first < offsets.len());
        let h = record(f, offsets, first)?;
        ensure!(h.starts_with(b"HUFF"));
        let (a, b) = (long(&h, 8)?, long(&h, 12)?);
        slice(&h, a, 1024)?;
        slice(&h, b, 256)?;
        let mut prefix = [0; 256];
        for (i, x) in prefix.iter_mut().enumerate() {
            *x = long(&h, a + i * 4)?;
        }
        let mut bounds = [(0, 0); 33];
        for i in 0..32 {
            let k = 31 - i;
            bounds[i + 1] = (
                (long(&h, b + i * 8)? as u64) << k,
                (((long(&h, b + i * 8 + 4)? as u64) + 1) << k) - 1,
            );
        }
        let mut dict = Vec::new();
        let mut size = 0;
        for n in first + 1..first + count {
            let d = record(f, offsets, n)?;
            ensure!(d.starts_with(b"CDIC"));
            let start = long(&d, 4)?;
            let total = long(&d, 8)?;
            let bits = long(&d, 12)?;
            ensure!(start <= d.len() && bits <= 16 && total <= 1_000_000 && total >= dict.len());
            for i in 0..(total - dict.len()).min(1 << bits) {
                let pos = start + short(&d, start + i * 2)?;
                let len = short(&d, pos)?;
                let data = slice(&d, pos + 2, len & 32767)?;
                size += data.len();
                ensure!(size <= PART as usize);
                dict.push((len & 32768 != 0, data.to_vec()));
            }
        }
        Ok(Self {
            prefix,
            bounds,
            dict,
        })
    }
    fn expand(&self, b: &[u8], out: &mut Vec<u8>, depth: usize, budget: &mut usize) -> Result<()> {
        ensure!(depth < 32);
        let mut bit = 0;
        while bit < b.len() * 8 {
            ensure!(*budget > 0);
            *budget -= 1;
            let mut word = [0; 8];
            let s = &b[bit / 8..];
            let n = s.len().min(5);
            word[..n].copy_from_slice(&s[..n]);
            let code = (u64::from_be_bytes(word) << (bit % 8)) >> 32;
            let x = self.prefix[(code >> 24) as usize];
            let mut len = x & 31;
            ensure!(len > 0);
            let max = if x & 128 != 0 {
                ((((x >> 8) as u64) + 1) << (32 - len)) - 1
            } else {
                while len <= 32 && code < self.bounds[len].0 {
                    len += 1;
                }
                ensure!(len <= 32);
                self.bounds[len].1
            };
            bit += len;
            if bit > b.len() * 8 {
                break;
            }
            ensure!(max >= code);
            let (literal, phrase) = self
                .dict
                .get(((max - code) >> (32 - len)) as usize)
                .context("phrase")?;
            if *literal {
                out.extend_from_slice(phrase);
            } else {
                self.expand(phrase, out, depth + 1, budget)?;
            }
            ensure!(out.len() <= 65536);
        }
        Ok(())
    }
}
fn strip(mut b: &[u8], flags: usize) -> Result<&[u8]> {
    for _ in 0..(flags >> 1).count_ones() {
        let mut len = 0;
        for (i, c) in b.iter().rev().take(4).enumerate() {
            len |= usize::from(c & 127) << (7 * i);
            if c & 128 != 0 {
                break;
            }
        }
        ensure!(len > 0 && len <= b.len());
        b = &b[..b.len() - len];
    }
    if flags & 1 != 0 {
        let len = usize::from(b.last().context("tail")? & 3) + 1;
        ensure!(b.len() >= len);
        b = &b[..b.len() - len];
    }
    Ok(b)
}
struct Header {
    offsets: Vec<u64>,
    head: Vec<u8>,
    header_len: usize,
    count: usize,
    first_image: Option<usize>,
}

fn read_header(f: &mut File) -> Result<Header> {
    f.rewind()?;
    let size = f.metadata()?.len();
    ensure!(size <= MAX);
    let mut h = [0; 78];
    f.read_exact(&mut h)?;
    ensure!(&h[60..68] == b"BOOKMOBI");
    let n = short(&h, 76)?;
    let mut table = vec![0; n * 8];
    f.read_exact(&mut table)?;
    let mut offsets = Vec::with_capacity(n + 1);
    for entry in table.as_chunks::<8>().0 {
        offsets.push(long(entry, 0)? as u64);
    }
    offsets.push(size);
    ensure!(n > 0 && offsets[0] >= (78 + n * 8) as u64 && offsets.is_sorted());
    let head = record(f, &offsets, 0)?;
    ensure!(short(&head, 12)? == 0, "import_drm_protected");
    ensure!(slice(&head, 16, 4)? == b"MOBI", "invalid MOBI header");
    let header_len = long(&head, 20)?;
    ensure!(header_len <= head.len().saturating_sub(16));
    let count = short(&head, 8)?;
    ensure!(count < n);
    // The MOBI header starts after the 16-byte PalmDOC header. The image
    // base at byte 108 exists independently of the optional EXTH metadata.
    let first_image = if header_len >= 96 {
        Some(long(&head, 108)?).filter(|&i| i > count && i < n)
    } else {
        None
    };
    Ok(Header {
        offsets,
        head,
        header_len,
        count,
        first_image,
    })
}

const IMAGE_KEY: &str = "mobi-image:";

/// Reopen a page using the same record table and DRM checks as import.
pub fn read_mobi_image(f: &mut File, key: &str) -> Result<Vec<u8>> {
    let index: usize = key
        .strip_prefix(IMAGE_KEY)
        .context("MOBI image key")?
        .parse()?;
    let header = read_header(f)?;
    ensure!(
        index >= header.first_image.context("MOBI images")? && index < header.offsets.len() - 1
    );
    let bytes = record(f, &header.offsets, index)?;
    ps_reader_host::image_mime(&bytes)?;
    Ok(bytes)
}

pub(super) fn parse(f: &mut File, sink: &mut Sink) -> Result<Meta> {
    let Header {
        offsets,
        head,
        header_len,
        count,
        first_image,
    } = read_header(f)?;
    let n = offsets.len() - 1;
    let declared = long(&head, 4)? as u64;
    let codepage = long(&head, 28)?;
    let encoding = |s: &[u8]| match codepage {
        1252 => encoding_rs::WINDOWS_1252,
        65001 => encoding_rs::UTF_8,
        _ if std::str::from_utf8(s).is_err_and(|e| e.error_len().is_some()) => encoding_rs::GB18030,
        _ => encoding_rs::UTF_8,
    };
    let decode = |s: &[u8]| encoding(s).decode(s).0.trim_end_matches('\0').to_owned();
    let mut meta = Meta {
        title: decode(slice(&head, long(&head, 84)?, long(&head, 88)?)?),
        ..Meta::default()
    };
    if header_len >= 116 && long(&head, 128)? & 64 != 0 {
        let start = 16 + header_len;
        ensure!(slice(&head, start, 4)? == b"EXTH");
        let exth = slice(&head, start, long(&head, start + 4)?)?;
        let mut pos = 12;
        let fields = long(exth, 8)?;
        ensure!(fields <= 10000);
        let mut image = [None, None];
        for _ in 0..fields {
            let tag = long(exth, pos)?;
            let len = long(exth, pos + 4)?;
            ensure!(len >= 8);
            let data = slice(exth, pos + 8, len - 8)?;
            pos += len;
            match tag {
                100 => meta.author = decode(data),
                101 => meta.publisher = decode(data),
                103 => meta.description = decode(data),
                104 => meta.isbn = decode(data),
                503 => meta.title = decode(data),
                524 => meta.language = decode(data),
                201 | 202 if data.len() == 4 => {
                    let offset = long(data, 0)?;
                    if let Some(index) = first_image.and_then(|first| first.checked_add(offset))
                        && index < n
                    {
                        image[tag - 201] = Some(index);
                    }
                }
                _ => {}
            }
        }
        // EXTH order is arbitrary. Try the full-size cover before the thumbnail.
        meta.cover = image
            .into_iter()
            .flatten()
            .find_map(|index| record(f, &offsets, index).and_then(decode_cover).ok());
    }
    let flags = if header_len >= 228 {
        short(&head, 242)?
    } else {
        0
    };
    let compression = short(&head, 0)?;
    let huff = if compression == 17480 {
        Some(Huff::load(
            f,
            &offsets,
            long(&head, 112)?,
            long(&head, 116)?,
        )?)
    } else {
        None
    };
    let mut body_decoder = None;
    let mut chapters = Chapters::new()?;
    let mut text = Vec::new();
    let mut total = 0u64;
    for i in 1..=count {
        let raw = record(f, &offsets, i)?;
        let data = strip(&raw, flags)?;
        let mut out = Vec::new();
        match compression {
            1 => out.extend_from_slice(data),
            2 => out = palm(data)?,
            17480 => huff
                .as_ref()
                .context("dictionary")?
                .expand(data, &mut out, 0, &mut 200000)?,
            _ => bail!("compression"),
        }
        total += out.len() as u64;
        // Raw records are already bounded by PART. Keep the tighter
        // expansion cap for PalmDOC and HUFF/CDIC records.
        ensure!(total <= MAX && (compression == 1 || out.len() <= 65536));
        // A few writers report characters instead of bytes. Never discard
        // printable content based on a short length alone. Account for all
        // expanded bytes before removing final record padding.
        if i == count {
            let keep = declared.saturating_sub(total - out.len() as u64) as usize;
            if declared != 0
                && keep < out.len()
                && out[keep..]
                    .iter()
                    .all(|b| b.is_ascii_whitespace() || matches!(*b, 0 | 0x1a | 0xff))
            {
                out.truncate(keep);
            }
            while out.last() == Some(&0) {
                out.pop();
            }
        }
        text.extend(out);
        const WINDOW: usize = 1024 * 1024;
        let mut section = 0;
        while text.len() >= WINDOW || (i == count && !text.is_empty()) {
            let last = i == count && text.len() <= WINDOW;
            let end = if last {
                text.len()
            } else {
                boundary(&text[..WINDOW])
            };
            // An ASCII-only preface is not evidence for a nonstandard code
            // page. Defer the UTF-8 / GB18030 choice until there is evidence.
            let html = if body_decoder.is_none()
                && !matches!(codepage, 1252 | 65001)
                && text[..end].is_ascii()
            {
                std::borrow::Cow::Borrowed(std::str::from_utf8(&text[..end])?)
            } else {
                let decoder = body_decoder
                    .get_or_insert_with(|| encoding(&text[..end]).new_decoder_with_bom_removal());
                let cap = decoder
                    .max_utf8_buffer_length(end)
                    .context("mobi decode buffer overflow")?;
                let mut html = String::with_capacity(cap);
                let (result, _, _) = decoder.decode_to_string(&text[..end], &mut html, last);
                ensure!(
                    matches!(result, encoding_rs::CoderResult::InputEmpty),
                    "mobi decode truncated"
                );
                std::borrow::Cow::Owned(html)
            };
            chapters.parse_html(&html, sink, &meta.title, i, &mut section)?;
            text.drain(..end);
        }
    }
    if sink.n == 0
        && let Some(first) = first_image
    {
        // recindex is one-based relative to the first image, not an absolute
        // PalmDB record. Never substitute an unrelated cover or thumbnail.
        let mut seen = std::collections::HashSet::new();
        for reference in chapters.images {
            let index = first + usize::from(reference) - 1;
            if index >= n || !seen.insert(index) {
                continue;
            }
            let Ok(page) = record(f, &offsets, index).and_then(decode_raster) else {
                continue;
            };
            if meta.cover.is_none() && thumbnail_height(&page, 480) <= 8192 {
                meta.cover = Some(page);
            }
            let key = format!("{IMAGE_KEY}{index}");
            let title = format!("第 {} 页", sink.n + 1);
            sink.chapter(&key, &title, "", &[], true)?;
        }
    }
    Ok(meta)
}

// Prefer a page or paragraph boundary. Image-only books may only have void
// tags, in which case keep a partial tag for the following decode window.
fn boundary(text: &[u8]) -> usize {
    let rfind = |tag: &[u8]| {
        text.windows(tag.len())
            .rposition(|w| w.eq_ignore_ascii_case(tag))
            .filter(|p| *p > 0)
    };
    rfind(b"<mbp:pagebreak")
        .or_else(|| rfind(b"</p>").map(|p| p + 4))
        .or_else(|| text.iter().rposition(|b| *b == b'>').map(|p| p + 1))
        .or_else(|| rfind(b"<"))
        .unwrap_or(text.len())
}

const CHAPTER_BYTES: usize = 64 * 1024;

struct Chapters {
    head: regex::Regex,
    breaks: regex::Regex,
    headings: regex::Regex,
    heading_layout: Option<bool>,
    images: Vec<u16>,
}

impl Chapters {
    fn new() -> Result<Self> {
        Ok(Self {
            head: regex::Regex::new(r"(?is)<head\b.*?</head\s*>")?,
            breaks: regex::Regex::new(r"(?i)</?mbp:pagebreak[^>]*>")?,
            headings: regex::Regex::new(r"(?i)<h[1-6]\b")?,
            heading_layout: None,
            images: Vec::new(),
        })
    }

    fn parse_html(
        &mut self,
        html: &str,
        sink: &mut Sink,
        book: &str,
        record: usize,
        section: &mut usize,
    ) -> Result<()> {
        let mut store = |clean: &str, lines: &[String]| -> Result<()> {
            if !lines.iter().any(|s| has_visible_text(s)) {
                return Ok(());
            }
            let key = if *section == 0 {
                format!("part-{record}")
            } else {
                format!("part-{record}-{section}")
            };
            let title = archive::text::opening(lines).unwrap_or_else(|| book.to_owned());
            sink.insert_clean(&key, &title, clean, lines, false)?;
            *section += 1;
            Ok(())
        };
        // Heading-led Kindle fragments use headings as chapter delimiters
        // and hard breaks as separate lines. Decide once, before windowing
        // can put an interior heading at the start of a later window.
        let start = html.trim_start();
        if self.heading_layout.is_none() && !start.is_empty() {
            self.heading_layout = Some(self.headings.find(start).is_some_and(|m| m.start() == 0));
        }
        let heading_layout = self.heading_layout == Some(true);
        for part in self.breaks.split(&self.head.replace_all(html, "")) {
            let clean = ps_reader_host::sanitize_images(part, |_| None);
            let mut offset = 0;
            if heading_layout {
                for heading in self.headings.find_iter(&clean) {
                    store_section(&clean[offset..heading.start()], true, &mut store)?;
                    offset = heading.start();
                }
            }
            store_section(&clean[offset..], heading_layout, &mut store)?;
        }
        // Sanitization removes recindex. Only consult the original markup
        // for record numbers while an image-only fallback is still possible.
        if sink.n == 0 && self.images.len() < u16::MAX as usize {
            collect_image_records(html, &mut self.images);
        }
        Ok(())
    }
}

fn store_section(
    html: &str,
    heading_layout: bool,
    store: &mut impl FnMut(&str, &[String]) -> Result<()>,
) -> Result<()> {
    if html.is_empty() {
        return Ok(());
    }
    let paragraphs = ps_reader_host::illustrated_lines(html)
        .into_iter()
        .map(|(text, _)| text)
        .collect::<Vec<_>>();
    if !heading_layout && paragraphs.iter().all(|p| p.len() <= CHAPTER_BYTES) {
        return store(html, &paragraphs);
    }
    let mut lines = Vec::new();
    let mut bytes = 0;
    for mut line in paragraphs
        .iter()
        .flat_map(|p| p.split(|c| heading_layout && c == '\n'))
    {
        while !line.is_empty() {
            if !lines.is_empty() && bytes + line.len() > CHAPTER_BYTES {
                store(&Sink::plain_html(&lines), &lines)?;
                lines.clear();
                bytes = 0;
            }
            let end = line.floor_char_boundary(CHAPTER_BYTES.min(line.len()));
            let (part, rest) = line.split_at(end);
            lines.push(part.to_owned());
            bytes += part.len();
            line = rest;
        }
    }
    store(&Sink::plain_html(&lines), &lines)
}

fn collect_image_records(html: &str, images: &mut Vec<u16>) {
    let doc = scraper::Html::parse_document(html);
    let mut pending = vec![*doc.root_element()];
    while let Some(node) = pending.pop() {
        let Some(el) = node.value().as_element() else {
            continue;
        };
        match el.name() {
            "head" | "script" | "style" | "iframe" | "object" | "template" | "noscript" | "svg" => {
            }
            "img" => {
                // An unquoted recindex can include the closing slash.
                if let Some(index) = el
                    .attr("recindex")
                    .and_then(|v| v.trim().trim_end_matches('/').parse::<u16>().ok())
                    && index > 0
                {
                    images.push(index);
                    if images.len() == u16::MAX as usize {
                        break;
                    }
                }
            }
            _ => pending.extend(node.children().rev()),
        }
    }
}
#[test]
fn palm_backreference() {
    assert_eq!(palm(b"abc\x80\x18\xc1").unwrap(), b"abcabc A");
    assert!(palm(b"\x80\x00").is_err());
}
#[test]
fn dictionary() {
    let mut h = Huff {
        prefix: [0x88; 256],
        bounds: [(0, 0); 33],
        dict: vec![(true, b"word".to_vec())],
    };
    let mut out = vec![];
    h.expand(&[0], &mut out, 0, &mut 100).unwrap();
    assert_eq!(out, b"word");
    h.dict[0] = (false, vec![0]);
    assert!(h.expand(&[0], &mut out, 0, &mut 100).is_err());
}
