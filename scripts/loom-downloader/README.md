# Loom workspace downloader

Run this Cloud Run Job to stage Loom MP4s in a private GCS bucket. The job
streams each file to `loom-staging/<loom-workspace-id>/<loom-video-id>.mp4`,
records the source ID and available owner/title metadata, and logs one result
per video. Reuse the same workspace prefix to resume a run.

## Inventory and permissions

Use `--discover-spaces` to enumerate the selected Loom workspace’s open spaces.
The job checks the workspace ID,
then paginates through each space and nested folder. It downloads each video
ID once even when the video is shared into multiple spaces. To use a supplied
list, pass `--space <space-url>` once per space instead.

Discovery reports a count for each space and flags missing content when it
finds fewer videos or folders than Loom reports. It skips closed spaces and
personal libraries. Videos still require download permission.

### Optional CSV inventory

Start with the selected Loom workspace’s **Settings → Data → Engagement
Insights** export. Put the CSV in the staging bucket at
`loom-staging/<loom-workspace-id>/inventory.csv`. The job reads the
`Video ID`, `Creator Email`, and `Video Title` columns by default. The ID
column can also contain Loom share or embed URLs. Use `--id-column`,
`--owner-column`, and `--title-column` to map other headers. Only the ID
column is required to download. A member roster has no video IDs.

On Business and Business+ AI, the workspace export excludes video IDs from
other members’ private libraries. Have those members export their own Loom
inventory or supply the missing files, or obtain a full export from Atlassian.
Use `LOOM_INVENTORY` to select an additional CSV within the same workspace
prefix, such as `owner-01.csv`. Use a Loom session with download permission for
that batch. The job will report any ID Loom cannot supply as an MP4. Reconcile
the downloaded IDs against the combined inventory before considering the
workspace complete.

Keep inventories from other Loom workspaces in their own prefixes. If the
CSV contains a `Workspace ID` column, the job rejects rows that identify
another workspace. For exports without that column, scope comes from the
workspace selected when generating the inventory.

## Start a one-off run

Run from the checkout with `uv`, `gcloud`, and local Application Default
Credentials. The launcher opens Loom for sign-in on your first interactive
run, or when you pass `--login`. It keeps a private Loom session file under
`~/.config/fresh-cap/loom/` unless you pass `--session-file`.

On macOS, use `--brave-session` to reuse an open, signed-in Loom tab in Brave.
Open `brave://inspect/#remote-debugging`, allow remote debugging, and approve
the connection when Brave prompts. The launcher copies the Loom session to
the same local file and disconnects without closing your browser. Later runs
can reuse the file without `--brave-session`.

Check a known private video without staging anything:

```sh
./scripts/loom-downloader/run --workspace "$LOOM_WORKSPACE_ID" \
  --bucket "$LOOM_STAGING_BUCKET" --video "$LOOM_URL" --dry-run
```

To preview the workspace walk and check download access for three unstaged
recordings:

```sh
./scripts/loom-downloader/run --workspace "$LOOM_WORKSPACE_ID" \
  --bucket "$LOOM_STAGING_BUCKET" --discover-spaces --dry-run --limit 3
```

A limit caps download attempts after discovery. The job walks the selected
spaces and folders even for a limited run.

A dry run reads GCS metadata and checks whether Loom returns a signed media
URL. It does not fetch the media, upload secrets or objects, or deploy a job.
On a first sign-in it still saves the session locally.

Start a real Cloud Run test with up to three unstaged videos from a local
inventory. Repeat `--video "$LOOM_URL"` in place of `--csv` to test explicit
video IDs or links without an inventory.

```sh
./scripts/loom-downloader/run --project "$PROJECT" --region "$REGION" \
  --service-account "$JOB_SERVICE_ACCOUNT" --workspace "$LOOM_WORKSPACE_ID" \
  --bucket "$LOOM_STAGING_BUCKET" --csv ./video-inventory.csv --limit 3
```

The launcher stages the local CSV if supplied, uploads the Loom session to a
dedicated Secret Manager secret, grants the specified service account access
to that secret, builds the job from source, and starts an execution. The job
service account needs existing GCS read and object-creation permissions. The
launcher reuses an identical secret, CSV, and workspace job on a rerun. It uses
a conditional create for each staged MP4, so a rerun cannot overwrite a
completed object. Use `--wait` to wait for the execution and see its exit status.

To download from Loom spaces in Cloud Run, replace `--csv ./video-inventory.csv`
with `--discover-spaces` or the explicit `--space` arguments.

Without an explicit input option, the job uses the inventory CSV already in GCS.
Add `--inventory owner-01.csv` to select an alternate file in the workspace
prefix. Remove `--limit` to process all remaining videos. Previously staged
videos never count against the limit.

