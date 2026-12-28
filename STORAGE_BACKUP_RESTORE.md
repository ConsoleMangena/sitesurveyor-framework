# Supabase Storage backup and restore

Automation for backing up **every Supabase Storage bucket** of this project to
an **S3-compatible destination** (AWS S3, Cloudflare R2, Backblaze B2, MinIO,
Wasabi, ...) and restoring from it safely. Implemented in
`scripts/supabase-storage-backup/` with **zero npm dependencies** (Node
built-ins only), so the tests need no install and make **no network calls**.

> **Verification status: mock-tested only — not verified against live
> providers.** Every test in `scripts/supabase-storage-backup/test/` runs
> against in-memory fakes of the Supabase Storage and S3 APIs; no real
> Supabase project or S3-compatible bucket has been contacted. The SigV4
> signer is pinned to AWS's published example signature, but that does not
> prove end-to-end behavior against any specific provider. Before relying on
> the schedule, follow the
> [staged rollout](#staged-rollout-do-these-in-order-before-relying-on-the-schedule):
> offline doctor, read-only live doctor, a small real backup, a restore
> dry-run, then a scratch-project restore drill against your own project and
> destination (see also
> [Recovery limitations](#recovery-limitations-read-before-you-rely-on-this)).

The backup defaults to *all* buckets returned by the Storage API, including the
six current workspace buckets: `workspace-private`, `workspace-public`,
`portfolio-media`, `asset-media`, `survey-deliverables` and
`workspace-artifacts`. All six now have bucket-creation migrations;
`20270108000000_workspace_storage_quota_all_buckets.sql` also declares reviewed
RLS policies for all six buckets and stops for manual review if it finds an
unrecognized Storage policy. Buckets created later are included automatically.

> **Quota migration note:** the workspace quota migration
> (`20270108000000_workspace_storage_quota_all_buckets.sql`) is maintained
> separately from this runbook; treat the migration file as authoritative
> for usage attribution and indexing. It documents that no custom index is
> created on `storage.objects` (the platform does not permit one) and that
> whether the platform's own indexes serve the quota usage queries as an
> index range scan rather than a sequential scan is **not yet verified** —
> check the query plan on the live project before relying on quota
> performance at scale.

---

## What it does

**Backup** (`backup.ts`)

1. Lists all buckets (service role key) and recursively lists every object
   (folder walk + limit/offset pagination).
2. Downloads each object, computes its **SHA-256**, and records key, size,
   hash, content type and last-modified in a **manifest**.
3. Optionally **encrypts** each payload client-side (AES-256-GCM, key derived
   from a passphrase via scrypt) — encrypted by default, see below.
4. Uploads everything to the S3-compatible destination with **AWS Signature
   Version 4** signing (implemented from scratch on `node:crypto`), path-style
   URLs, under `<prefix>/<backupId>/…`.
5. Writes the manifest **last** (it is the commit record of the backup).
6. **Retention**: plans which old backups exceed the keep count; deletes only
   when `--apply-retention` is passed explicitly.

**Restore** (`restore.ts`)

1. Resolves the backup id (newest by default, or `--backup=<id>`), downloads
   and parses the manifest (decrypting it when encrypted).
2. Builds a plan against the current destination state.
3. **Dry-run is the default**: without `--apply` nothing is uploaded, created
   or deleted, and payload bodies are not even downloaded.
4. In an apply run, **every payload that would be written is downloaded,
   decrypted and verified against the manifest SHA-256 and size, and staged to
   a temp directory, before the first destination write** (preflight). A corrupt or tampered
   backup aborts with zero destination changes. Missing buckets are created
   only after preflight succeeds.
5. Existing objects are **skipped** unless `--overwrite` is passed explicitly
   (and `--overwrite` requires `--apply`). Restore never deletes destination
   objects that are not in the manifest.

Destination layout:

```text
<prefix>/<backupId>/manifest.json(.enc)
<prefix>/<backupId>/objects/<bucket>/<object key>(.enc)
```

`backupId` is a UTC timestamp with **millisecond precision**
(`YYYYMMDDTHHMMSS.mmmZ`), and a collision guard refuses to write into a prefix
that is already non-empty. CI runs are serialized; do not run concurrent local
backups because the local guard is check-then-act rather than an atomic S3
conditional write. **Legacy second-precision
ids (`YYYYMMDDTHHMMSSZ`) remain fully valid** for restore, latest-resolution
and retention; ordering compares parsed instants (a legacy id counts as `.000`
within its second), not raw string sort. `.enc` suffix marks
client-side-encrypted payloads.

---

## Requirements

- **Node.js 22.24.0** — pinned in CI (`node-version: 22.24.0`); any Node
  >= 22.18 with built-in TypeScript type stripping works locally (the repo
  convention: TypeScript run directly via `node file.ts`). No `npm install`
  needed for this tool.
- A Supabase **service role** key (full Storage access, including private
  buckets). Treat it like a password; never commit it.
- An S3-compatible bucket and credentials with: `s3:ListBucket`,
  `s3:GetObject`, `s3:PutObject`, and `s3:DeleteObject` (only needed when
  retention deletion is applied).

## Required credentials (environment variables)

| Variable | Required | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | yes | Project URL, e.g. `https://xyz.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Service role key (reads private buckets) |
| `BACKUP_S3_ENDPOINT` | yes | e.g. `https://s3.us-east-1.amazonaws.com` — **host-only, no path component** (rejected at config validation: signing covers only `/<bucket>/<key>`) |
| `BACKUP_S3_REGION` | yes | Signing region, e.g. `us-east-1` (R2: `auto`) |
| `BACKUP_S3_BUCKET` | yes | Destination bucket name |
| `BACKUP_S3_ACCESS_KEY_ID` | yes | Destination access key |
| `BACKUP_S3_SECRET_ACCESS_KEY` | yes | Destination secret key |
| `BACKUP_ENCRYPTION_PASSPHRASE` | yes* | Enables client-side AES-256-GCM encryption |
| `BACKUP_S3_SESSION_TOKEN` | no | For temporary credentials |
| `BACKUP_S3_PREFIX` | no | Key prefix, default `supabase-storage-backups` |
| `BACKUP_RETENTION_KEEP` | no | Default retention keep count |
| `BACKUP_MAX_OBJECT_BYTES` | no | Per-object limit, default `536870912` (512 MiB) |

\* Backups **refuse to run unencrypted** unless you pass `--allow-unencrypted`
explicitly. The GitHub Actions workflow requires the passphrase secret and
never passes that flag, so scheduled backups are always encrypted.

Endpoint examples (this tool uses path-style URLs; confirm that your chosen
provider and bucket support them before scheduling backups). Endpoints must be
**host-only** (an optional port is fine): a path component such as
`https://example.com/s3` is rejected during config validation, because the
SigV4 signature covers only `/<bucket>/<key>` and a path endpoint would make
every request URL diverge from its signed path:

```bash
# AWS S3
BACKUP_S3_ENDPOINT=https://s3.us-east-1.amazonaws.com BACKUP_S3_REGION=us-east-1
# Cloudflare R2
BACKUP_S3_ENDPOINT=https://<accountid>.r2.cloudflarestorage.com BACKUP_S3_REGION=auto
# Backblaze B2
BACKUP_S3_ENDPOINT=https://s3.us-west-004.backblazeb2.com BACKUP_S3_REGION=us-west-004
# MinIO
BACKUP_S3_ENDPOINT=https://minio.example.com BACKUP_S3_REGION=us-east-1
```

## Commands

```bash
# Preflight doctor: offline checks (no network), then read-only live checks
npm run storage:doctor
npm run storage:doctor -- --live

# Back up all buckets (encrypted; requires BACKUP_ENCRYPTION_PASSPHRASE)
node scripts/supabase-storage-backup/backup.ts
# or: npm run storage:backup

# Preview only: list buckets/objects, upload nothing
node scripts/supabase-storage-backup/backup.ts --dry-run

# Selected buckets, custom prefix
node scripts/supabase-storage-backup/backup.ts --buckets=portfolio-media,asset-media --prefix=prod-backups

# Retention: report what would be deleted (default), then actually delete
node scripts/supabase-storage-backup/backup.ts --keep=30
node scripts/supabase-storage-backup/backup.ts --keep=30 --apply-retention

# Restore: DRY-RUN by default — prints the plan, changes nothing
node scripts/supabase-storage-backup/restore.ts
# or: npm run storage:restore

# Restore the newest backup for real
node scripts/supabase-storage-backup/restore.ts --apply

# Restore a specific backup, one bucket (legacy second-precision ids also work)
node scripts/supabase-storage-backup/restore.ts --backup=20251228T015900.000Z --buckets=survey-deliverables --apply

# Replace existing objects (destructive; requires --apply)
node scripts/supabase-storage-backup/restore.ts --apply --overwrite

# Recreate buckets that are missing at the destination (after preflight)
node scripts/supabase-storage-backup/restore.ts --apply --create-missing-buckets
```

Run the tests (mocks/fixtures only, no network):

```bash
node --test "scripts/supabase-storage-backup/test/*.test.ts"
# or: npm run storage:backup:test
```

## Preflight doctor (`doctor.ts`)

`doctor.ts` is a redaction-safe preflight for this tool. It prints variable
**names**, never values, and sweeps every line of output through a redactor
that replaces the values of `SUPABASE_SERVICE_ROLE_KEY`,
`BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`,
`BACKUP_S3_SESSION_TOKEN` and `BACKUP_ENCRYPTION_PASSPHRASE` (raw and
URL-encoded forms) with `***`, so remote error messages cannot leak
credentials into logs.

- **Offline mode (default, no network):** validates the Node version
  (>= 22.18 for built-in TypeScript type stripping; CI pins 22.24.0), that
  all required variables are set, that `SUPABASE_URL` and
  `BACKUP_S3_ENDPOINT` are host-only http(s) URLs (an S3 endpoint path
  component **fails**, mirroring config validation; a `SUPABASE_URL` path
  only warns), and whether `BACKUP_ENCRYPTION_PASSPHRASE` is configured
  (missing = fail, because backups refuse to run unencrypted).
- **`--live` mode (read-only):** additionally calls Supabase `listBuckets`
  and a **single bounded** S3 `ListObjectsV2` page (delimiter,
  `max-keys=1000`, at most one request — continuation tokens are never
  followed, so preflight cost stays constant no matter how large the backup
  history grows) under the backup prefix, reporting the bucket count and the
  backup ids visible in that page. A partial first page is reported as
  "at least N backups visible" without claiming a newest backup (S3 lists
  lexicographically, so a first page holds the oldest ids). It **never**
  uploads, downloads payloads, deletes, creates buckets or restores; the
  mocked tests (`test/doctor.test.ts`) assert that every request it makes
  is a GET with an empty body and that the S3 listing is exactly one
  bounded request (pagination is not followed). Live checks are skipped
  when an offline check fails.

Exit codes: `0` = no failing check, `1` = at least one failure, `2` = usage
error.

```bash
npm run storage:doctor          # offline only
npm run storage:doctor -- --live # offline + read-only live checks
```

## Staged rollout (do these in order before relying on the schedule)

The tool is mock-tested only; each stage is a gate for the next. Do not skip
to the schedule.

1. **Offline doctor.** Run `npm run storage:doctor` locally with the real
   environment variables loaded (never commit them). Fix every FAIL.
2. **Read-only live doctor.** Run `npm run storage:doctor -- --live`.
   Confirms the service role key can list buckets and the S3 credentials can
   list the destination prefix, without writing anything.
3. **Small real backup.** `node scripts/supabase-storage-backup/backup.ts
   --buckets=<one-small-bucket>` (encrypted). Verify in the destination
   console that `<prefix>/<backupId>/manifest.json.enc` and the objects
   appear.
4. **Restore dry-run.** `node scripts/supabase-storage-backup/restore.ts
   --backup=<id>` (no `--apply`). Read the plan; it must list exactly what
   you expect and change nothing.
5. **Scratch-project restore drill.** Restore into a scratch/empty Supabase
   project (or disposable buckets) with `--apply`, then verify object bytes,
   sizes and hashes, and re-apply Storage RLS policies (see
   [Restore scope](#restore-scope-data-not-security-policies)). A backup
   that has never been restored is an assumption, not a backup.
6. **Enable the schedule.** Only now push the workflow to the default branch
   (or re-enable it) with every required secret set, and watch the first few
   scheduled runs. Until then, keep the workflow disabled or unmerged;
   missing secrets fail visibly rather than silently.

## Cost model: full backups multiply bytes

Every run is a **full** backup (no incremental copy or deduplication), so
budget with:

```text
destination storage      ≈ total source bytes × retention copies kept
egress per backup run    ≈ total source bytes (downloaded from Supabase;
                           counts against the Pro plan's egress allowance)
egress per restore       ≈ bytes actually restored (downloaded from the
                           destination provider)
provider charges         ≈ storage $/GB-month × stored GB
                           + egress $/GB × transferred GB
                           + request charges (PUT/GET/LIST per object)
```

Worked example with placeholder rates (substitute your provider's prices):
40 GB of source objects, daily schedule, 30 copies retained → ~1.2 TB stored
(40 GB × 30) and ~40 GB of source egress per run (~1.2 TB/month). If
retention is never applied, copies grow without bound (one per run), so
decide the keep count before enabling the schedule. Check both sides: the
Supabase project's egress allowance (see `SUPABASE_PRO_OPERATIONS.md`) and
the destination provider's storage/egress/request prices.

## Encryption format

Each encrypted payload is self-contained: `"SSB1"` magic (4 B) | scrypt salt
(16 B) | GCM nonce (12 B) | GCM tag (16 B) | ciphertext. The header is
authenticated as GCM AAD. The manifest records the **plaintext** SHA-256; the
GCM tag guarantees ciphertext integrity, and restore re-verifies the plaintext
hash after decryption before anything is uploaded.

**Losing `BACKUP_ENCRYPTION_PASSPHRASE` makes encrypted backups
unrecoverable.** Store it in a password manager and in the GitHub secrets.

Destination-side encryption (SSE-S3/SSE-KMS on the bucket) is an independent
layer you can enable on the provider; this tool's client-side encryption works
on top of it and does not depend on it.

## Retention safety rules

- Report-only unless `--apply-retention` is passed.
- Deletion candidates are restricted to **valid timestamped backup ids**
  (`YYYYMMDDTHHMMSS.mmmZ`, or legacy `YYYYMMDDTHHMMSSZ`) that **contain a
  manifest** — unrelated folders under a shared prefix are never touched
  (regression-tested).
- The backup written by the current run is never a deletion candidate, even
  with `--keep=0`.
- Latest-backup resolution applies the same id validation, so unrelated
  folders under a shared prefix are never picked as "latest".

## GitHub Actions

`.github/workflows/supabase-storage-backup.yml`:

- **Schedule**: daily at 03:41 UTC. **Manual dispatch** with inputs
  `apply_retention` (default false) and `keep` (default 30).
- Both jobs pin **Node 22.24.0** (`node-version: 22.24.0`).
- A **test job** (no secrets) runs for relevant push/PR changes and before
  every scheduled/manual backup. Push/PR runs skip the real backup job.
- The **backup job** checks all required secrets up front; if any is absent it
  **fails clearly** with a summary note, so an unconfigured schedule cannot
  look like a successful backup.
- After the secrets check and **before any real backup**, the backup job runs
  a **read-only doctor preflight** (`doctor.ts --live`): Supabase
  `listBuckets` plus one bounded S3 `ListObjectsV2` page (`max-keys=1000`,
  single request, pagination not followed) under the backup prefix. It never
  uploads, deletes, creates buckets or restores, and it fails the job before
  any write when a check fails.
- Manual and scheduled runs are **serialized** through a workflow concurrency
  group so they cannot write or prune the same backup prefix simultaneously.
- `BACKUP_ENCRYPTION_PASSPHRASE` is a **required** secret there; the workflow
  never passes `--allow-unencrypted`, so automation cannot silently create
  unencrypted backups. Retention deletion happens only when the dispatch input
  `apply_retention` is explicitly true.

Required repository secrets: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_S3_BUCKET`,
`BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`,
`BACKUP_ENCRYPTION_PASSPHRASE` (optional: `BACKUP_S3_SESSION_TOKEN`).

## Monitoring, rollback and disabling the schedule

- **Workflow runs:** watch the Actions tab. The backup job fails visibly when
  secrets are missing, when the read-only preflight fails, or when the backup
  itself errors; a broken configuration cannot produce a silently "successful"
  run.
- **Destination:** occasionally list `<prefix>/` in the provider console and
  confirm a new `<backupId>/manifest.json.enc` appears after each scheduled
  run, and that old copies disappear only after an explicit
  `--apply-retention` run.
- **Restore drills:** quarterly at minimum (see the checklist in
  `SUPABASE_PRO_OPERATIONS.md`); record which backup id was restored and what
  was verified.
- **Disable the schedule (rollback):** in the GitHub Actions tab, select the
  workflow and use **Disable workflow** (a manual dashboard step), or remove
  the `schedule:` trigger / the workflow file through a pull request. Existing
  backups in the destination are untouched and remain restorable with
  `restore.ts`. Clearing the secrets instead makes every run fail visibly,
  which is noisier but also safe.
- **Roll back a bad backup:** restore from an earlier `<backupId>`
  (`restore.ts --backup=<id> --apply`); never delete destination objects
  by hand outside an explicit `--apply-retention` run.

## Restore scope: data, not security policies

Restore recreates **bucket data** and, with `--create-missing-buckets`, the
**buckets themselves** (with the public/private flag recorded in the manifest).
It does **not** restore Storage **RLS policies** — those live in Postgres, not
in the objects. After recreating buckets, re-apply the policies, e.g.:

1. On a fresh project, apply `supabase/migrations/` so the bucket and policy
   definitions are recreated. On an existing project whose migrations are
   already recorded, re-apply the relevant Storage policy SQL explicitly;
   `supabase db push` does not rerun migrations that already applied.
2. Or re-create the policies in the Supabase dashboard
   (Storage → bucket → Policies), matching the previous project.
3. Verify with a non-service-role client that private buckets still reject
   anonymous reads.

## Recovery limitations (read before you rely on this)

- **RPO = the schedule interval.** With the default daily workflow, up to ~24 h
  of object changes can be lost. The database (Postgres) is **not** included —
  back it up separately (e.g. `supabase db dump` / pg_dump on a schedule).
- **Every run is a full backup.** There is no incremental copy or
  deduplication, so source egress and destination storage grow with the total
  bucket size and retention count. Set the schedule and retention from measured
  usage and provider prices.
- **Provider compatibility needs a live smoke test.** Mock tests and the AWS
  signature vector do not prove every S3-compatible implementation. Run a small
  manual backup and restore against the chosen Supabase project and destination
  before enabling the schedule.
- Auth users, secrets, edge-function code and Storage RLS policies are **not**
  part of this backup.
- **Passphrase loss = data loss** for encrypted backups (see above).
- Objects are processed **one at a time in memory**, capped by
  `BACKUP_MAX_OBJECT_BYTES` (default 512 MiB), checked against the listed size
  **before** download. Survey files larger than the cap are refused; raise the
  cap if your runner has the memory. Single-PUT S3 uploads also cap objects at
  5 GiB (multipart upload is not implemented).
- **Restore staging needs free disk.** An apply run stages every object that
  would be written in a temporary directory before uploading, so allow roughly
  the total restore size in free disk space in addition to per-object memory.
- **Partial restore is still possible if an I/O error strikes during the
  upload phase** (after preflight passed). Rerunning is safe and idempotent:
  already-restored keys are skipped unless `--overwrite` is passed, and every
  key selected for writing is verified again during preflight.
- Restore **never deletes** destination objects that are absent from the
  manifest; removing extra objects is a manual decision.
- `--overwrite` is the only destructive restore path and always requires an
  explicit flag combination (`--apply --overwrite`).
- Enable **bucket versioning** on the destination for extra protection against
  accidental deletion or overwrite of backups themselves.
- The manifest hashes verify integrity, not authenticity of the destination:
  protect the destination credentials like the Supabase service key.

## Development notes

- `scripts/supabase-storage-backup/lib/s3.ts` implements SigV4 from scratch;
  `test/s3.test.ts` pins it against the **AWS documented example signature**
  (`f0e8bdb8…6bdb41` for the classic `GET /test.txt` vector), so a signing
  regression cannot slip through.
- All clients take an injectable `fetch`; tests use stateful in-memory fakes of
  the S3 and Supabase Storage APIs (`test/helpers.ts`). No test performs real
  network calls or external changes.
