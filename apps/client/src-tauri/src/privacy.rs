//! App lock gates native results and reader resources as well as the UI.
//! A save already in flight can finish, but a response from a previous
//! unlocked screen must never populate a freshly locked view.
use anyhow::Result;
use serde_json::Value;
use std::time::{Duration, Instant};

#[derive(Debug)]
pub struct Locked;
impl std::fmt::Display for Locked {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("app locked")
    }
}
impl std::error::Error for Locked {}

#[derive(Default)]
pub struct Access {
    initialized: bool,
    enabled: bool,
    locked: bool,
    idle: Duration,
    away: Option<Instant>,
    epoch: u64,
}
impl Access {
    pub fn configure(&mut self, config: &Value, cold: bool) {
        self.initialized = true;
        self.enabled = config["enabled"] == true && config["hasPin"] == true;
        self.idle = Duration::from_secs(config["idleLockSeconds"].as_u64().unwrap_or(300));
        if !self.enabled || cold {
            self.locked = self.enabled;
        }
    }

    pub fn initialized(&self) -> bool {
        self.initialized
    }

    fn expire(&mut self, now: Instant) {
        if self.enabled
            && !self.idle.is_zero()
            && !self.locked
            && self
                .away
                .is_some_and(|away| now.saturating_duration_since(away) >= self.idle)
        {
            self.lock_now();
        }
    }

    pub fn lock_now(&mut self) -> bool {
        if self.enabled && !self.locked {
            self.locked = true;
            self.epoch = self.epoch.wrapping_add(1);
        }
        self.locked
    }
    pub fn background(&mut self, hidden: bool, now: Instant) -> bool {
        if hidden {
            self.away.get_or_insert(now);
        }
        self.expire(now);
        if !hidden {
            self.away = None;
        }
        self.locked
    }

    pub fn resource_epoch(&mut self) -> Option<u64> {
        (self.initialized && !self.locked()).then_some(self.epoch)
    }

    pub fn locked(&mut self) -> bool {
        if !self.initialized {
            return true;
        }
        self.expire(Instant::now());
        self.locked
    }

    pub fn begin(&mut self, name: &str) -> Result<u64> {
        if !self.initialized {
            return Err(Locked.into());
        }
        if self.locked()
            && !matches!(
                name,
                "applock_get_config"
                    | "applock_verify_pin"
                    | "applock_set_state"
                    | "reader_release_window"
            )
        {
            return Err(Locked.into());
        }
        Ok(self.epoch)
    }

    pub fn finish(&mut self, name: &str, epoch: u64, value: &mut Value) -> Result<()> {
        self.expire(Instant::now());
        if name == "applock_get_config" {
            value["locked"] = Value::Bool(self.locked);
            return Ok(());
        }
        if name == "reader_release_window" {
            return Ok(());
        }
        if self.epoch != epoch {
            return Err(Locked.into());
        }
        match name {
            "applock_verify_pin" if value == true => {
                self.locked = false;
                self.away = None;
            }
            "applock_save_config" => self.configure(value, false),
            _ => {}
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn configured() -> Access {
        let mut a = Access::default();
        a.configure(
            &json!({"enabled":true,"hasPin":true,"idleLockSeconds":300}),
            true,
        );
        a
    }

    #[test]
    fn cold_start_without_configuration_fails_closed() {
        assert!(Access::default().begin("library_list_shelf").is_err());
    }
    fn unlock(a: &mut Access) -> Result<()> {
        let epoch = a.begin("applock_verify_pin")?;
        a.finish("applock_verify_pin", epoch, &mut json!(true))
    }

    #[test]
    fn cold_launch_requires_pin_and_config_reads_do_not_relock() -> Result<()> {
        let mut a = configured();
        for command in [
            "library_list_shelf",
            "reader_load_window",
            "backup_export_local",
            "byos_trigger_sync",
            "reading_list_bubbles",
            "applock_save_config",
        ] {
            assert!(a.begin(command).is_err());
        }
        let epoch = a.begin("applock_verify_pin")?;
        a.finish("applock_verify_pin", epoch, &mut json!(false))?;
        assert!(a.locked());
        unlock(&mut a)?;
        for command in [
            "reader_save_progress",
            "applock_get_config",
            "library_list_shelf",
            "applock_get_config",
        ] {
            let epoch = a.begin(command)?;
            let mut v = json!({});
            a.finish(command, epoch, &mut v)?;
            if command == "applock_get_config" {
                assert_eq!(v["locked"], false);
            }
        }
        assert!(!a.locked());
        Ok(())
    }

    #[test]
    fn idle_lock_protects_resources_and_does_not_reuse_a_response_after_unlock() -> Result<()> {
        let mut a = configured();
        assert_eq!(a.resource_epoch(), None);
        unlock(&mut a)?;
        let initial = a.resource_epoch().unwrap();
        assert!(a.lock_now());
        assert_eq!(a.resource_epoch(), None);
        unlock(&mut a)?;
        assert_ne!(a.resource_epoch(), Some(initial));
        a.configure(
            &json!({"enabled":true,"hasPin":true,"idleLockSeconds":0}),
            false,
        );
        let now = Instant::now();
        assert!(!a.background(true, now));
        assert!(!a.background(false, now + Duration::from_secs(60)));
        Ok(())
    }

    #[test]
    fn idle_threshold_and_repeated_focus_events_discard_old_responses() -> Result<()> {
        let mut a = configured();
        unlock(&mut a)?;
        let time = Instant::now();
        let before = a.begin("auth_get_session")?;
        assert!(!a.background(true, time));
        assert!(!a.background(false, time + Duration::from_secs(299)));
        assert!(!a.background(true, time));
        assert!(!a.background(true, time + Duration::from_secs(200)));
        assert!(a.background(false, time + Duration::from_secs(300)));
        assert!(a.begin("reader_list_marks").is_err());
        unlock(&mut a)?;
        assert!(
            a.finish("auth_get_session", before, &mut json!({}))
                .is_err()
        );
        assert!(a.begin("auth_get_session").is_ok());
        Ok(())
    }
}
