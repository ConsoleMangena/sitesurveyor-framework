# SiteSurveyor Supabase Pro operations runbook

Operations for the hosted Supabase project behind SiteSurveyor. This runbook
covers the Pro plan itself: subscription, compute, Postgres backups, billing
controls and monitoring. Storage backup and restore is implemented separately
with its own runbook, [`STORAGE_BACKUP_RESTORE.md`](STORAGE_BACKUP_RESTORE.md);
section 7 explains why the two cannot be merged.

Project identification (from `supabase/config.toml` and `DEPLOYMENT.md`):

| Item | Value |
| --- | --- |
| Project ref | `synjfveewyoyuwytaasr` |
| Project URL | `https://synjfveewyoyuwytaasr.supabase.co` |
| Postgres major version | 17 (`major_version` in `supabase/config.toml`) |
| Schema source | `supabase/migrations/`, applied with `npm run db:push` |

## How to read the labels

- **[Manual]** — a step performed in the Supabase dashboard or another external
  console. The repository cannot do it, and no workflow in `.github/workflows/`
  performs it.
- **[Repo]** — something this repository provides; follow the linked command
  or runbook to use it.

Two deliberate limits. First, dashboard navigation changes between releases, so
this runbook names the *capability* to look for rather than inventing click
paths; confirm exact menu locations in the dashboard and the official Supabase
docs at the time you run the step. Second, no Supabase Management API
integration exists in this repository and none is assumed here; anything that
would need one stays a manual step until someone builds and verifies it.

Provider rates quoted below come from `PRICING.md`, which read them from
supabase.com/pricing on 2026-11-03. Re-check before relying on them.

## 1. Plan: upgrade to Pro and validate it [Manual]

