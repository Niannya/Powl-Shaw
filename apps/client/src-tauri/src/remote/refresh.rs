//! A session owns its status worker and live sockets. Retiring a generation
//! interrupts blocked reads and TLS handshakes, including retry backoff.
use super::*;
use std::sync::{Weak, atomic::AtomicU64};

#[derive(Default)]
pub(super) struct Queue {
    running: bool,
    repeat: bool,
    checked: Option<Instant>,
}
impl Queue {
    fn start(&mut self, force: bool) -> bool {
        if self.running {
            self.repeat |= force;
            return false;
        }
        if !force
            && self
                .checked
                .is_some_and(|last| last.elapsed() < Duration::from_secs(5))
        {
            return false;
        }
        self.running = true;
        true
    }
    fn finish(&mut self, completed: bool) -> bool {
        if completed {
            self.checked = Some(Instant::now());
        }
        self.running = std::mem::take(&mut self.repeat);
        self.running
    }
}

pub(crate) fn refresh_later(app: &AppHandle, access: &SharedAccess, force: bool) {
    {
        let mut gate = access.lock().unwrap();
        if gate.closed || !gate.refresh.start(force) {
            return;
        }
    }
    let app = app.clone();
    let access = access.clone();
    tauri::async_runtime::spawn_blocking(move || {
        loop {
            let state = app.state::<State>();
            let result = state
                .active(&access, |c| c.worker(true))
                .map(|mut worker| worker.foreground(&app));
            let mut live = access.lock().unwrap();
            if live.closed || !live.refresh.finish(result.is_ok()) {
                break;
            }
        }
    });
}

impl ReadingAccess {
    pub(super) fn retire(&mut self, active: &AtomicU64) {
        active.fetch_add(1, SeqCst);
        for (_, stream) in self.sockets.drain() {
            let _ = stream.shutdown(std::net::Shutdown::Both);
        }
        if let Some(waiter) = self.retry_waiter.take() {
            waiter.unpark();
        }
    }
}

pub(super) struct Handle {
    gate: Weak<std::sync::Mutex<ReadingAccess>>,
    active: Arc<AtomicU64>,
    epoch: u64,
    id: u64,
}
impl Handle {
    pub fn start(session: &SharedAccess, active: &Arc<AtomicU64>, epoch: u64) -> Result<Arc<Self>> {
        let mut gate = session.lock().unwrap();
        ensure!(
            !gate.closed && active.load(SeqCst) == epoch,
            "session changed"
        );
        gate.next_socket = gate.next_socket.wrapping_add(1);
        Ok(Arc::new(Self {
            gate: Arc::downgrade(session),
            active: active.clone(),
            epoch,
            id: gate.next_socket,
        }))
    }
    pub fn track(&self, tcp: &std::net::TcpStream) -> Result<()> {
        let gate = self.gate.upgrade().context("session changed")?;
        let mut gate = gate.lock().unwrap();
        ensure!(
            !gate.closed && self.active.load(SeqCst) == self.epoch,
            "session changed"
        );
        gate.sockets.insert(self.id, tcp.try_clone()?);
        Ok(())
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        if let Some(gate) = self.gate.upgrade()
            && let Ok(mut access) = gate.lock()
        {
            access.sockets.remove(&self.id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opening_many_chapters_coalesces_status_without_losing_a_restore() {
        let mut q = Queue::default();
        assert!(q.start(false));
        for _ in 0..100 {
            assert!(!q.start(false));
        }
        assert!(!q.start(true));
        assert!(!q.start(true));
        assert!(q.finish(true));
        assert!(!q.finish(true));
        assert!(!q.start(false));
        assert!(q.start(true));
    }

    #[test]
    fn retiring_wakes_read_and_refuses_a_late_handshake() -> Result<()> {
        let session = SharedAccess::default();
        let active = Arc::default();
        let handle = Handle::start(&session, &active, 0)?;
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
        let mut stream = std::net::TcpStream::connect(listener.local_addr()?)?;
        let (_peer, _) = listener.accept()?;
        stream.set_read_timeout(Some(Duration::from_secs(3)))?;
        handle.track(&stream)?;
        let late = Handle::start(&session, &active, 0)?;
        let start = Instant::now();
        std::thread::scope(|scope| -> Result<()> {
            let waiter = scope.spawn(|| stream.read(&mut [0; 1]));
            let mut gate = session.lock().unwrap();
            assert_eq!(gate.sockets.len(), 1);
            gate.retire(&active);
            assert!(gate.sockets.is_empty());
            drop(gate);
            assert_eq!(waiter.join().unwrap()?, 0);
            Ok(())
        })?;
        assert!(late.track(&stream).is_err());
        assert!(start.elapsed() < Duration::from_secs(2));
        let new = Handle::start(&session, &active, 1)?;
        new.track(&stream)?;
        drop(new);
        assert!(session.lock().unwrap().sockets.is_empty());
        Ok(())
    }
}
