"""Persistent Python kernel for the workbench console (stateful mode).

The default console runs each snippet in a fresh interpreter (safe, amnesiac).
Stateful mode keeps one interpreter alive so variables/imports survive
between runs -- the REPL behaviour QGIS/VS Code users expect. The parent
talks to it over pipes with a tiny framing protocol:

    parent -> "__WB_ENV__ <path>"                       (this run's site payload)
    parent -> "__WB_CODE__ <nlines>\\n" + code lines
    kernel -> stdout lines..., then "__WB_DONE__\\n"

The env message rebinds `aoi`, `geometry` and `site` in the kernel's namespace
before the code arrives, so a session's runs always see the AOI currently
drawn -- the same names a fresh interpreter gets.

Stdout and stderr both land on the kernel's stdout (stderr redirected in the
bootstrap) so tracebacks stream in order with prints.
"""
from __future__ import annotations

import os
import queue
import subprocess
import sys
import threading
import time

_BOOTSTRAP = r"""
import sys, traceback
sys.stderr = sys.stdout
_ns = {"__name__": "__console__"}
while True:
    _line = sys.stdin.readline()
    if not _line:
        break
    _line = _line.strip()
    if _line.startswith("__WB_ENV__"):
        try:
            from src.console_env import prepare
            _ns.update(prepare(_line.split(" ", 1)[1].strip() if " " in _line else None))
        except BaseException:
            traceback.print_exc()
        sys.stdout.write("__WB_DONE__\n")
        sys.stdout.flush()
        continue
    if not _line.startswith("__WB_CODE__"):
        continue
    try:
        _n = int(_line.split()[1])
    except Exception:
        continue
    _code = "".join(sys.stdin.readline() for _ in range(_n))
    try:
        exec(compile(_code, "<console>", "exec"), _ns)
    except BaseException:
        traceback.print_exc()
    sys.stdout.write("__WB_DONE__\n")
    sys.stdout.flush()
"""

_DONE = "__WB_DONE__"


class KernelTimeout(RuntimeError):
    pass


class ConsoleKernel:
    """One persistent interpreter. Serial by design: the job manager already
    runs one job at a time, and a kernel run owns the pipe until done."""

    def __init__(self) -> None:
        self._proc: subprocess.Popen | None = None
        self._queue: queue.Queue[str | None] = queue.Queue()
        self._reader: threading.Thread | None = None
        self._lock = threading.Lock()

    # -- lifecycle --
    def _start(self) -> None:
        env = os.environ.copy()
        env["PYTHONUNBUFFERED"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        engine_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        env["PYTHONPATH"] = os.pathsep.join(
            part for part in (engine_root, env.get("PYTHONPATH", "")) if part
        )
        self._proc = subprocess.Popen(
            [sys.executable, "-u", "-c", _BOOTSTRAP],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            cwd=engine_root,
            env=env,
        )
        self._queue = queue.Queue()
        out = self._proc.stdout
        assert out is not None

        def _read() -> None:
            try:
                for line in out:
                    self._queue.put(line.rstrip("\n"))
            except Exception:
                pass
            self._queue.put(None)

        self._reader = threading.Thread(target=_read, daemon=True)
        self._reader.start()

    def restart(self) -> None:
        with self._lock:
            self._kill_locked()
            self._start()

    def _kill_locked(self) -> None:
        proc = self._proc
        self._proc = None
        if proc is not None:
            try:
                if proc.stdin:
                    proc.stdin.close()
            except Exception:
                pass
            try:
                proc.kill()
            except Exception:
                pass
            try:
                proc.wait(timeout=5)
            except Exception:
                pass

    def shutdown(self) -> None:
        with self._lock:
            self._kill_locked()

    # -- execution --
    def _send(self, payload: str) -> None:
        """Write one framed message, restarting a kernel that has died."""
        assert self._proc is not None and self._proc.stdin is not None
        try:
            self._proc.stdin.write(payload)
            self._proc.stdin.flush()
        except (BrokenPipeError, ValueError) as exc:
            self._kill_locked()
            raise RuntimeError(f"console kernel died before accepting code: {exc}") from exc

    def _read_until_done(
        self, deadline: float, timeout_seconds: int, emit, collected: list[str]
    ) -> None:
        """Collect kernel output until its __WB_DONE__ marker."""
        assert self._proc is not None
        while True:
            remaining = deadline - time.time()
            if remaining <= 0:
                self._kill_locked()
                raise KernelTimeout(
                    f"console code killed after exceeding {timeout_seconds}s (kernel restarted)"
                )
            try:
                item = self._queue.get(timeout=min(remaining, 0.5))
            except queue.Empty:
                if self._proc.poll() is not None:
                    raise RuntimeError("console kernel exited unexpectedly")
                continue
            if item is None:
                raise RuntimeError("console kernel exited unexpectedly")
            if item.strip() == _DONE:
                return
            collected.append(item)
            emit(item)

    def run(self, code: str, timeout_seconds: int = 300, emit=None, site_path: str | None = None) -> list[str]:
        """Run code in the persistent namespace; emit(line) streams output.

        A `site_path` rebinds `aoi`, `geometry` and `site` in the namespace first,
        so each run of a session sees the AOI currently drawn -- the names never
        go stale. That rebinding is its own exchange with the kernel, which is
        why it completes before the code is sent.
        """
        emit = emit or print
        with self._lock:
            if self._proc is None or self._proc.poll() is not None:
                self._kill_locked()
                self._start()
            collected: list[str] = []
            deadline = time.time() + timeout_seconds
            if site_path:
                self._send(f"__WB_ENV__ {site_path}\n")
                self._read_until_done(deadline, timeout_seconds, emit, collected)
            lines = code.splitlines()
            self._send(f"__WB_CODE__ {len(lines)}\n" + "\n".join(lines) + ("\n" if lines else ""))
            self._read_until_done(deadline, timeout_seconds, emit, collected)
            return collected
