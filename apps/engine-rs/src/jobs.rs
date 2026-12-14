//! Background jobs: fetch, survey runs, time series, dossiers, indices, clips.
//!
//! In-memory by design — a job is a conversation the Sandbox watches while
//! it runs, not a record that must outlive the process (`/jobs/:id` answers
//! 404 for one that is gone, and the client says the engine restarted).
//! Events keep the shape `apps/web` speaks: log lines, status changes, and
//! a terminal end event, streamed over SSE and countable over GET.
//!
//! The *finished* jobs are also appended to `<workspace>/jobs.json` (capped
//! at [`MAX_JOB_LOG`], newest last on disk), so `GET /jobs` can list a
//! workspace's history after a restart.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

pub const MAX_EVENTS: usize = 1_000;

/// Finished-job log entries kept in `<workspace>/jobs.json`, most recent last.
pub const MAX_JOB_LOG: usize = 200;

/// Serialises the read-modify-write of one jobs.json across concurrent jobs.
static JOB_LOG_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq)]
pub enum JobStatus {
    Queued,
    Running,
    Done,
    Error,
}

impl JobStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            JobStatus::Queued => "queued",
            JobStatus::Running => "running",
            JobStatus::Done => "done",
            JobStatus::Error => "error",
        }
    }

    pub fn is_terminal(&self) -> bool {
        matches!(self, JobStatus::Done | JobStatus::Error)
    }
}

#[derive(Debug, Clone)]
pub enum JobEvent {
    Log(String),
    Status {
        status: JobStatus,
        error: Option<String>,
    },
}

impl JobEvent {
    pub fn to_json(&self) -> Value {
        match self {
            JobEvent::Log(line) => json!({ "type": "log", "line": line }),
            JobEvent::Status { status, error } => {
                let mut obj = json!({ "type": "status", "status": status.as_str() });
                if let Some(error) = error {
                    obj["error"] = json!(error);
                }
                obj
            }
        }
    }
}

#[derive(Debug)]
pub struct Job {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub workspace_id: String,
    pub status: JobStatus,
    pub error: Option<String>,
    pub started: Option<i64>,
    pub finished: Option<i64>,
    pub events: Vec<JobEvent>,
    pub dropped: usize,
    /// `<workspace>/jobs.json` this job is appended to when it finishes.
    pub log_path: Option<PathBuf>,
}

impl Job {
    /// The `JobInfo` shape in `apps/web/.../types.ts`.
    pub fn info(&self) -> Value {
        json!({
            "id": self.id,
            "kind": self.kind,
            "title": self.title,
            "status": self.status.as_str(),
            "error": self.error,
            "started": self.started,
            "finished": self.finished,
            "events": self.events.len(),
            "dropped": self.dropped,
        })
    }

    pub fn push(&mut self, event: JobEvent) {
        if self.events.len() >= MAX_EVENTS {
            self.events.remove(0);
            self.dropped += 1;
        }
        self.events.push(event);
    }

    pub fn log(&mut self, line: impl Into<String>) {
        self.push(JobEvent::Log(line.into()));
    }
}

pub type SharedJob = Arc<Mutex<Job>>;

/// Terminal jobs are kept for late readers but must not accumulate forever.
const MAX_JOBS: usize = 256;

#[derive(Debug, Default)]
pub struct JobStore {
    inner: Mutex<HashMap<String, SharedJob>>,
    /// workspace id -> its `<root>/jobs.json`, registered as workspaces open.
    logs: Mutex<HashMap<String, PathBuf>>,
}

static JOB_SEQ: AtomicU64 = AtomicU64::new(0);

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl JobStore {
    /// Point a workspace id at its root, so every job it creates is appended
    /// to `<root>/jobs.json` on finish.
    pub fn register_workspace(&self, workspace_id: &str, root: &Path) {
        self.logs
            .lock()
            .expect("jobs log lock")
            .insert(workspace_id.to_string(), root.join("jobs.json"));
    }

    pub fn create(&self, kind: &str, title: &str, workspace_id: &str) -> SharedJob {
        let seq = JOB_SEQ.fetch_add(1, Ordering::Relaxed);
        let log_path = self
            .logs
            .lock()
            .expect("jobs log lock")
            .get(workspace_id)
            .cloned();
        let job = Arc::new(Mutex::new(Job {
            id: format!("{kind}-{}-{seq}", now_ms()),
            kind: kind.to_string(),
            title: title.to_string(),
            workspace_id: workspace_id.to_string(),
            status: JobStatus::Queued,
            error: None,
            started: None,
            finished: None,
            events: Vec::new(),
            dropped: 0,
            log_path,
        }));
        let mut map = self.inner.lock().expect("jobs lock");
        if map.len() >= MAX_JOBS {
            // Evict finished jobs first (they are the bulk of the history);
            // if that is not enough, drop the oldest by finish time.
            let mut terminal: Vec<(i64, String)> = map
                .iter()
                .filter(|(_, job)| job.lock().expect("job lock").status.is_terminal())
                .map(|(id, job)| {
                    (
                        job.lock().expect("job lock").finished.unwrap_or(0),
                        id.clone(),
                    )
                })
                .collect();
            terminal.sort_unstable();
            for (_, id) in terminal.into_iter().take(map.len() - MAX_JOBS + 1) {
                map.remove(&id);
            }
            while map.len() >= MAX_JOBS {
                let oldest = map
                    .iter()
                    .map(|(id, job)| {
                        (
                            job.lock().expect("job lock").finished.unwrap_or(i64::MAX),
                            id.clone(),
                        )
                    })
                    .min()
                    .map(|(_, id)| id);
                match oldest {
                    Some(id) => {
                        map.remove(&id);
                    }
                    None => break,
                }
            }
        }
        map.insert(job.lock().expect("job lock").id.clone(), job.clone());
        job
    }

    /// A job in this workspace, by id; another workspace's job is not found.
    pub fn get(&self, id: &str, workspace_id: &str) -> Option<SharedJob> {
        let found = self.inner.lock().expect("jobs lock").get(id)?.clone();
        if found.lock().expect("job lock").workspace_id == workspace_id {
            Some(found)
        } else {
            None
        }
    }
}

