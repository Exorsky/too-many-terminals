use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};

/// How long to keep gathering more output after the first chunk of a burst
/// before flushing it as one `on_data` call. Well under a frame (~16 ms), so
/// added latency is imperceptible, but enough to collapse a flood of tiny
/// reads (e.g. `yes`, build output) into far fewer IPC messages.
const BATCH_WINDOW: Duration = Duration::from_millis(4);
/// Hard cap on a coalesced batch, so a steady stream flushes promptly instead
/// of growing unbounded (and to keep each IPC payload a sane size).
const BATCH_MAX_BYTES: usize = 64 * 1024;

/// Drains PTY output chunks from `rx`, coalescing bursts into larger batches,
/// and hands each batch to `on_data`. Returns once the sender is dropped (pty
/// EOF), after flushing whatever remains. Order and bytes are preserved
/// exactly — batching only changes how output is grouped, never its content.
fn coalesce(rx: Receiver<Vec<u8>>, on_data: impl Fn(Vec<u8>)) {
    loop {
        // Block until a burst starts.
        let mut batch = match rx.recv() {
            Ok(chunk) => chunk,
            Err(_) => return, // sender dropped, nothing pending
        };
        // Keep appending while more arrives within the window, up to the cap.
        while batch.len() < BATCH_MAX_BYTES {
            match rx.recv_timeout(BATCH_WINDOW) {
                Ok(chunk) => batch.extend_from_slice(&chunk),
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => {
                    on_data(batch);
                    return;
                }
            }
        }
        on_data(batch);
    }
}

/// Closes a pty off the caller's thread. Closing a ConPTY blocks until its
/// host lets go, and a host still waiting for the answer to its cursor query
/// never does: on the UI thread (`pty_kill`, a respawn replacing a session)
/// that froze the whole window.
fn release(session: PtySession) {
    std::thread::spawn(move || drop(session));
}

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    /// Its own lock: a write waits for as long as the program in the pty doesn't
    /// read its input, and must hold up nobody else meanwhile.
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    // Held to keep the process handle alive; only read by non-Windows kill().
    #[cfg_attr(windows, allow(dead_code))]
    child: Box<dyn Child + Send + Sync>,
    #[cfg_attr(not(windows), allow(dead_code))]
    pid: Option<u32>,
}

/// Owns every live pty, keyed by tab id. Cloneable handle around shared state
/// so reader threads can clean up after themselves.
#[derive(Clone, Default)]
pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

