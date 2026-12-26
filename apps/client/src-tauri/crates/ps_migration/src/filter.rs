use super::digests::DIGESTS;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;
#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct Chapter {
    pub id: String,
    pub paragraphs: Vec<String>,
}
#[derive(Deserialize, Serialize, Default, Clone, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Candidate {
    pub id: String,
    pub stable_identity: String,
    pub chapters: Vec<Chapter>,
    pub has_import_evidence: bool,
    pub source_path: Option<String>,
    pub source_size: Option<u64>,
    pub source_extension: Option<String>,
    pub local_file_released: bool,
}
#[derive(PartialEq, Debug, Copy, Clone)]
pub enum Decision {
    Keep,
    Quarantine,
    Demo,
}
fn hash(s: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(s))
}
pub fn content_digest(chapters: &[Chapter]) -> String {
    let canonical: Vec<_> = chapters
        .iter()
        .map(|c| {
            (
                &c.id,
                c.paragraphs
                    .iter()
                    .map(|p| {
                        p.replace("\r\n", "\n")
                            .replace('\r', "\n")
                            .nfc()
                            .collect::<String>()
                    })
                    .collect::<Vec<_>>(),
            )
        })
        .collect();
    hash(serde_json::to_vec(&canonical).expect("serializable strings"))
}
pub struct LegacyDemoFilter;
impl LegacyDemoFilter {
    pub fn id_digest(id: &str) -> String {
        hash(format!("legacy-demo-id-v1:{id}"))
    }
    pub fn known(id: &str) -> bool {
        Self::slot(id).is_some()
    }
    fn slot(id: &str) -> Option<usize> {
        let h = Self::id_digest(id);
        [0, 4, 7].into_iter().find(|i| DIGESTS[*i] == h)
    }
    pub fn classify(b: &Candidate) -> Decision {
        let Some(i) = Self::slot(&b.id) else {
            return Decision::Keep;
        };
        if b.has_import_evidence
            || b.source_size.is_some()
            || b.local_file_released
            || [&b.source_extension, &b.source_path]
                .iter()
                .any(|s| s.as_deref().is_some_and(|s| !s.is_empty()))
        {
            return Decision::Keep;
        }
        if hash(format!("legacy-demo-identity-v1:{}", b.stable_identity)) == DIGESTS[i + 1]
            && !b.chapters.is_empty()
            && content_digest(&b.chapters) == DIGESTS[i + 2]
        {
            Decision::Demo
        } else {
            Decision::Quarantine
        }
    }
    pub fn matches_memo(b: &Candidate, memo: &str) -> bool {
        Self::classify(b) == Decision::Demo
            && Self::slot(&b.id) == Some(0)
            && hash(format!("legacy-demo-memo-v1:{memo}")) == DIGESTS[3]
    }
}