/// Mark a job running and announce it (the first SSE frame a watcher sees).
pub fn begin(job: &SharedJob) {
    let mut guard = job.lock().expect("job lock");
    guard.status = JobStatus::Running;
    guard.started = Some(now_ms());
    guard.push(JobEvent::Status {
        status: JobStatus::Running,
        error: None,
    });
}

pub fn log(job: &SharedJob, line: impl Into<String>) {
    job.lock().expect("job lock").log(line);
}

/// Terminal state, with the end event the stream closes on. A finished job
/// is also appended to its workspace's `jobs.json` (when the workspace was
/// registered), so `GET /jobs` survives a restart.
pub fn finish(job: &SharedJob, result: Result<(), String>) {
    let (info, log_path) = {
        let mut guard = job.lock().expect("job lock");
        guard.finished = Some(now_ms());
        match result {
            Ok(()) => {
                guard.status = JobStatus::Done;
                guard.error = None;
                guard.push(JobEvent::Status {
                    status: JobStatus::Done,
                    error: None,
                });
            }
            Err(error) => {
                guard.status = JobStatus::Error;
                guard.error = Some(error.clone());
                guard.push(JobEvent::Status {
                    status: JobStatus::Error,
                    error: Some(error),
                });
            }
        }
        (guard.info(), guard.log_path.clone())
    };
    if let Some(path) = log_path {
        append_job_log(&path, &info);
    }
}

/// Append one finished job's info to a `jobs.json`, newest last, dropping the
/// oldest entries past [`MAX_JOB_LOG`]. A missing or torn file starts fresh.
pub fn append_job_log(path: &Path, info: &Value) {
    let _serial = JOB_LOG_LOCK.lock().expect("job log write lock");
    let mut entries: Vec<Value> = std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    entries.push(info.clone());
    if entries.len() > MAX_JOB_LOG {
        let excess = entries.len() - MAX_JOB_LOG;
        entries.drain(..excess);
    }
    let _ = crate::state::write_json(path, &Value::Array(entries));
}

/// The finished-job log at `path`, most recent first; empty when absent.
pub fn read_job_log(path: &Path) -> Vec<Value> {
    let mut entries: Vec<Value> = std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    entries.reverse();
    entries
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_log(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "engine-jobs-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ))
    }

    #[test]
    fn the_job_log_round_trips_newest_first() {
        let path = temp_log("roundtrip");
        append_job_log(&path, &json!({"id": "a", "finished": 1}));
        append_job_log(&path, &json!({"id": "b", "finished": 2}));
        let read = read_job_log(&path);
        assert_eq!(read.len(), 2);
        assert_eq!(read[0]["id"], json!("b"));
        assert_eq!(read[1]["id"], json!("a"));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn the_job_log_is_capped_and_keeps_the_newest() {
        let path = temp_log("cap");
        for index in 0..(MAX_JOB_LOG + 5) {
            append_job_log(&path, &json!({"id": index}));
        }
        let on_disk: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&path).expect("log")).expect("json");
        assert_eq!(on_disk.len(), MAX_JOB_LOG);
        let read = read_job_log(&path);
        assert_eq!(read.len(), MAX_JOB_LOG);
        assert_eq!(read[0]["id"], json!(MAX_JOB_LOG + 4));
        assert_eq!(read[MAX_JOB_LOG - 1]["id"], json!(5));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_missing_or_torn_log_reads_as_empty() {
        let path = temp_log("missing");
        assert!(read_job_log(&path).is_empty());
        std::fs::write(&path, "{not json").expect("tear");
        assert!(read_job_log(&path).is_empty());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_finished_job_is_appended_to_its_workspace_log() {
        let root = temp_log("workspace");
        std::fs::create_dir_all(&root).expect("workspace");
        let store = JobStore::default();
        store.register_workspace("default", &root);
        let job = store.create("indices", "Compute NDVI", "default");
        begin(&job);
        finish(&job, Ok(()));
        let log = read_job_log(&root.join("jobs.json"));
        assert_eq!(log.len(), 1);
        assert_eq!(log[0]["kind"], json!("indices"));
        assert_eq!(log[0]["status"], json!("done"));
        // A workspace never registered keeps its jobs in memory only.
        let other = store.create("fetch", "Fetch", "elsewhere");
        finish(&other, Err("nope".to_string()));
        assert_eq!(read_job_log(&root.join("jobs.json")).len(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }
}
