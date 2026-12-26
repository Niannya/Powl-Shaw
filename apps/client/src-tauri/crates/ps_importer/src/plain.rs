use super::*;
use std::sync::OnceLock;
const CHUNK_SPLIT_BYTES: usize = 1024 * 1024;
fn heading_regex() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(
            r"(?i)^(?:第\s*[零〇两兩一二三四五六七八九十百千万萬0-9０-９]+\s*[部卷章节節回篇幕]|#{1,6}\s+\S|卷[零〇两一二三四五六七八九十百千万0-9]+(?:$|[\s:：·\-—、.])|(?:序章|序言|楔子|前言|引言|后记|尾声|番外篇?|终章)(?:$|[\s:：·\-—0-9零〇两一二三四五六七八九十])|chapter\s+(?:\d+|[ivxlcdm]+)(?:$|[\s:：.\-—])|(?:prologue|epilogue)(?:$|\s*[:：\-—]|\s+(?:\d+|[ivxlcdm]+)(?:$|[\s:：.\-—])))",
        )
        .expect("valid heading regex")
    })
}

fn is_txt_heading(s: &str) -> bool {
    let char_count = s.chars().count();
    if char_count == 0 || char_count > 80 {
        return false;
    }
    if s.ends_with(['。', '，', ',', '；', ';', '”', '’', '」', '』']) {
        return false;
    }
    if s.contains(['。', '“', '”', '「', '」', '『', '』']) {
        return false;
    }
    heading_regex().is_match(s)
}

fn parse_md_chapter_heading(raw: &str) -> Option<String> {
    let trimmed = raw.trim_start_matches(' ');
    if raw.len() - trimmed.len() > 3 {
        return None;
    }
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    if !(1..=3).contains(&hashes) {
        return None;
    }
    let rest = &trimmed[hashes..];
    if !rest.starts_with([' ', '\t']) {
        return None;
    }
    let title = rest.trim().trim_end_matches('#').trim();
    if title.is_empty() {
        return None;
    }
    Some(title.chars().take(100).collect())
}

fn parse_fence_open(raw: &str) -> Option<(u8, usize)> {
    let trimmed = raw.trim_start_matches(' ');
    if raw.len() - trimmed.len() > 3 {
        return None;
    }
    let first = *trimmed.as_bytes().first()?;
    if first != b'`' && first != b'~' {
        return None;
    }
    let count = trimmed.bytes().take_while(|&b| b == first).count();
    if count < 3 {
        return None;
    }
    let info = &trimmed[count..];
    if first == b'`' && info.as_bytes().contains(&b'`') {
        return None;
    }
    Some((first, count))
}

fn is_fence_close(raw: &str, fence_char: u8, fence_len: usize) -> bool {
    let trimmed = raw.trim_start_matches(' ');
    if raw.len() - trimmed.len() > 3 {
        return false;
    }
    let count = trimmed.bytes().take_while(|&b| b == fence_char).count();
    count >= fence_len && trimmed[count..].trim().is_empty()
}

fn is_md_block_start(s: &str) -> bool {
    if s.starts_with("####") || s.starts_with("> ") || s == ">" {
        return true;
    }
    if s.starts_with("- ") || s.starts_with("* ") || s.starts_with("+ ") {
        return true;
    }
    let digits = s.bytes().take_while(|b| b.is_ascii_digit()).count();
    digits > 0 && s[digits..].starts_with(". ")
}

fn format_chunk_title(base: &str, part: usize) -> String {
    if part <= 1 {
        base.to_owned()
    } else {
        format!("{base} ({part})")
    }
}

// Fresh imports discover boundaries. Restore and re-decode replay the stored
// paragraph counts, even if the new encoding changes heading recognition.
pub(super) struct TxtChapters<R> {
    lines: txt::TextLines<R>,
    pending: Option<txt::TextLine>,
    base_title: String,
    part: usize,
    size: usize,
}

impl<R: BufRead> TxtChapters<R> {
    pub fn new(reader: R) -> Self {
        Self {
            lines: txt::TextLines::new(reader),
            pending: None,
            base_title: String::new(),
            part: 0,
            size: 0,
        }
    }

    fn next_line(&mut self) -> Result<Option<txt::TextLine>> {
        if let Some(line) = self.pending.take() {
            return Ok(Some(line));
        }
        let mut indent_bytes = 0;
        while let Some(mut line) = self.lines.next()? {
            ensure!(!line.text.contains('\0'), "invalid TXT encoding");
            // A discarded prefix of whitespace doesn't turn the first visible
            // text into a continuation. Keep counting its bytes for part splits.
            if indent_bytes != 0 {
                line.continuation = false;
                line.len += indent_bytes;
            }
            if !line.trimmed().is_empty() {
                return Ok(Some(line));
            }
            indent_bytes = if line.more { line.len } else { 0 };
        }
        Ok(None)
    }

    fn read(&mut self, count: Option<usize>) -> Result<Option<(String, Vec<String>)>> {
        let mut lines = Vec::new();
        while let Some(line) = self.next_line()? {
            let s = line.trimmed();
            let heading = !line.continuation && !line.more && is_txt_heading(s);
            if lines.is_empty() {
                if self.part == 0
                    || heading
                    || (!line.continuation && self.size < CHUNK_SPLIT_BYTES)
                {
                    self.base_title = s.trim_start_matches('#').trim().chars().take(100).collect();
                    self.part = 1;
                } else if !line.continuation {
                    self.part += 1;
                }
                self.size = 0;
            } else if count.is_none() && (heading || self.size >= CHUNK_SPLIT_BYTES) {
                self.pending = Some(line);
                break;
            }
            self.size += line.len;
            lines.push(s.to_owned());
            if count == Some(lines.len()) {
                break;
            }
        }
        ensure!(count.is_none_or(|n| n == lines.len()), "TXT layout changed");
        Ok((!lines.is_empty()).then(|| (format_chunk_title(&self.base_title, self.part), lines)))
    }