Upgrading is done in the Supabase dashboard, in the organization's plan/billing
settings. Pro is $25/month per organization, not per project (`PRICING.md`;
[Supabase billing docs](https://supabase.com/docs/guides/platform/billing-on-supabase)).
Nothing in this repository can upgrade, downgrade or renew a plan.

Validate after any upgrade or renewal, and monthly:

- the dashboard shows the organization on the Pro plan, covering this project;
- the included allowances match what `PRICING.md` records (100 GB file storage,
  250 GB/month egress on Pro);
- the payment method on file is current.

## 2. Compute: check and optionally change [Manual]

- **Check:** the dashboard's project reporting shows the current compute
  instance and its utilisation (CPU, memory, disk). Review it with the monthly
  usage pass (section 6).
- **Change (optional):** Pro lets you move to a different compute size from the
  dashboard. A compute change restarts the database, so plan a maintenance
  window, run it outside working hours, and confirm current behaviour and
  pricing in the dashboard before confirming.
- **When to change:** on sustained CPU, memory or disk pressure in the
  monitoring trends, not in reaction to a single spike.

[Repo] nothing: no script or workflow in this repository inspects or changes
compute.

## 3. Postgres backups: confirm daily backups and run a restore drill [Manual]

- **Confirm daily backups.** Pro includes daily database backups. In the
  dashboard, find the project's database backup capability and confirm: (a)
  backups exist and are recent, (b) the retention window shown there, (c) a
  backup can be restored or downloaded. Record the retention window in your ops
  notes; it defines the worst-case database data loss between drills.
- **Restore drill, quarterly at minimum.** Restore a recent backup to a scratch
  project or a local instance, then verify: the migrations table matches
  `supabase/migrations/`, row counts look right on core tables (`workspaces`,
  `attachments`, `workspace_artifacts`), and the web app can sign in against the
  restored copy. A backup that has never been restored is an assumption, not a
  backup.
- **Critical boundary:** these backups contain the Postgres database only. They
  do **not** contain Storage bytes (section 7).

## 4. Point-in-time recovery (PITR), optional [Manual]

- Pro offers point-in-time recovery as a paid add-on: instead of restoring to a
  daily snapshot, you restore to any second inside the PITR retention window.
- Decide from your recovery point objective. If losing up to a day of database
  writes is acceptable, daily backups suffice; if not, check PITR pricing in the
  dashboard before enabling it, because it bills separately.
- If PITR is enabled, rehearse a PITR restore in the quarterly drill (restore to
  a chosen timestamp, not just the latest snapshot).
- Whatever you decide, record it: the checklist item "recovery capability
  tested" must name which mechanism was actually tested.

## 5. Spend Cap, usage and billing alerts [Manual]

All three are dashboard/organization settings. Nothing in this repository sets
them.

- **Spend Cap.** Supabase's spend control limits usage-based charges. Confirm
  its current state for this project and decide deliberately: with the cap on,
  services can be throttled or paused when limits are hit; with it off,
  overages bill to the payment method. Given the overage rates in `PRICING.md`
  (file storage $0.0213/GB/month, egress $0.09/GB, database storage
  $0.125/GB/month), an unattended project with the cap off can produce a
  surprise invoice.
- **Usage.** Review the dashboard's usage/reporting page monthly for database
  size, Storage bytes, egress, Auth MAU, Realtime and Edge Function usage.
  Section 6 lists what to compare against.
- **Billing alerts.** Configure the usage/billing notifications the dashboard
  offers (for example email thresholds) so an overage is noticed before the
  invoice arrives. Confirm the exact alert options in the dashboard; they
  change between releases.

## 6. Monitoring: what to watch [Manual, with Repo helpers]

Review monthly in the dashboard. "Included/overage" figures are from
`PRICING.md`; re-verify them before acting on an overage.

| Signal | What to check [Manual] | Included on Pro / overage | Repo helper [Repo] |
| --- | --- | --- | --- |
| Database disk | Database size reporting and its growth trend | Database storage overage $0.125/GB/month | `get_database_size()` and `get_tables_size()` RPCs (migration `20260904100000_database_size_functions.sql`) surface size in-app |
| Storage | Total bytes across all buckets | 100 GB included; $0.0213/GB/month overage | Per-workspace quota enforcement, section 7 |
| Egress | Bandwidth/egress reporting | 250 GB/month included; $0.09/GB overage | None. `PRICING.md` assumption S1 records that normal traffic is expected to sit inside the included allowance |
| Auth MAU | Monthly active users against the plan's included allowance | Check the current allowance on the pricing page/dashboard; `PRICING.md` does not record it | None |
| Realtime | Concurrent connections and message volume | Check current plan limits in the dashboard | None |
| Edge Functions | Invocations, duration and errors for the 10 functions in `supabase/functions/` | Check current plan limits in the dashboard | Function source lives in the repo; deployment is `npm run functions:deploy`, run by a developer, not CI |
| Storage backup runs | GitHub Actions workflow run status; destination prefix listing shows a new `<backupId>/` per run | Destination provider storage/egress/request charges (cost formula in `STORAGE_BACKUP_RESTORE.md`) | `npm run storage:doctor -- --live` (read-only); the workflow runs it as a preflight before every real backup |

The dashboard does not email you about any of this unless the alerts in
section 5 are configured, so put the monthly review on a calendar.

## 7. Storage backup and restore: separate from Postgres backups

**Boundary fact:** Pro database backups (daily backups and PITR) are Postgres
backups. Storage objects live in S3-compatible object storage, separate from
Postgres; a database backup contains at most the `storage.objects` metadata
rows, never the file bytes. Restoring the database therefore restores no
uploaded file.

**Consequence:** Storage needs its own backup implementation. That
implementation is documented in
[`STORAGE_BACKUP_RESTORE.md`](STORAGE_BACKUP_RESTORE.md) [Repo]. That runbook is the authority for:

- **credential ownership:** who holds the S3-compatible credentials and where
  they live;
- **encrypted, independent copies:** backups encrypted and stored independently
  of the Supabase project, so losing the project or its account does not lose
  the copies;
- **retention:** how many copies are kept and for how long;
- **restore drills:** how a Storage restore is rehearsed and verified.

**Storage policy context (the chosen policy, enforced in the repo):** each
workspace gets a 500 MB base quota (`workspaces.storage_limit_mb`, default 500,
migration `20260904110000_storage_quota.sql`) plus purchased packages
(`workspace_storage_purchases`, plans 10 GB / 50 GB / 100 GB, migration
`20261031100000_workspace_storage_purchases.sql`). Usage per workspace is
computed by the `get_workspace_storage_usage(uuid)` RPC, which migration
`20270108000000_workspace_storage_quota_all_buckets.sql` rewrote to count every
covered bucket against the base plus active purchases. Per `PRICING.md`,
expired purchases stop counting toward the quota but the bytes are never
auto-deleted, so dashboard Storage totals can exceed the sum of active quotas;
that is expected, not a leak.

**Bucket coverage:** the application and schema reference six workspace-owned
buckets, and all six now have bucket-creation migrations:

| Bucket | Created by | Notes |
| --- | --- | --- |
| `workspace-private` | migration `20270108000000_workspace_storage_quota_all_buckets.sql` (private bucket and member RLS) | attachment uploads (the web app's default bucket) and file-anchor tables; members write `{workspace_id}/{ts}-{rand}-{filename}` |
| `workspace-public` | migration `20270108000000_workspace_storage_quota_all_buckets.sql` (public bucket, public read and member-write RLS) | public attachment uploads under the same path shape |
| `portfolio-media` | migration `20260824140000_portfolio_richer.sql` (public bucket) | `{workspace_id}/{kind}-{ts}.jpg` |
| `asset-media` | migration `20260922100000_asset_photos.sql` (public bucket) | `{workspace_id}/photo-{ts}-{rand}.jpg` |
| `survey-deliverables` | migration `20261106150000_satellite_surveys.sql` (private bucket) | `{workspace_id}/{run_id}/{filename}`, written by the worker with the service role |
| `workspace-artifacts` | migration `20270106000000_workspace_artifacts.sql` (private bucket) | `{workspace_id}/{kind}/{site_slug}/{cache_key}/{filename}`, engine + members |

All six are listed by `public.workspace_storage_bucket_ids()` (migration
`20270108000000_workspace_storage_quota_all_buckets.sql`) as the buckets whose
objects count against the workspace quota, with ownership read from the first
path segment. The backup tool defaults to every bucket returned by the Storage
API, covering these six and any bucket created later. See
`STORAGE_BACKUP_RESTORE.md` for credentials, encryption, retention and restore
commands.

The migration declares reviewed RLS policies for all six buckets and resets all
21 recognized policy definitions, so a broad policy cannot survive by reusing a
known name. Its preflight stops for manual review if it finds **any unrecognized
`storage.objects` policy**, including a broad `using (true)` policy that names
no bucket; do not bypass that guard. Attribution and indexing behavior are owned by the migration file itself
(`20270108000000_workspace_storage_quota_all_buckets.sql`), which is
maintained separately from this runbook — treat it as authoritative. As that
file documents: usage attribution follows a canonical lowercase UUID prefix
(legacy mixed-case or bare-UUID object names are not counted), no custom
index is created on `storage.objects` (the platform does not permit one),
and whether the platform's own indexes serve the quota SUM queries as an
index range scan rather than a sequential scan is **not yet verified** —
check the query plan on the live project (for example with `EXPLAIN`)
before relying on quota performance at scale, and review workspace usage
after applying. Quota enforcement uses an `AFTER` trigger with a
per-workspace advisory lock under `READ COMMITTED` (the Supabase default).
Policy changes on `storage.objects` can take strong locks; plan a
maintenance window for a large live table. PGlite tests cover policies, upserts and lock acquisition,
but a full fresh-stack apply and true multi-connection concurrency still
require live verification. A real restore drill is also
required before relying on the backups.

### Staged rollout for the Storage backup schedule [Repo + Manual]

Do these in order; each stage gates the next. The Repo stages are commands
from `STORAGE_BACKUP_RESTORE.md`; the Manual stages are dashboard steps this
repository cannot perform.

1. **Offline doctor [Repo]** — `npm run storage:doctor` with the real
   environment loaded locally. Fix every FAIL (required variables, Node
   version, host-only http(s) endpoints, encryption configured). Prints
   variable names only, never values.
2. **Read-only live doctor [Repo]** — `npm run storage:doctor -- --live`.
   Read-only only: Supabase `listBuckets` plus one bounded S3
   `ListObjectsV2` page (`max-keys=1000`, single request, pagination not
   followed) under the backup prefix; never uploads, deletes, creates
   buckets or restores.
3. **Small real backup [Repo]** — one small bucket, encrypted; verify the
   manifest and objects in the destination console.
4. **Restore dry-run [Repo]** — `restore.ts --backup=<id>` without `--apply`;
   read the plan and confirm it changes nothing.
5. **Scratch-project restore drill [Repo + Manual]** — restore into a
   scratch Supabase project with `--apply`, verify bytes/sizes/hashes, and
   re-apply Storage RLS policies. Record the drill in the ops notes; a backup
   that has never been restored is an assumption.
6. **Confirm the Pro dashboard basics [Manual]** before the schedule runs
   unattended: compute size and utilisation (section 2), daily Postgres
   backups exist and are recent (section 3), the PITR decision is made and
   recorded (section 4), and Spend Cap plus billing alerts are in the
   intended state (section 5). The Storage backup does not cover Postgres;
   both mechanisms must be in place.
7. **Enable the schedule [Manual]** — set every required repository secret
   and push/enable the workflow, then watch the first few runs. The workflow
   runs the read-only doctor as a preflight before every real backup and
   fails visibly when secrets are missing.

**Cost formula [Repo + Manual]:** every run is a full backup, so destination
storage ≈ total source bytes × retention copies kept, plus provider charges
(storage $/GB-month × stored GB, egress $/GB × transferred GB, per-request
charges); source egress also counts against the Pro plan's allowance
(section 6). The worked formula lives in `STORAGE_BACKUP_RESTORE.md`
("Cost model"); review it against current usage before choosing the keep
count, because unapplied retention grows one copy per run without bound.

**Monitoring and rollback:** watch workflow run status and the destination
prefix listing (section 6 table); repeat the restore drill quarterly. To stop
the schedule, disable the workflow in the GitHub Actions tab or remove the
`schedule:` trigger via pull request — existing backups stay restorable.
Rolling back a bad backup means restoring an earlier `<backupId>`, never
hand-deleting destination objects outside an explicit `--apply-retention`
run.

## 8. Operational checklist

Before enabling the Storage backup schedule [Repo + Manual] (section 7):

- [ ] Offline doctor passes (`npm run storage:doctor`)
- [ ] Read-only live doctor passes (`npm run storage:doctor -- --live`)
- [ ] Small real backup verified in the destination console
- [ ] Restore dry-run reviewed and scratch-project restore drill recorded
- [ ] Pro dashboard basics confirmed: compute (section 2), daily DB backups
      (section 3), PITR decision (section 4), Spend Cap and alerts (section 5)
- [ ] Cost formula reviewed against current usage (section 7)

Monthly [Manual]:

- [ ] Plan still Pro, payment method current (section 1)
- [ ] Usage review: database disk, Storage, egress, Auth MAU, Realtime, Edge
      Functions (section 6)
- [ ] Billing alerts still configured and reaching a monitored inbox (section 5)
- [ ] Spend Cap state confirmed as intended (section 5)

Quarterly [Manual]:

- [ ] Postgres restore drill performed and recorded (section 3)
- [ ] PITR decision reviewed; if enabled, a PITR restore rehearsed (section 4)
- [ ] Storage restore drill performed per `STORAGE_BACKUP_RESTORE.md` and
      recorded (section 7) [Repo]

On change [Manual]:

- [ ] Before applying `20270108000000_workspace_storage_quota_all_buckets.sql`:
      review Storage policies and resolve any unrecognized policy named by the
      migration's preflight guard (section 7)
- [ ] After upgrading or renewing Pro: validate the allowances (section 1)
- [ ] After any compute change: note the restart window and re-check monitoring
      baselines (section 2)

Repository-provided capabilities [Repo]:

- Schema and quota enforcement ship via `supabase/migrations/` (apply with
  `npm run db:push` when deploying schema changes)
- In-app size/usage RPCs: `get_database_size()`, `get_tables_size()`,
  `get_workspace_storage_usage(uuid)`

## Dependencies and related documents

- [`STORAGE_BACKUP_RESTORE.md`](STORAGE_BACKUP_RESTORE.md) [Repo]: the
  S3-compatible Storage backup/restore runbook (credential ownership,
  encrypted independent copies, retention, restore drills, and coverage of all
  buckets returned by the Storage API).
- [`PRICING.md`](PRICING.md): provider rates and the internal cost model.
  Re-verify rates before changing any price.
- [`DEPLOYMENT.md`](DEPLOYMENT.md): links here; covers Render and desktop
  deployment, not Supabase operations.
- `supabase/config.toml` and `supabase/migrations/`: project ref, Postgres
  version and schema as code.
