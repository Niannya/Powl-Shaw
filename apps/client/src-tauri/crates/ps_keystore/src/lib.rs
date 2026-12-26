use anyhow::{Context, Result, ensure};
use argon2::{
    Argon2, PasswordHasher, PasswordVerifier,
    password_hash::{PasswordHash, SaltString},
};
use rand_core::OsRng;
use std::collections::HashMap;

pub trait KeyStore {
    fn get(&self, key: &str) -> Result<Option<String>>;
    fn set(&mut self, key: &str, value: &str) -> Result<()>;
    fn remove(&mut self, key: &str) -> Result<()>;
}
#[derive(Default)]
pub struct MemoryStore(HashMap<String, String>);
impl KeyStore for MemoryStore {
    fn get(&self, k: &str) -> Result<Option<String>> {
        Ok(self.0.get(k).cloned())
    }
    fn set(&mut self, k: &str, v: &str) -> Result<()> {
        self.0.insert(k.into(), v.into());
        Ok(())
    }
    fn remove(&mut self, k: &str) -> Result<()> {
        self.0.remove(k);
        Ok(())
    }
}
#[cfg(any(
    target_os = "windows",
    target_os = "macos",
    target_os = "ios",
    target_os = "linux"
))]
pub mod native {
    use super::*;
    use keyring::{Entry, Error};
    #[derive(Clone)]
    pub struct SystemStore;
    fn entry(k: &str) -> Result<Entry> {
        Ok(Entry::new("com.powlshaw.app", k)?)
    }
    impl KeyStore for SystemStore {
        fn get(&self, k: &str) -> Result<Option<String>> {
            match entry(k)?.get_password() {
                Ok(s) => Ok(Some(s)),
                Err(Error::NoEntry) => Ok(None),
                Err(e) => Err(e.into()),
            }
        }
        fn set(&mut self, k: &str, v: &str) -> Result<()> {
            entry(k)?.set_password(v)?;
            Ok(())
        }
        fn remove(&mut self, k: &str) -> Result<()> {
            match entry(k)?.delete_credential() {
                Ok(()) | Err(Error::NoEntry) => Ok(()),
                Err(e) => Err(e.into()),
            }
        }
    }
}
pub fn hash_pin(pin: &str) -> Result<String> {
    ensure!((4..=32).contains(&pin.len()) && pin.bytes().all(|b| b.is_ascii_digit()));
    Ok(Argon2::default()
        .hash_password(pin.as_bytes(), &SaltString::generate(&mut OsRng))
        .map_err(|_| anyhow::anyhow!("PIN hash failed"))?
        .to_string())
}
pub fn verify_pin(pin: &str, encoded: &str) -> bool {
    PasswordHash::new(encoded).is_ok_and(|hash| {
        hash.algorithm.as_str() == "argon2id"
            && Argon2::default()
                .verify_password(pin.as_bytes(), &hash)
                .is_ok()
    })
}
/// Accept only values already decrypted by the platform's legacy bridge.
pub fn parse_legacy(key: &str, raw: &str) -> Result<(String, String)> {
    let key = key
        .strip_prefix("capacitor-storage_")
        .context("legacy prefix")?;
    ensure!(
        key.strip_prefix("device_token_")
            .is_some_and(|s| !s.is_empty()
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c)))
            || matches!(
                key,
                "byos_refresh_gdrive"
                    | "byos_refresh_onedrive"
                    | "byos_refresh_webdav"
                    | "byos_refresh_s3"
            )
    );
    let s = raw.trim();
    let token = if s.starts_with('"') || s.starts_with('{') {
        let value: serde_json::Value = serde_json::from_str(s)?;
        value
            .as_str()
            .or_else(|| value["value"].as_str())
            .context("missing token")?
            .to_owned()
    } else {
        s.to_owned()
    };
    ensure!(!token.is_empty() && token != "null" && !token.chars().any(char::is_control));
    Ok((key.into(), token))
}
pub fn transfer(store: &mut impl KeyStore, k: &str, raw: &str) -> Result<bool> {
    let (key, value) = parse_legacy(k, raw)?;
    if store.get(&key)?.is_none() {
        store.set(&key, &value)?;
    }
    Ok(store.get(&key)?.as_ref() == Some(&value))
}
#[test]
fn legacy_and_pin() -> Result<()> {
    let mut store = MemoryStore::default();
    let key = "capacitor-storage_device_token_a";
    assert!(transfer(&mut store, key, r#"{"value":"xyz"}"#)?);
    assert!(!transfer(&mut store, key, "z")?);
    assert_eq!(store.get("device_token_a")?.as_deref(), Some("xyz"));
    assert!(parse_legacy("other", "value").is_err());
    let hash = hash_pin("123456")?;
    assert!(verify_pin("123456", &hash));
    assert!(!verify_pin("123455", &hash));
    assert!(!verify_pin("123456", "broken"));
    Ok(())
}