impl PtyManager {
    /// Spawns `cmd` in a new pty. `on_data` runs on a dedicated reader thread
    /// for every output chunk; `on_exit` runs once after the pty reaches EOF
    /// (process exited or was killed).
    pub fn spawn(
        &self,
        tab_id: String,
        cmd: CommandBuilder,
        cols: u16,
        rows: u16,
        on_data: impl Fn(Vec<u8>) + Send + 'static,
        on_exit: impl FnOnce() + Send + 'static,
    ) -> Result<(), String> {
        let pair = native_pty_system()
            .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(err)?;
        let child = pair.slave.spawn_command(cmd).map_err(err)?;
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader().map_err(err)?;
        let writer = pair.master.take_writer().map_err(err)?;
        let pid = child.process_id();

        let replaced = self.sessions.lock().unwrap().insert(
            tab_id.clone(),
            PtySession { master: pair.master, writer: Arc::new(Mutex::new(writer)), child, pid },
        );
        if let Some(old) = replaced {
            release(old);
        }

        // Reader thread pushes raw chunks into a channel; a second thread
        // coalesces bursts before crossing the IPC boundary. Splitting the two
        // lets the blocking read run flat-out while batching happens off the
        // read path.
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            let mut buf = [0u8; 16384];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if tx.send(buf[..n].to_vec()).is_err() {
                            break; // coalescer gone
                        }
                    }
                }
            }
            // tx dropped here → coalescer sees Disconnected and finishes.
        });

        let sessions = Arc::clone(&self.sessions);
        std::thread::spawn(move || {
            coalesce(rx, on_data);
            sessions.lock().unwrap().remove(&tab_id);
            on_exit();
        });
        Ok(())
    }

    pub fn write(&self, tab_id: &str, data: &str) -> Result<(), String> {
        // The map's lock is let go before the write.
        let writer = Arc::clone(&self.sessions.lock().unwrap().get(tab_id).ok_or("no such pty")?.writer);
        let result = writer.lock().unwrap().write_all(data.as_bytes()).map_err(err);
        result
    }

    /// A command is running in this shell: the terminal's foreground process
    /// group isn't the shell's own.
    // ponytail: jobs sent to the background with `&` don't count, and Windows
    // has no such notion, so there it is always false (walk the child
    // processes if that is ever needed).
    pub fn busy(&self, tab_id: &str) -> bool {
        #[cfg(unix)]
        {
            let sessions = self.sessions.lock().unwrap();
            let Some(s) = sessions.get(tab_id) else { return false };
            matches!((s.master.process_group_leader(), s.pid), (Some(fg), Some(pid)) if fg as u32 != pid)
        }
        #[cfg(not(unix))]
        {
            let _ = tab_id;
            false
        }
    }

    pub fn resize(&self, tab_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let sessions = self.sessions.lock().unwrap();
        let session = sessions.get(tab_id).ok_or("no such pty")?;
        session
            .master
            .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(err)
    }

    /// Kills the process (tree) behind a tab and drops the pty. Dropping the
    /// master closes the pty handles, so the reader thread hits EOF and fires
    /// `on_exit`.
    pub fn kill(&self, tab_id: &str) {
        let session = self.sessions.lock().unwrap().remove(tab_id);
        let Some(mut session) = session else { return };
        Self::kill_tree(&mut session);
        release(session); // the reader thread hits EOF once it's closed
    }

    // ConPTY child.kill() doesn't reliably kill grandchildren (the actual
    // shell/claude process tree) — taskkill the whole tree instead.
    #[cfg(windows)]
    fn kill_tree(session: &mut PtySession) {
        let Some(pid) = session.pid else { return };
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }

    #[cfg(not(windows))]
    fn kill_tree(session: &mut PtySession) {
        let _ = session.child.kill();
    }

    /// On app exit: every process tree is killed first, then the ptys are let
    /// go without being closed. Closing a ConPTY blocks until its output is
    /// drained, and with the window gone nothing drains it — the app then
    /// hung on the first session it closed, windowless, and the sessions
    /// after it never got their kill: their agents ran on, holding sessions
    /// a new launch then tried to `--resume`. The process is ending; the OS
    /// closes the handles.
    pub fn kill_all(&self) {
        let mut sessions: Vec<PtySession> = self.sessions.lock().unwrap().drain().map(|(_, s)| s).collect();
        for session in &mut sessions {
            Self::kill_tree(session);
        }
        std::mem::forget(sessions);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs `coalesce` over a set of pre-queued chunks (sent, then sender
    /// dropped) so batching is deterministic: buffered items are ready, so
    /// `recv_timeout` never actually waits. Returns the batches `on_data` saw.
    fn coalesce_queued(chunks: &[Vec<u8>]) -> Vec<Vec<u8>> {
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        for chunk in chunks {
            tx.send(chunk.clone()).unwrap();
        }
        drop(tx);
        let batches = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&batches);
        coalesce(rx, move |batch| sink.lock().unwrap().push(batch));
        Arc::try_unwrap(batches).unwrap().into_inner().unwrap()
    }

    #[cfg(unix)]
    #[test]
    fn a_write_nobody_reads_holds_up_no_other_pty() {
        let ptys = PtyManager::default();
        let mut cmd = CommandBuilder::new("/bin/sleep");
        cmd.arg("30");
        ptys.spawn("stuck".into(), cmd, 80, 24, |_| {}, || {}).unwrap();
        ptys.spawn("other".into(), CommandBuilder::new("/bin/cat"), 80, 24, |_| {}, || {}).unwrap();
        let writer = ptys.clone();
        let blocked = std::thread::spawn(move || {
            let _ = writer.write("stuck", &"line of text\n".repeat(20_000));
        });
        std::thread::sleep(Duration::from_millis(300));
        assert!(!blocked.is_finished(), "the write should be waiting");

        let (tx, rx) = mpsc::channel();
        let others = ptys.clone();
        std::thread::spawn(move || {
            others.write("other", "hi\n").unwrap();
            others.busy("stuck");
            others.kill("stuck");
            others.kill("other");
            let _ = tx.send(());
        });
        rx.recv_timeout(Duration::from_secs(5)).expect("the other pty waited for the stuck one");
    }

    #[cfg(unix)]
    #[test]
    fn a_shell_is_busy_only_while_a_command_runs() {
        let ptys = PtyManager::default();
        let mut cmd = CommandBuilder::new("/bin/bash");
        cmd.args(["--norc", "--noprofile", "-i"]);
        ptys.spawn("s".into(), cmd, 80, 24, |_| {}, || {}).unwrap();
        let becomes = |want: bool| {
            (0..100).any(|_| {
                std::thread::sleep(Duration::from_millis(50));
                ptys.busy("s") == want
            })
        };
        assert!(becomes(false));
        ptys.write("s", "sleep 30\n").unwrap();
        assert!(becomes(true));
        ptys.write("s", "\x03").unwrap();
        assert!(becomes(false));
        ptys.kill("s");
        assert!(!ptys.busy("gone"));
    }

    #[test]
    fn coalesce_preserves_all_bytes_in_order() {
        let chunks: Vec<Vec<u8>> = (0..10u8).map(|i| vec![i; 16 * 1024]).collect();
        let batches = coalesce_queued(&chunks);

        let expected: Vec<u8> = chunks.concat();
        let got: Vec<u8> = batches.concat();
        assert_eq!(got, expected);
    }

    #[test]
    fn coalesce_merges_small_chunks_into_one_batch() {
        let chunks = vec![b"foo".to_vec(), b"bar".to_vec(), b"baz".to_vec()];
        let batches = coalesce_queued(&chunks);
        // All buffered and tiny, so they collapse into a single batch.
        assert_eq!(batches, vec![b"foobarbaz".to_vec()]);
    }

    #[test]
    fn coalesce_caps_batch_size() {
        // 10 chunks of 16 KiB = 160 KiB; each batch stops appending once it
        // reaches the 64 KiB cap, so no batch grows without bound.
        let chunks: Vec<Vec<u8>> = (0..10u8).map(|i| vec![i; 16 * 1024]).collect();
        let batches = coalesce_queued(&chunks);

        assert!(batches.len() > 1, "expected the cap to split into multiple batches");
        for batch in &batches {
            // A batch appends whole chunks, so it can overshoot by at most one.
            assert!(batch.len() <= BATCH_MAX_BYTES + 16 * 1024);
        }
    }

    #[test]
    fn coalesce_returns_immediately_on_empty_stream() {
        let batches = coalesce_queued(&[]);
        assert!(batches.is_empty());
    }

    #[cfg(windows)]
    fn alive(pid: u32) -> bool {
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).contains(&pid.to_string())
    }

    /// Quitting the app ends every session's processes, and quickly — it
    /// used to hang closing one pty, windowless, with the rest still running.
    #[cfg(windows)]
    #[test]
    fn quitting_ends_every_session_at_once() {
        let ptys = PtyManager::default();
        let mut pids = Vec::new();
        for tab in ["a", "b", "c"] {
            let mut cmd = CommandBuilder::new("cmd.exe");
            cmd.args(["/c", "ping", "-n", "60", "127.0.0.1"]);
            ptys.spawn(tab.into(), cmd, 80, 24, |_| {}, || {}).unwrap();
            pids.push(ptys.sessions.lock().unwrap()[tab].pid.unwrap());
        }

        let started = std::time::Instant::now();
        ptys.kill_all();
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "kill_all blocked");
        assert!(ptys.sessions.lock().unwrap().is_empty());

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while pids.iter().any(|&p| alive(p)) && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        let left: Vec<_> = pids.iter().filter(|&&p| alive(p)).collect();
        assert!(left.is_empty(), "still running: {left:?}");

        // The ptys were left open, as at quit. The app's exit takes their
        // consoles (OpenConsole.exe) with it; this test process outlives the
        // ptys, so it ends them itself, or they linger burning CPU.
        std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", &format!(
                "Get-CimInstance Win32_Process -Filter \"ParentProcessId={} AND Name='OpenConsole.exe'\" | Invoke-CimMethod -MethodName Terminate",
                std::process::id()
            )])
            .output()
            .unwrap();
    }
}
