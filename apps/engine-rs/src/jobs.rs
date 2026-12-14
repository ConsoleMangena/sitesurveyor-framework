//! Background jobs: fetch, survey runs, time series, dossiers.
//!
//! In-memory by design — a job is a conversation the Sandbox watches while
//! it runs, not a record that must outlive the process (`/jobs/:id` answers
//! 404 for one that is gone, and the client says the engine restarted).
//! Events keep the shape `apps/web` speaks: log lines, status changes, and
//! a terminal end event, streamed over SSE and countable over GET.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

pub const MAX_EVENTS: usize = 1_000;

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
}

static JOB_SEQ: AtomicU64 = AtomicU64::new(0);

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl JobStore {
    pub fn create(&self, kind: &str, title: &str, workspace_id: &str) -> SharedJob {
        let seq = JOB_SEQ.fetch_add(1, Ordering::Relaxed);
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

/// Terminal state, with the end event the stream closes on.
pub fn finish(job: &SharedJob, result: Result<(), String>) {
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
}
