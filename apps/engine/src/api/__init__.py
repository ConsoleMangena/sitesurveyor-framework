"""
Local workbench API: the Earth Observation engine as a service.

`python -m src.api` starts a FastAPI server on 127.0.0.1 that the desktop
shell (Tauri) spawns and the workbench UI talks to. It is a fourth face of
the same engine — every endpoint wraps `src.config`, `src/fetch_data`,
`src/engines/*` and `src/report`, never re-implementing them.

Bound to localhost only, on purpose: this is an analyst's own machine and
data. It is not the platform's survey pipeline (worker + Edge Functions)
and never will be.
"""
