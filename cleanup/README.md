# Cleanup audit — December 2026

Four read-only audits of the tree at `7f8da22`, each recording for one area what is
dead, what it costs, and what would break if it were removed. They are the evidence
behind commit `e0595f4`, which applied the source and asset removals, and behind the
caches deleted afterwards.

| Manifest | Area |
| --- | --- |
| [`build-artefacts.md`](build-artefacts.md) | dependency trees, bundler output, cargo targets, Turbo cache, coverage, Supabase CLI state, LaTeX output |
| [`source-files.md`](source-files.md) | TypeScript, React and Rust files with no reference from a build, test or route |
| [`binaries-and-media.md`](binaries-and-media.md) | committed images, PDFs, archives, fonts, fixtures — including duplicate groups |
| [`repository-hygiene.md`](repository-hygiene.md) | root docs, `scripts/`, root configs, `.github/`, workspace layout |

Every row states whether the path is tracked or ignored, its size, why it is dead,
and the command that proves nothing references it. The manifests also list what was
examined and deliberately **kept**, because the reason to keep a file is worth as
much as the reason to delete one:

- `.gitleaks.toml` — found by root auto-discovery; removing it disables secret scanning
- `ai-gateway/.../openclaw-runner.ts` — imported through a computed
  `pathToFileURL` specifier, so no static reference exists
- `DOCS_AUDIT.md` — cited by `supabase/migrations/20260823000000_base_schema.sql`
- `apps/web/public/paper/sitesurveyor-preprint.pdf` — `.github/workflows/zenodo.yml`
  gates on the path; the bytes were refreshed, the file never removed
- duplicate brand assets — one side of each group is live
- `supabase/.temp/` — CLI link state; deleting it costs a `supabase link` with the
  database password
- `apps/desktop/src-tauri/target/release/bundle/` — the only local installers

## What was applied

- 95 tracked files removed (29 source files, 66 assets), verified by typecheck,
  1,392 tests, build and lint at its unchanged baseline.
- Ignored build output deleted: `.turbo`, `apps/web/coverage`, `apps/web/dist`,
  `ai-gateway/sitesurveyor-mcp/dist`, and the per-package `.turbo` log directories.
- Rust incremental compilation caches deleted (`src-tauri/target/{debug,release}/incremental`,
  `engine-rs/target/debug/incremental`), freeing ~14 GB on the build volume.
- Compiled lockfiles and the full dependency trees were **kept**, so the next build
  stays warm.