Look in the Cloud Run job logs for `staged`, `already_staged`, `failed`, and
`stopped`. If Loom expires the session, rerun with `--login`. If Loom rate
limits downloads, wait before rerunning.

## Hand off staged files to Fresh Cap

Use the `structure_saved` manifest from the staging run. Deploy the Fresh Cap
web build that includes `/api/internal/loom-imports/staged` and set a dedicated
random `LOOM_STAGED_IMPORT_SECRET` on the web service. Supply the same secret
in your shell through your secret store. The endpoint is disabled when the
server secret is unset. The command needs local GCP Application Default
Credentials with permission to read and create objects in the staging bucket.

```sh
./scripts/loom-downloader/run handoff \
  --workspace "$LOOM_WORKSPACE_ID" --manifest "$STRUCTURE_MANIFEST_URL" \
  --cap-url "$CAP_URL" --cap-org "$CAP_ORG_ID" --dry-run --limit 3
```

With the secret, dry run checks that each Loom owner's email belongs to an
existing member of the selected Fresh Cap workspace, verifies the storage
destination, and previews the placement. Without the secret a dry run still
checks GCS and prints Loom's owner metadata.

Replace `--dry-run` with `--apply --wait` to copy the three files inside GCS,
register the recordings under their original owners, and wait for playback
readiness. Use the same command to resume. The Loom ID and destination
workspace identify each recording across retries. The GCS copy is conditional
and a retry verifies its checksum. Missing owners and conflicting recordings
or placements are reported for resolution. The operator account never becomes
the recording owner.

Omit `--limit` to hand off every staged file. The command restores all paths,
including empty spaces and folders, once the full manifest is staged and
registration succeeds. Videos and collection links are private to the internet.
Open spaces are visible to workspace members. The original staging objects
stay in place. The command runs without access to Loom or a browser.

## Restore the space and folder structure

A real space crawl writes a `structure_saved` log entry with a GCS manifest
URL. The manifest includes empty folders, parent IDs, and each placement of
a video shared into multiple spaces. A limited download still captures the full
layout. The restore command checks that discovery reported no incomplete
spaces.

To restore just the hierarchy, set `CAP_API_KEY` to a Cap CLI access key from
a Fresh Cap organization admin, then preview the destination changes:

```sh
./scripts/loom-downloader/run restore \
  --workspace "$LOOM_WORKSPACE_ID" --manifest "$STRUCTURE_MANIFEST_URL" \
  --cap-url "$CAP_URL" --cap-org "$CAP_ORG_ID" --dry-run
```

Remove `--dry-run` to create the spaces and nested folders. Restored spaces are
open to organization members and their internet-facing collection links are
disabled. The command reuses uniquely named resources at the same scope and
stops on ambiguous names or conflicting access settings.

After registering the staged videos in Fresh Cap, pass `--video-map FILE`
with a JSON object mapping Loom video IDs to Fresh Cap recording IDs. The
command then applies each space and folder placement for the mapped recordings.
It preserves the file-to-placement mapping for shared videos, so a recording
can appear in more than one space without creating multiple copies. The API
key must belong to the owner of the recordings it places.

