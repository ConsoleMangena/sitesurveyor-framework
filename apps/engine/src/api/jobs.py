"""
Background jobs: fetches, survey runs, dossier generation.

The engines mutate module state in `src.config` (weights, AOI) and write to
shared output paths, so exactly one job runs at a time — the same guarantee
the CLI gives. Each job captures the engine's stdout as an event stream the
workbench renders live over SSE.
"""

from __future__ import annotations

import json
import threading
import time
import uuid
from collections.abc import Callable, Generator
from typing import Any

from src.api import tenancy

MAX_EVENTS = 5000


class Job:
    def __init__(self, job_id: str, kind: str, title: str) -> None:
        self.id = job_id
        self.kind = kind
        self.title = title
        self.status = "queued"  # queued | running | done | error
        self.error: str | None = None
        self.started: float | None = None
        self.finished: float | None = None
        self.events: list[dict[str, Any]] = []
        self.dropped: int = 0
        self.cond = threading.Condition()
        # Jobs outlive the request that submitted them, and the worker thread
        # has no request context -- so the workspace travels with the job. A
        # fetch submitted for one workspace must write into that workspace's
        # folders even while another tenant's request is being served.
        self.workspace: str = tenancy.current()

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "title": self.title,
            "status": self.status,
            "error": self.error,
            "started": self.started,
            "finished": self.finished,
            "events": len(self.events),
            "dropped": self.dropped,
        }

    def emit(self, event: dict[str, Any]) -> None:
        with self.cond:
            if len(self.events) >= MAX_EVENTS:
                keep_from = len(self.events) // 2
                self.dropped += keep_from  # count the events actually discarded
                self.events = self.events[keep_from:]
            self.events.append(event)
            self.cond.notify_all()


class _CapturedStdout:
    """A file-like tee: engine prints become job events."""

    def __init__(self, job: Job) -> None:
        self._job = job

    def write(self, text: str) -> int:
        for line in text.splitlines():
            if line.strip():
                self._job.emit({"type": "log", "line": line.rstrip()})
        return len(text)

    def flush(self) -> None:
        return None


class JobManager:
    """Serial job execution with a live event log per job."""

    def __init__(self) -> None:
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()
        self._worker = threading.Thread(target=self._loop, daemon=True)
        self._queue: list[tuple[Job, Callable[[], None]]] = []
        self._wake = threading.Condition()

    # -- lifecycle -----------------------------------------------------

    def start(self) -> None:
        self._worker.start()

    def _loop(self) -> None:
        while True:
            with self._wake:
                while not self._queue:
                    self._wake.wait()
                job, fn = self._queue.pop(0)
            self._execute(job, fn)

    def _execute(self, job: Job, fn: Callable[[], None]) -> None:
        import contextlib
        import io
        import traceback

        job.status = "running"
        job.started = time.time()
        job.emit({"type": "status", "status": "running"})
        workspace_token = tenancy.bind(job.workspace)

        # stdout AND stderr: engines print to both, and a stack trace is the
        # most valuable line in the log when a run fails.
        tee = _CapturedStdout(job)
        buffer = io.StringIO()
        try:
            with contextlib.redirect_stdout(tee), contextlib.redirect_stderr(tee):
                fn()
            job.status = "done"
            job.emit({"type": "status", "status": "done"})
        except Exception as exc:  # noqa: BLE001 — the operator sees the failure
            buffer.write(traceback.format_exc())
            job.status = "error"
            job.error = str(exc)
            job.emit({"type": "status", "status": "error", "error": str(exc)})
        finally:
            job.finished = time.time()
            tenancy.restore(workspace_token)

    # -- public API ----------------------------------------------------

    def submit(self, kind: str, title: str, fn: Callable[[], None]) -> Job:
        with self._lock:
            active = [j for j in self._jobs.values() if j.status in ("queued", "running")]
            if active:
                raise JobBusy(active[0].id)
            job = Job(uuid.uuid4().hex[:12], kind, title)
            self._jobs[job.id] = job
            if len(self._jobs) > 50:
                done = [j.id for j in self._jobs.values() if j.status in ("done", "error")]
                for old in done[:-20]:
                    del self._jobs[old]
        with self._wake:
            self._queue.append((job, fn))
            self._wake.notify_all()
        return job

    def get(self, job_id: str) -> Job | None:
        with self._lock:
            return self._jobs.get(job_id)

    def list(self) -> list[dict[str, Any]]:
        """This workspace's jobs: another tenant's titles are not ours to list."""
        workspace = tenancy.current()
        with self._lock:
            return [j.to_dict() for j in self._jobs.values() if j.workspace == workspace]

    def owns(self, job: Job) -> bool:
        return job.workspace == tenancy.current()

    def sse(self, job: Job, start_at: int = 0) -> Generator[str, None, None]:
        """Yield `data: {...}\n\n` frames for the job's events until it ends."""
        index = start_at
        yield _frame({"type": "job", **job.to_dict()})
        while True:
            with job.cond:
                while index >= len(job.events) and job.status in ("queued", "running"):
                    job.cond.wait(timeout=15.0)
                if index >= len(job.events):
                    break  # finished, and the log is drained
                batch = job.events[index : len(job.events)]
                index = len(job.events)
            for event in batch:
                yield _frame(event)
        yield _frame({"type": "end", "status": job.status, "error": job.error})


class JobBusy(Exception):
    def __init__(self, active_id: str) -> None:
        super().__init__(f"another job is running: {active_id}")
        self.active_id = active_id


def _frame(event: dict[str, Any]) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
