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
pub(super) fn parse(f: &mut File, sink: &mut Sink) -> Result<Meta> {
    let mut h = [0; 78];
    f.read_exact(&mut h)?;
    ensure!(&h[60..68] == b"BOOKMOBI");
    let n = short(&h, 76)?;
    let mut offsets = Vec::with_capacity(n + 1);
    for _ in 0..n {
        let mut e = [0; 8];
        f.read_exact(&mut e)?;
        offsets.push(long(&e, 0)? as u64);
    }
    offsets.push(f.metadata()?.len());
    ensure!(offsets.is_sorted());
    let head = record(f, &offsets, 0)?;
    ensure!(
        slice(&head, 16, 4)? == b"MOBI" && short(&head, 12)? == 0,
        "unsupported or protected book"
    );
    let header_len = long(&head, 20)?;
    ensure!(header_len <= head.len().saturating_sub(16));
    let count = short(&head, 8)?;
    ensure!(count < n);
    let enc = match long(&head, 28)? {
        1252 => encoding_rs::WINDOWS_1252,
        65001 => encoding_rs::UTF_8,
        _ => bail!("unsupported encoding"),
    };
    let decode = |s: &[u8]| enc.decode(s).0.into_owned();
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
        let first_image = long(&head, 108)?;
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
                201 | 202 if data.len() == 4 && first_image != u32::MAX as usize => {
                    let offset = long(data, 0)?;
                    if offset != u32::MAX as usize
                        && let Some(index) = first_image.checked_add(offset)
                        && index > count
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
    let mut body_decoder = enc.new_decoder_without_bom_handling();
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
        ensure!(total <= MAX && out.len() <= 65536);
        text.extend(out);
        if i == count || text.len() >= 1024 * 1024 {
            let end = if i == count {
                text.len()
            } else {
                boundary(&text)
            };
            let cap = body_decoder
                .max_utf8_buffer_length(end)
                .context("mobi decode buffer overflow")?;
            let mut html = String::with_capacity(cap);
            let (result, _, _) = body_decoder.decode_to_string(&text[..end], &mut html, i == count);
            ensure!(
                matches!(result, encoding_rs::CoderResult::InputEmpty),
                "mobi decode truncated"
            );
            chapters(sink, &format!("part-{i}"), &meta.title, &html)?;
            text.drain(..end);
        }
    }
    Ok(meta)
}
/// 优先在分页符、其次在段落结尾处切开，避免一段话落进两章。
fn boundary(text: &[u8]) -> usize {
    let rfind = |tag: &[u8]| {
        text.windows(tag.len())
            .rposition(|w| w.eq_ignore_ascii_case(tag))
            .filter(|p| *p > 0)
    };
    rfind(b"<mbp:pagebreak")
        .or_else(|| rfind(b"</p>").map(|p| p + 4))
        .or_else(|| text.iter().rposition(|b| *b == b'>').map(|p| p + 1))
        .unwrap_or(text.len())
}
/// Preserve the original record key for the first section.
fn chapters(sink: &mut Sink, key: &str, book: &str, html: &str) -> Result<()> {
    let breaks = regex::Regex::new(r"(?i)</?mbp:pagebreak[^>]*>")?;
    let head = regex::Regex::new(r"(?is)<head\b.*?</head\s*>")?;
    let mut n = 0;
    for part in breaks.split(&head.replace_all(html, "")) {
        let clean = ps_reader_host::sanitize(part);
        let lines = ps_reader_host::illustrated_lines(&clean)
            .into_iter()
            .map(|(s, _)| s)
            .collect::<Vec<_>>();
        if lines.is_empty() {
            continue;
        }
        let title = archive::text::opening(&lines).unwrap_or_else(|| book.to_owned());
        let key = if n == 0 {
            key.to_owned()
        } else {
            format!("{key}-{n}")
        };
        sink.insert_clean(&key, &title, &clean, &lines, false)?;
        n += 1;
    }
    Ok(())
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