    pub fn chapter(&mut self, count: usize) -> Result<(String, Vec<String>)> {
        self.read(Some(count))?.context("TXT layout changed")
    }

    pub fn finish(mut self) -> Result<()> {
        ensure!(self.next_line()?.is_none(), "TXT layout changed");
        Ok(())
    }
}

pub(super) fn parse(reader: &mut impl BufRead, sink: &mut Sink, md: bool) -> Result<Meta> {
    if !md {
        let mut chapters = TxtChapters::new(reader);
        while let Some((title, lines)) = chapters.read(None)? {
            sink.plain(&title, &lines)?;
        }
    } else {
        let mut reader = txt::TextLines::new(reader);
        let mut base_title = String::new();
        let mut part_index = 1usize;
        let mut lines = Vec::new();
        let mut size = 0usize;
        let mut fence_bytes = 0;
        let mut fence: Option<(u8, usize)> = None;
        let mut code_lines: Vec<String> = Vec::new();
        let mut para_buf = String::new();

        let flush_para = |para_buf: &mut String, lines: &mut Vec<String>, size: &mut usize| {
            if !para_buf.is_empty() {
                *size += para_buf.len();
                lines.push(std::mem::take(para_buf));
            }
        };

        while let Some(line) = reader.next()? {
            let len = line.len;
            let line_str = line.text.as_str();

            if let Some((fch, flen)) = fence {
                if !line.continuation && is_fence_close(line_str, fch, flen) {
                    fence = None;
                    let block = code_lines.join("\n");
                    if base_title.is_empty() && !block.is_empty() {
                        base_title = code_lines
                            .iter()
                            .map(|l| l.trim())
                            .find(|l| !l.is_empty())
                            .map(|l| l.chars().take(100).collect())
                            .unwrap_or_else(|| "Code".to_owned());
                    }
                    code_lines.clear();
                    fence_bytes = 0;
                    if !block.is_empty() {
                        size += block.len();
                        lines.push(block);
                    }
                } else {
                    fence_bytes += len;
                    if fence_bytes > CHUNK_SPLIT_BYTES && !code_lines.is_empty() {
                        let block = code_lines.join("\n");
                        lines.push(block);
                        code_lines.clear();
                        if base_title.is_empty() {
                            base_title = String::from("Code");
                        }
                        sink.plain(&format_chunk_title(&base_title, part_index), &lines)?;
                        lines.clear();
                        part_index += 1;
                        size = 0;
                        fence_bytes = len;
                    }
                    code_lines.push(line_str.to_owned());
                }
                continue;
            }

            if !line.continuation
                && let Some(open) = parse_fence_open(line_str)
            {
                flush_para(&mut para_buf, &mut lines, &mut size);
                if size >= CHUNK_SPLIT_BYTES && !lines.is_empty() {
                    sink.plain(&format_chunk_title(&base_title, part_index), &lines)?;
                    lines.clear();
                    size = 0;
                    part_index += 1;
                }
                fence = Some(open);
                continue;
            }

            let s = line.trimmed();
            if s.is_empty() {
                flush_para(&mut para_buf, &mut lines, &mut size);
                continue;
            }

            let md_heading = if line.continuation {
                None
            } else {
                parse_md_chapter_heading(line_str)
            };
            let txt_heading = !line.continuation
                && md_heading.is_none()
                && !s.starts_with('#')
                && is_txt_heading(s);
            let is_heading = md_heading.is_some() || txt_heading;

            if is_heading {
                flush_para(&mut para_buf, &mut lines, &mut size);
                if !lines.is_empty() {
                    sink.plain(&format_chunk_title(&base_title, part_index), &lines)?;
                    lines.clear();
                    size = 0;
                }
                base_title = md_heading.unwrap_or_else(|| s.chars().take(100).collect());
                part_index = 1;
                lines.push(s.to_owned());
                size += len;
                continue;
            }

            if (!line.continuation && is_md_block_start(s)) || para_buf.len() >= CHUNK_SPLIT_BYTES {
                flush_para(&mut para_buf, &mut lines, &mut size);
            }

            if para_buf.is_empty() && size >= CHUNK_SPLIT_BYTES && !lines.is_empty() {
                sink.plain(&format_chunk_title(&base_title, part_index), &lines)?;
                lines.clear();
                size = 0;
                part_index += 1;
            }

            if base_title.is_empty() {
                base_title = s.trim_start_matches('#').trim().chars().take(100).collect();
            }

            if !line.continuation && !para_buf.is_empty() {
                para_buf.push('\n');
            }
            para_buf.push_str(s);
        }

        if fence.is_some() && !code_lines.is_empty() {
            let block = code_lines.join("\n");
            if base_title.is_empty() && !block.is_empty() {
                base_title = code_lines
                    .iter()
                    .map(|l| l.trim())
                    .find(|l| !l.is_empty())
                    .map(|l| l.chars().take(100).collect())
                    .unwrap_or_else(|| "Code".to_owned());
            }
            size += block.len();
            lines.push(block);
        }
        flush_para(&mut para_buf, &mut lines, &mut size);
        if !lines.is_empty() {
            sink.plain(&format_chunk_title(&base_title, part_index), &lines)?;
        }
    }
    Ok(Meta::default())
}
