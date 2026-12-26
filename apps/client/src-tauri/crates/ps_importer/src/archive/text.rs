use anyhow::{Context, Result, ensure};
use std::borrow::Cow;

/// 没有可用标题时，用开头一句辨认章节。
pub(crate) fn opening(lines: &[String]) -> Option<String> {
    let line = lines
        .iter()
        .map(|s| s.trim())
        .find(|s| s.contains(char::is_alphanumeric))?;
    let line = line.split('\n').next().unwrap_or(line);
    let mut short: String = line.chars().take(24).collect();
    if line.chars().count() > 24 {
        short.push('…');
    }
    Some(short)
}

/// 去掉不带内部子集的 DOCTYPE，并把 HTML 具名实体换成字符，使严格的 XML 解析器可以读取。
/// 自定义实体（内部子集）一律拒绝，不展开、不访问外部 DTD。
pub(crate) fn xml(bytes: Vec<u8>) -> Result<String> {
    let raw = decode(bytes)?;
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw.trim_start_matches('\u{feff}');
    while let Some(at) = rest.find(['<', '&']) {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let verbatim = if rest.starts_with("<!--") {
            Some("-->")
        } else if rest.starts_with("<![CDATA[") {
            Some("]]>")
        } else {
            None
        };
        if let Some(end) = verbatim {
            let len = rest.find(end).context("unterminated markup")? + end.len();
            out.push_str(&rest[..len]);
            rest = &rest[len..];
        } else if rest
            .get(..9)
            .is_some_and(|s| s.eq_ignore_ascii_case("<!DOCTYPE"))
        {
            let len = rest.find('>').context("unterminated doctype")? + 1;
            ensure!(
                !rest[..len].contains('['),
                "custom entities are not allowed"
            );
            rest = &rest[len..];
        } else if rest.starts_with('<') {
            out.push('<');
            rest = &rest[1..];
        } else {
            let (text, len) = reference(rest);
            out.push_str(&text);
            rest = &rest[len..];
        }
    }
    out.push_str(rest);
    Ok(out)
}
fn decode(bytes: Vec<u8>) -> Result<String> {
    if let Some((enc, _)) = encoding_rs::Encoding::for_bom(&bytes) {
        let (text, _, bad) = enc.decode(&bytes);
        ensure!(!bad, "invalid text encoding");
        // 声明里的 UTF-16 已不再成立，但解析器只接受字符串，不会据此重新解码。
        return Ok(text.into_owned());
    }
    Ok(String::from_utf8(bytes)?)
}
fn reference(s: &str) -> (Cow<'static, str>, usize) {
    let name = s[1..]
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '#'))
        .next()
        .unwrap_or("");
    let len = name.len() + 2;
    if name.is_empty() || name.len() > 32 || s.as_bytes().get(len - 1) != Some(&b';') {
        return ("&amp;".into(), 1);
    }
    let whole = &s[..len];
    if name.starts_with('#') || matches!(name, "amp" | "lt" | "gt" | "quot" | "apos") {
        return (whole.to_owned().into(), len);
    }
    if name == "nbsp" {
        return ("\u{a0}".into(), len);
    }
    // 净化器内置完整的 HTML 具名字符表；不认识的名字会原样转义成普通文字。
    (ps_reader_host::sanitize(whole).into(), len)
}