[Loom Engagement Insights export](https://support.atlassian.com/loom/docs/engagement-insights-data-exports/)
· [Loom download permissions](https://support.atlassian.com/loom/docs/download-your-loom-video/)

## Run the full migration as one Cloud Run job

Build the image from this directory. The image can still run the original
staging-only job with its default entry point. For the migration job, use
command `["python", "-u", "/app/pipeline.py"]` and default args
`["--dry-run"]`. Configure one task, one task in parallel, zero automatic
retries, and a 24-hour task timeout. Run one execution at a time.

Set these environment variables on the migration job:

| Variable                           | Example value                                                                                                           |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `LOOM_WORKSPACE_ID`                | `00000000-0000-8000-8000-000000000123`                                                                                  |
| `LOOM_STAGING_BUCKET`              | `example-cap-recordings`                                                                                                |
| `LOOM_MANIFEST`                    | `gs://example-cap-recordings/loom-staging/00000000-0000-8000-8000-000000000123/structure-0123456789abcdef01234567.json` |
| `CAP_URL`                          | `https://cap.example.com`                                                                                               |
| `CAP_ORG_ID`                       | `example-org-id`                                                                                                        |
| `LOOM_SESSION_FILE`                | `/secrets/loom/session.json`                                                                                            |
| `LOOM_HANDOFF_SECRET_FILE`         | `/secrets/cap/handoff`                                                                                                  |
| `DOWNLOAD_COPY_TIMEOUT` (optional) | `1200` seconds by default                                                                                               |

Mount two Secret Manager versions at the paths specified by
`LOOM_SESSION_FILE` and `LOOM_HANDOFF_SECRET_FILE`. The Loom secret
contains the saved Loom session JSON. The handoff secret contains the raw
temporary key already configured in `cap-web`. Grant the job's service account
access to those two versions through their secrets, plus GCS read, list, and
object-create permissions in the recordings bucket. Use the job service
account for GCS authentication. Supply the session and key through the mounts
at runtime. The image build context is restricted to downloader source and
dependency files.

Deploy `cap-web` with the handoff and built-in workspace placement fixes before
running the job. Keep the same manifest and Cap workspace across retries. The
manifest identifies the spaces and videos in the reconciled inventory.

Launch a full dry run using the configured default:

```sh
gcloud run jobs execute fresh-loom-import \
  --project=example-project --region=us-central1
```

The dry run verifies the Cap destination, previews any already staged
recordings, and checks Loom download access for one unstaged recording. If
Loom has no downloadable copy yet, it reports `would_request_mp4`. Applying
requests the copy through Loom's Download video operation and waits up to
`DOWNLOAD_COPY_TIMEOUT` seconds per recording (20 minutes by default). Set
this environment variable on the Cloud Run job when deploying, for example
`1800` for 30 minutes. The dry run makes no regeneration request and writes no
objects or Cap records. Its `cap_preflight_remaining` count shows how many
owner and placement checks need the staged files.

Launch the migration with:

```sh
gcloud run jobs execute fresh-loom-import \
  --project=example-project --region=us-central1 --args=--apply
```

The job stages the pinned inventory. It checks each staged owner and placement
against Cap before submitting that recording, then waits after each batch of
three. Downloads or registrations that fail are logged by title. The job
continues with the accessible recordings and reports a failed execution if
any selected recordings are missing or incomplete.
It restores empty spaces and folders after the full set finishes. Use
`--args=--apply,--limit=3` for a limited test with staged files selected first.
`--batch-size=N` and `--batch-timeout-minutes=N` override the defaults of three
recordings and 120 minutes per batch.

Use `--args=--apply,--download-workers=3` to stage up to three videos at once
within the same Cloud Run task. The default is one. Each worker claims a
distinct recording and uses its own connections to Loom and GCS. If Loom
rate-limits a worker, the pool stops claiming new recordings. In-flight work
can finish, and a rerun skips the objects already staged. Cap registration and
processing still use their own batches after staging.

The execute commands return once the job is submitted. Use Cloud Run execution
logs to follow `pipeline_plan`, `pipeline_staging_finished`, `playable`, and
`pipeline_finished`. A successful full run reports `missing_staging: 0`,
`failed: 0`, `still_processing: 0`, and a `complete` count matching the manifest.
Rerun the same command after resolving any failure. The runner reuses staged
objects and Cap's existing records, and it stops submitting new batches if a
batch times out. Verify playback before removing the temporary handoff secret.

### Import staged files with multiple workers

To import the recordings already in GCS and defer missing Loom files, run:

```sh
gcloud run jobs execute fresh-loom-import \
  --project=example-project --region=us-central1 \
  --args=--import-only,--import-workers=3
```

This mode uses the manifest, GCS, and Fresh Cap. It skips Loom preparation and
downloads. The summary still reports the number of missing files under
`missing_staging`. Success in this mode means the staged recordings were
imported and processed. A later `--apply` run picks up any missing files and
restores empty spaces and folders when the entire manifest is ready.

`--import-workers` defaults to one and can also be used with `--apply`. It
parallelizes Cap registration, server-side GCS copies, and submission for
processing. `--batch-size` caps the number submitted before waiting for
completion, including recordings already in progress that the job encounters.
Cap's media server applies its own encode concurrency.

### Request missing MP4s from your Mac

Use the existing structure manifest and saved Loom session. This pass reads
the manifest and staged inventory, skips staged files and any MP4 already
ready in Loom, and requests missing copies. It checks at most one recording
per second and stops if Loom rate-limits the session. It does not poll after
requesting a copy, download any media, write to GCS, or contact Cap.

```sh
export LOOM_WORKSPACE_ID='00000000-0000-8000-8000-000000000123'
export LOOM_STAGING_BUCKET='example-cap-recordings'
export LOOM_MANIFEST="gs://$LOOM_STAGING_BUCKET/loom-staging/$LOOM_WORKSPACE_ID/structure-0123456789abcdef01234567.json"
./scripts/loom-downloader/run pipeline --prepare-only
```

Set `LOOM_SESSION_FILE` only if you use a different local session file.
Add `--limit 3` for a test on the first three unstaged items. Check
`pipeline_prepare_finished` for counts of `mp4_requested`,
`mp4_already_ready`, failures, and items left unexamined. The normal
`--apply` run looks up fresh signed URLs and uses copies that Loom has
finished preparing.
