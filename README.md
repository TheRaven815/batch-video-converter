# Batch Video Converter

[![CI](https://github.com/TheRaven815/batch-video-converter/actions/workflows/ci.yml/badge.svg)](https://github.com/TheRaven815/batch-video-converter/actions/workflows/ci.yml)
[![Docker](https://img.shields.io/badge/docker-ready-blue?logo=docker)](Dockerfile)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-blue?logo=python)](https://www.python.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Self-hosted batch video converter: browse server-side media folders and queue FFmpeg conversions from a web UI. Built for Raspberry Pi, small VPS, and Docker/Coolify — with a local dev mode that needs no Redis.

Source media stays read-only by default; an opt-in setting can write converted files next to the originals and optionally remove the original after success. All other runtime data lives under a single `DATA_ROOT`. No personal data or host paths leak to the frontend.

## Table of Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Technology Stack](#technology-stack)
- [Supported Formats](#supported-formats)
- [Requirements](#requirements)
- [Quick Start With Docker Compose](#quick-start-with-docker-compose)
- [Local Development Without Docker](#local-development-without-docker)
- [Frontend Development](#frontend-development)
- [Docker and Coolify](#docker-and-coolify)
- [Environment Variables](#environment-variables)
- [API Summary](#api-summary)
- [Frontend Usage](#frontend-usage)
- [Test Commands](#test-commands)
- [Directory Structure](#directory-structure)
- [Security and Path Notes](#security-and-path-notes)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

## Features

- **Authentication**: JWT login with first-run setup screen, bcrypt passwords, short-lived tokens.
- **Modern Animated Multi-Theme UI**: Responsive interface with smooth top-layer dialogs, skeleton loaders, density controls, and multilingual support (EN/TR). Includes **7 built-in themes** (*Obsidian Studio*, *Daylight Crisp*, *Midnight Aurora*, *Amber Cinema*, *Nordic Frost*, *Sakura Dusk*, *Emerald Terminal*) plus OS *System* auto-switching and an interactive **Custom Theme Studio** with live WCAG contrast ratings and JSON import/export so users can build and share their own themes.
- **Server-Side Media Browser & Full Folder Conversion**: Browse configured `MEDIA_MOUNTS` roots (or upload files directly), or click **Convert folder** on any directory to recursively scan all video files, inspect sizes/formats/subfolders, and selectively **ignore/exclude** individual files or subfolders before staging or queuing.
- **Batch Queue & Idempotency**: Batch job creation with pre-flight validation and idempotent `Idempotency-Key` support.
- **Optimized FFmpeg Conversion Engine**: Fast priority-aware dequeue (`high` → `normal` → `low`), zero idle SQLite writes in local mode, universal `yuv420p` H.264 output, VP9 `-cpu-used` preset mapping, `-nostdin` safety, destination-aware disk monitoring, bounded log size, hung-process kill escalation, graceful shutdown, and stale-job recovery.
- **Export Controls**: Container (`MP4`, `MKV`, `WebM`), explicit video codec (`H.264`, `H.265/HEVC`, `VP9`), video stream copy (remux), audio handling (`copy`, `AAC`, `MP3`, `Opus`), subtitle embedding or separate SRT extraction with language/stream selection, and skip-existing-output toggle.
- **Output Destination Setting**: Write to the app outputs folder or next to the original file, with an optional delete-source-after-success switch (off by default).
- **Queue Dashboard**: Clickable metric filter tiles, SSE live updates + poll fallback, batch summaries, bulk actions (cancel/start/archive/delete), system resource/hardware-encoder telemetry, and recent outputs with bounded-concurrency thumbnails and preview/download.
- **MP4 Repair Tool**: One-click remux (`ffmpeg -c copy -fflags +genpts -movflags +faststart`) for fragmented or non-seekable MP4s.
- **Flexible Storage**: Redis-backed queue/storage for Docker/production; SQLite-backed local queue for single-machine dev.
- **Docker Multi-Stage Image**: Builds the frontend in Node and ships FastAPI + FFmpeg in a slim non-root runtime image.

## Screenshots

> Add screenshots to `docs/` and reference them here. Example:
>
> ```md
> ![Dashboard](docs/screenshots/dashboard.png)
> ![Convert](docs/screenshots/convert.png)
> ```
>
> Until images are added, see [Frontend Usage](#frontend-usage) for the UI flow.

## Architecture

```text
Browser UI
  -> FastAPI API (src/video_converter/api/main.py)
  -> JobRepository (src/video_converter/core/job_repository.py)
  -> Redis or local SQLite-like store (src/video_converter/core/storage.py)
  -> Python worker (src/video_converter/worker/main.py)
  -> FFmpeg / ffprobe
  -> DATA_ROOT/outputs
```

Key parts:

- `src/video_converter/api/main.py`: FastAPI app factory, lifespan, static frontend serving.
- `src/video_converter/api/routers/*`: Modular routers (`jobs`, `batches`, `media`, `outputs`, `settings`, `health`, `tools`, `ui`).
- `src/video_converter/api/auth.py`: JWT issue/verify, password hashing, auth dependencies.
- `src/video_converter/worker/main.py`: Worker loop, queue consumption via `BLMOVE` reliable queue, input/output resolution, export normalization, FFmpeg command building, progress parsing, heartbeat, and shutdown handling.
- `src/video_converter/core/config.py`: Env parsing, `Settings`, `MEDIA_MOUNTS` parsing, `DATA_ROOT` subdirs, queue constants.
- `src/video_converter/core/models.py`: Pydantic models — backend contract source of truth.
- `src/video_converter/core/path_validation.py`: Root-relative validation and traversal protection.
- `src/video_converter/core/storage.py`: Redis or SQLite-backed `LocalFileStore` (WAL, `busy_timeout`, `BEGIN IMMEDIATE`).
- `frontend/src/`: React/Vite app, typed API client, models, pages, components, hooks.
- `tests/`: pytest suites for API, core/storage/path, and worker/FFmpeg logic.

## Technology Stack

- Backend: Python 3.11+, FastAPI, Uvicorn, Pydantic v2, redis-py, pydantic-settings.
- Worker: Python, FFmpeg, ffprobe, `WORKER_CONCURRENCY` thread pool, hardware accel probe (`h264_v4l2m2m` on Pi 4).
- Storage/queue: Redis for Docker/production; SQLite file for dev (`VIDEO_CONVERTER_STORAGE=local`).
- Frontend: React 19, TypeScript 6, Vite 8, TanStack Query, wouter, sonner, lucide-react.
- Testing: pytest, httpx/TestClient, fake/local storage helpers.
- Container: multi-stage `node:22-slim` (build) + `python:3.11-slim` (runtime) with FFmpeg, `tini`, non-root `app` user.

## Supported Formats

**Input** (probed via ffprobe, extensions checked in `path_validation.py`):

| Container | Extensions |
| --- | --- |
| MP4 / MOV / M4V | `.mp4`, `.mov`, `.m4v` |
| Matroska | `.mkv` |
| WebM | `.webm` |
| AVI / MPEG | `.avi`, `.mpg`, `.mpeg` |

**Output**:

| Video container (`video_export`) | Profile | Audio handling (`audio_export`) | Subtitle (`subtitle_export`) |
| --- | --- | --- | --- |
| `mp4` | `h264_mp4` | `copy` (fallback to `aac` if incompatible), `aac`, `mp3`, `opus` | `none`, `embedded` (`mov_text`), `separate_srt` |
| `mkv` | `h264_mkv` / `h265_mp4` | `copy`, `aac`, `mp3`, `opus` | `none`, `embedded` (copy), `separate_srt` |
| `webm` | `vp9_webm` | `copy` (fallback to `opus`), `opus` | `none`, `embedded` (`webvtt`), `separate_srt` |

Notes:

- WebM `audio_export=copy` falls back to `opus` for stability (see `worker/main.py:_resolve_export_options`).
- Explicit WebM audio accepts only `opus` or `copy`; AAC/MP3 are rejected before
  queueing, including batch and validation requests. MP4/MKV accept AAC/MP3/Opus
  and copy. Container changes preserve an incompatible audio preference until
  the user chooses a valid option; the UI explains the conflict instead of
  silently changing the codec. MP4/Opus muxing is allowed, not a guarantee of
  playback on every device.
- Audio `copy` is validated per container; incompatible source codecs are transcoded.
- Video copy (`copy_video=true`, UI: **Copy video**) remuxes the video stream without
  re-encoding for MP4/MKV. It is rejected for WebM and cannot be combined with a CRF,
  target video bitrate, or resized output. Incompatible audio still falls back to AAC,
  so use `audio_export=copy` to preserve compatible audio too.
- Video `quality_crf` is optional/nullable: omitted quality, no target bitrate, and
  original resolution allow compatible H.264 stream copy. Any explicit CRF
  (including `0`), target video bitrate, or resized resolution forces encoding.
  The UI explicitly sends its quality setting, so normal UI conversions encode;
  this costs more CPU than the previous incorrect copy behavior. Software CRF=0
  retains x264's lossless behavior; target video bitrate takes precedence over CRF.
  V4L2 encoders support bitrate rather than CRF, so `auto` with explicit CRF and
  no target bitrate uses software. An explicit `v4l2m2m` request fails if hardware
  is unavailable or cannot honor the requested settings. Only a successful
  bounded startup encode probe advertises hardware; `auto` retries a failed
  hardware encode in software unless the job was cancelled or worker stopped.
- Explicit audio codec and bitrate apply to both automatic and selected audio
  streams. `audio_channel_mode=downmix2` produces stereo and requires encoding,
  including when audio copy was selected (AAC fallback, or Opus for WebM).
- Subtitle languages are probed with `ffprobe`; `und` (undefined) is selectable.
  Explicit subtitle indexes take precedence over language; duplicates are removed
  in selection order. A language selects all matching streams in source order;
  without either selection, the first subtitle is used. Mapping uses numeric
  ffprobe indexes. Separate files use language suffixes when multiple tracks
  match. Missing tracks, failed SRT extraction and unsupported bitmap subtitles
  are reported in `JobRecord.warnings`, the dashboard and job details; successfully
  produced video remains completed with warnings. Bitmap subtitles can be copied
  into MKV but cannot be converted to text without OCR.

## Requirements

For local development without Docker:

- Python 3.11+
- Node.js / npm compatible with `frontend/package-lock.json`
- `ffmpeg` and `ffprobe` on `PATH`
- Python deps from `requirements.txt` or `requirements-dev.txt`
- Redis only if `VIDEO_CONVERTER_STORAGE=redis`

For Docker / Coolify:

- Docker and Docker Compose (BuildKit recommended)
- Host media directories mounted read-only into the `app` container
- Redis via the Compose service (or external `REDIS_URL`)
- Enough CPU/RAM for FFmpeg; keep `WORKER_CONCURRENCY=1` on Pi / small VPS

## Quick Start With Docker Compose

1. Copy the environment template:

```bat
copy .env.example .env
```

On Linux/macOS:

```sh
cp .env.example .env
```

2. Edit `.env` — set your **host** media paths (examples are generic; use your server/NAS paths):

```env
MEDIA_MOUNTS=Movies=/media/movies;Series=/media/series;Downloads=/media/downloads
MEDIA_MOVIES_SOURCE=/srv/media/movies
MEDIA_SERIES_SOURCE=/srv/media/series
MEDIA_DOWNLOADS_SOURCE=/srv/media/downloads
APP_DATA_SOURCE=app-data   # local: ./data  ·  Coolify: app-data (named volume)
```

> If a host folder contains spaces, keep the quotes: `MEDIA_SERIES_SOURCE="/srv/media/TV Series"`. The compose file quotes the bind source so spaces are safe.

Compose forwards `APP_USERNAME`, `APP_PASSWORD`, and `JWT_SECRET` from `.env` or
the deployment environment to the app container. Stored UI credentials take
precedence over environment credentials. If `APP_PASSWORD` is empty, complete
first-run setup on a private network before exposing the service publicly.
An empty `JWT_SECRET` keeps automatic secret generation/persistence enabled;
preserve the app data volume across restarts.

3. Create runtime folders for local dev (skip on Coolify where `app-data` volume is used):

```bat
mkdir data
mkdir media\movies
mkdir media\series
mkdir media\downloads
```

On Linux/macOS:

```sh
mkdir -p data media/movies media/series media/downloads
```

4. Start the stack:

```sh
docker compose up --build -d
```

5. Open the UI:

```text
http://localhost:8765/
```

Local `docker-compose.yml` exposes:

- API/UI: `8765:8765`
- Redis: `127.0.0.1:6380:6379` (loopback only)

Do not expose Redis publicly in production. Keep it inside the Docker network or a private network.

## Local Development Without Docker

The Python package uses a `src/` layout. Tests get `pythonpath = src` from `pytest.ini`; manual commands should use `PYTHONPATH=src` or the `run_local.py` launcher.

### Windows: automatic setup and startup

Double-click `run_local.bat` or run it from a terminal:

```bat
run_local.bat
run_local.bat --no-browser --port 8766
run_local.bat --api-only
```

The batch launcher works from any working directory. It creates `venv` if missing,
installs runtime packages from `requirements.txt`, and passes all arguments to
`run_local.py`, which builds the frontend and starts the API and worker. Existing
`.env` settings and application data are preserved; the default storage is local
SQLite, so Redis is not required unless configured explicitly.

Missing Python 3.11+, compatible Node.js/npm, or FFmpeg tools are installed through
`winget` (Microsoft App Installer). First setup requires internet access; Windows
may request administrator permission for tool installation. If `winget` is absent,
the launcher reports the missing tool and stops. An existing broken or outdated
`venv` is not deleted automatically: rename it and rerun the launcher.

The default URL is `http://localhost:8765/`. Stop services with `Ctrl+C`. Startup
failures keep the window open; set `CI=1` to disable that prompt in automation.
To check the bootstrap and argument forwarding without starting services, run
`run_local.bat --help`.

### Manual setup (Windows, Linux, macOS)

Create a Python environment:

```bat
python -m venv venv
venv\Scripts\activate
pip install -r requirements-dev.txt
```

Linux/macOS:

```sh
python -m venv venv
. venv/bin/activate
pip install -r requirements-dev.txt
```

Install and build the frontend if you want FastAPI to serve the production UI locally:

```sh
cd frontend
npm install
npm run build
cd ..
```

Run API and worker from one terminal:

```sh
python run_local.py
```

Useful launcher options:

```sh
python run_local.py --api-only
python run_local.py --worker-only
python run_local.py --host 127.0.0.1 --port 8765
python run_local.py --no-browser
python run_local.py --storage redis
python run_local.py --skip-redis-check
python run_local.py --rebuild-frontend
```

The launcher binds to `127.0.0.1` by default. It skips `npm ci` when installed dependencies match the lockfile and skips the frontend build when `dist/` is newer than sources. `--worker-only` never runs npm; use `--rebuild-frontend` to force a clean install and build.

Default local settings used by `run_local.py` when env vars are not set:

```env
VIDEO_CONVERTER_STORAGE=local
REDIS_URL=redis://localhost:6380/0
DATA_ROOT=./data
MEDIA_MOUNTS=Movies=./media/movies;Series=./media/series
```

In `local` mode, Redis is not required. State is stored in `DATA_ROOT/data/local_queue.sqlite3`. FFmpeg/ffprobe are still required for real conversions.

## Frontend Development

The frontend lives in `frontend/` (Vite + TypeScript + React).

```sh
cd frontend
npm install
npm run dev
```

- Vite dev server: `http://localhost:5173` (proxies `/api` and `/health` to `http://localhost:8765`).
- Run the FastAPI API separately when using the Vite dev server.
- Vite `base` is `/ui/`; FastAPI serves the built SPA under `/ui` and at `/`.

Production build:

```sh
cd frontend
npm run build   # runs tsc -b && vite build
```

Checks (must pass in CI):

```sh
cd frontend
npm run lint          # eslint
npm run format:check  # prettier --check .
npm run build
```

Auto-fix formatting:

```sh
cd frontend
npm run format        # prettier --write .
```

`frontend/dist/` is generated and must not be committed. Docker builds it in the Node stage.

## Docker and Coolify

### Docker Image

`Dockerfile` has two stages:

- `frontend-builder`: installs frontend deps and runs `npm run build`.
- `backend-final`: installs FFmpeg, Python deps, copies `src/`, and copies only `frontend/dist/` into the final image.

The final image runs as unprivileged `app` (uid 1000) under `tini`, includes an OCI healthcheck, and defaults to:

```env
PYTHONPATH=/app/src
VIDEO_CONVERTER_STORAGE=redis
DATA_ROOT=/app-data
MEDIA_MOUNTS=Movies=/media/movies;Series=/media/series;Downloads=/media/downloads
```

### Unified Compose

Single `docker-compose.yml` for local, Coolify/Portainer, VPS, and Raspberry Pi:

- `app` supervises Uvicorn and the worker via `entrypoint.sh`.
- `redis` is `redis:7.2-alpine` with AOF persistence.
- `APP_DATA_SOURCE` is a bind path (`./data` locally) or named volume (`app-data` on Coolify), mounted at `/app-data:rw,z` to avoid conflicts with platform-managed `/data`. `entrypoint.sh` prepares `input/outputs/temp/logs/data` and drops to `app`.
- Redis persistence uses the separate `redis-data` named volume (`redis-data:/data`) — **required**, do not remove.
- Media mounts are read-only by default (`read_only` defaults to true through `MEDIA_<ROOT>_READ_ONLY`; long syntax keeps paths with spaces intact). Host paths come from `MEDIA_*_SOURCE`; container paths must match `MEDIA_MOUNTS`. The opt-in **Next to the original file** output setting needs a writable mount: set the matching `MEDIA_*_READ_ONLY=false` in `.env` (for example `MEDIA_DOWNLOADS_READ_ONLY=false`) and recreate the container. Keep the default read-only mounts unless you deliberately use that mode; the container runs as uid 1000 and must be able to write to the host folder.
- Healthcheck: `/health/ready`. `stop_grace_period: 10m` lets FFmpeg drain.
- BuildKit caches for npm and pip are used; Coolify uses BuildKit. On old Docker without BuildKit, build with `DOCKER_BUILDKIT=1`.

Always start the same file:

```sh
docker compose up --build -d
```

Default deployment maps no video devices. Raspberry Pi 5 has no hardware H.264
encoder; use software encoding. Keep `WORKER_CONCURRENCY=1` on constrained devices.
For MKV → MP4 without re-encoding, enable **Copy video** in the export options:
the video stream is remuxed, so even HEVC sources finish in seconds.

When adding media roots, update both places:

1. `Label=/container/path` in `MEDIA_MOUNTS` (`.env`).
2. Host path variable (`MEDIA_*_SOURCE`) in `.env` / `docker-compose.yml` volume.

### Optional Raspberry Pi 4 Hardware Device

Only opt in on Pi 4 with a **real, working H.264 encoder device**, normally
`/dev/video11`. Device existence alone does not prove encoding support; the worker
probes an actual encode before advertising hardware support. Do not map `/dev/null`
or add a fake video node. The old device environment override is no longer used.

On the Linux Docker host, initialize writable app data with the standard
`docker compose up --build -d` command above first. Then apply an inline override
(no second permanent Compose file):

```sh
test -c /dev/video11 || { echo 'Missing real Pi 4 encoder device'; exit 1; }
VIDEO_GID="$(stat -c '%g' /dev/video11)"
docker compose -f docker-compose.yml -f - up -d <<YAML
services:
  app:
    user: "1000:1000"
    group_add:
      - "$VIDEO_GID"
    devices:
      - /dev/video11:/dev/video11
YAML
```

Explicit uid/gid retains the device's supplemental group instead of losing it
when the root entrypoint drops privileges. Initial standard startup prepares
app-data ownership for uid 1000. Substitute the verified encoder node if different;
never apply this override on Pi 5. Repeat the inline override for later Pi 4
deployments; plain `docker compose up -d` restores device-free defaults.

### Raspberry Pi 5 CPU and Memory Limits

Compose already enforces native Docker resource limits; no Python CPU limiter is
needed. Defaults remain `APP_CPU_LIMIT=2.0`, `REDIS_CPU_LIMIT=0.5`,
`APP_MEMORY_LIMIT=2g`, and `REDIS_MEMORY_LIMIT=256m`. Recommended Pi 5 starting
overrides in `.env` (or Coolify's environment):

```env
APP_CPU_LIMIT=1.5
REDIS_CPU_LIMIT=0.25
APP_MEMORY_LIMIT=2g
REDIS_MEMORY_LIMIT=256m
WORKER_CONCURRENCY=1
FFMPEG_THREADS=1
```

Apply changes with `docker compose up -d` (or redeploy in Coolify). CPU values are
logical-core equivalents: on a four-core Pi 5, app=1.5 is about 37.5% of total
CPU capacity. API, worker, FFmpeg and ffprobe children **share the app quota**.
Redis has its **own** 0.25-core quota; their combined CPU-time ceiling is 1.75
cores, about 43.75% of four cores. Host processes, Coolify and other containers
remain outside these limits: this is **not a whole-machine CPU cap**. Use app=1.0
if other heavy services need more headroom. Quotas limit CPU time per scheduling
period, not core affinity; short bursts are possible.

`WORKER_CONCURRENCY` (1–8) is the hard ceiling for simultaneous jobs; the UI can
reduce it, never exceed it. `FFMPEG_THREADS` (1–32) bounds codec/filter thread
pools; threads and job count affect pressure, but neither enforces a CPU-time
quota. Compose CPU/memory variables have **no effect when running Python outside
Docker**. Memory limits apply per container; exceeding them can trigger an OOM
kill. Keep defaults initially and monitor peak RAM, especially for high-resolution
encodes and Redis AOF persistence.

On the target Linux Docker host, verify the effective configuration, not just
`.env`. First inspect both containers:

```sh
docker inspect "$(docker compose ps -q app)" "$(docker compose ps -q redis)" \
  --format '{{.Name}} NanoCpus={{.HostConfig.NanoCpus}} Memory={{.HostConfig.Memory}} CpuQuota={{.HostConfig.CpuQuota}} CpuPeriod={{.HostConfig.CpuPeriod}}'
```

With the recommended overrides, expect `NanoCpus=1500000000` for app and
`250000000` for Redis; memory bytes should be `2147483648` and `268435456`.
If the engine uses `CpuQuota`/`CpuPeriod` instead, their ratio must be 1.5/0.25
respectively. Check the kernel's actual cgroup limits and throttling counters:

```sh
for service in app redis; do
  echo "=== $service ==="
  docker compose exec -T "$service" sh -c '
    if [ -f /sys/fs/cgroup/cpu.max ]; then
      cat /sys/fs/cgroup/cpu.max /sys/fs/cgroup/memory.max /sys/fs/cgroup/cpu.stat
    else
      for cpu in /sys/fs/cgroup/cpu /sys/fs/cgroup/cpu,cpuacct; do
        if [ -f "$cpu/cpu.cfs_quota_us" ]; then
          cat "$cpu/cpu.cfs_quota_us" "$cpu/cpu.cfs_period_us" "$cpu/cpu.stat"
          break
        fi
      done
      cat /sys/fs/cgroup/memory/memory.limit_in_bytes
    fi'
done
docker stats "$(docker compose ps -q app)" "$(docker compose ps -q redis)"
```

Cgroup v2 `cpu.max` is `quota period` (often `150000 100000` for app and
`25000 100000` for Redis); v1 prints quota and period separately. Ratios must
match the intended CPU limits. `max` on v2 or `-1` quota on v1 means unlimited;
do not assume protection if inspect/cgroup values disagree. During a long real
conversion, watch `docker stats` and compare `cpu.stat` before/after for
throttling under contention. Stats uses a one-core scale: app may approach 150%
and Redis 25%, not 37.5%/6.25%. These are ceilings, not required usage; a
single-thread encode or mostly idle Redis may stay below them. Press Ctrl+C to
stop stats. If limits are missing, update Docker Compose or deployment settings
and repeat these checks before relying on the quota.

Physical Pi and Docker daemon were unavailable for this change; these target
runtime checks and real Pi 4 hardware encoding remain **unverified**, not claimed
as measured results.

### Coolify

Coolify uses the same `docker-compose.yml`. Configure env vars in the Coolify UI; no second compose file needed.

Recommended Coolify settings:

- Source: Git repository.
- Build/deploy type: **Docker Compose** (not `Dockerfile`).
- Compose file: `docker-compose.yml`.
- Public service: `app`.
- Container port: `8765`.
- Healthcheck path: `/health/ready`.

> When `Docker Compose` is selected, Coolify shows `Docker Compose volume mounts are read-only here` in Persistent Storage. **Do not add manual bind mounts** — media mounts come from `docker-compose.yml` long-syntax volumes (`MEDIA_*_SOURCE -> /media/*`, read-only unless `MEDIA_<ROOT>_READ_ONLY=false`). The only volume you need is `redis-data -> /data`, created automatically.

Common pitfall: if media appears empty (`docker exec <app> ls -l /media/movies` is empty while host has files), the stack was deployed as **Application** instead of **Docker Compose**. Switch the deploy type, remove stale Persistent Storage entries, and redeploy.

In advanced build settings, leave `Include Source Commit in Build` disabled unless troubleshooting — it invalidates Docker layer cache.

Minimal Coolify env (paste into UI and adjust host paths):

```env
MEDIA_MOUNTS=Movies=/media/movies;Series=/media/series;Downloads=/media/downloads
MEDIA_MOVIES_SOURCE=/srv/media/movies
MEDIA_SERIES_SOURCE=/srv/media/series
MEDIA_DOWNLOADS_SOURCE=/srv/media/downloads
APP_DATA_SOURCE=app-data
```

All other `APP_*` / `JWT_*` / `REDIS_*` values have safe defaults (`config.py:46-57`, `auth.py:121`, `config.py:163`). Set them only to pre-provision credentials — otherwise use the first-run setup screen.

## Environment Variables

### Minimal required (Coolify / Docker Compose)

Copy `.env.example` — it already contains the only values you must set:

```env
MEDIA_MOUNTS=Movies=/media/movies;Series=/media/series;Downloads=/media/downloads
MEDIA_MOVIES_SOURCE=/srv/media/movies
MEDIA_SERIES_SOURCE=/srv/media/series
MEDIA_DOWNLOADS_SOURCE=/srv/media/downloads
APP_DATA_SOURCE=app-data   # local dev: ./data  ·  Coolify: app-data (named volume)
```

- `MEDIA_MOUNTS` — container paths shown in the UI (`config.py:107`). Must match the `/media/...` targets in `docker-compose.yml`.
- `MEDIA_*_SOURCE` — **host** paths (server/NAS). Used only by compose volume interpolation; the app never reads them (`extra="ignore"` in `config.py:43`).
- `MEDIA_*_READ_ONLY` — per-root bind flag, default `true`. Set the matching root to `false` only when using **Next to the original file** output and the container user (uid 1000) can write to the host folder.
- `APP_DATA_SOURCE` — writable `DATA_ROOT=/app-data` mount. Use named volume on Coolify, bind path locally.

> **Spaces:** host folders with spaces break YAML if unquoted. Either rename (`TV Series` → `TV_Series`) or keep the env quoted: `MEDIA_SERIES_SOURCE="/srv/media/TV Series"` (compose long syntax is already quoted).

All other variables have safe defaults and can be omitted:

| Variable | Default (code) | When to set |
| --- | --- | --- |
| `VIDEO_CONVERTER_STORAGE` | `redis` (`config.py:47`) | Only for local dev without Redis: `local` |
| `REDIS_URL` | `redis://redis:6379/0` (`config.py:46`, `compose:9`) | Only if Redis is not on the compose network |
| `DATA_ROOT` | `/app-data` (`config.py:48`, `Dockerfile:18`) | Never — fixed to avoid Coolify's reserved `/data` |
| `WORKER_CONCURRENCY` | `1` | Hard ceiling (1–8); UI may only reduce simultaneous jobs |
| `FFMPEG_THREADS` | `1` | 1–32; bounds codec/filter pools, not CPU-time quota |
| `FFMPEG_STALL_TIMEOUT_SECONDS` | `300` | Only for very long encodes |
| `MIN_FREE_DISK_BYTES` / `MAX_UPLOAD_BYTES` | `512 MB` / `10 GB` | Rarely |
| `APP_USERNAME` / `APP_PASSWORD` | `admin` / *(none)* (`config.py:55`, `auth.py:121`) | **Optional.** If `APP_PASSWORD` is empty (default), the UI shows a first-run setup screen. `APP_USERNAME` is ignored unless `APP_PASSWORD` is set. |
| `JWT_SECRET` | *(auto-generated at `DATA_ROOT/data/jwt_secret` — `config.py:163`)* | Only to pin a secret across rebuilds |
| `APP_CPU_LIMIT` / `REDIS_CPU_LIMIT` | `2.0` / `0.5` (Compose) | Docker quotas; recommended Pi 5: `1.5` / `0.25` |
| `APP_MEMORY_LIMIT` / `REDIS_MEMORY_LIMIT` | `2g` / `256m` (Compose) | Container RAM caps; monitor peak memory before changing |
| `APP_IMAGE` / `APP_PORT` / `REDIS_HOST_PORT` | See compose | Only for custom image or ports |
| `MEDIA_*_READ_ONLY` | `true` (Compose) | Set `false` for a root only when writing converted files beside the originals |

Rules:

- `MEDIA_MOUNTS` are **container** paths; `MEDIA_*_SOURCE` are **host** paths — they must pair in `docker-compose.yml`.
- Do **not** add manual `Persistent Storage` directories in Coolify when using **Docker Compose** deploy type. Volumes come from the compose file; only `redis-data` is needed.
- Media mounts should stay `:ro` unless you enable the opt-in source-folder output setting. The default app-outputs mode never writes there.
- Everything writable lives under `DATA_ROOT=/app-data` (`input`, `outputs`, `temp`, `logs`, `data`); the source-folder output mode is the explicit exception.

## API Summary

Health and readiness (unauthenticated):

- `GET /health/live`
- `GET /health/ready`

Authentication:

- `POST /api/v1/auth/login` — canonical login, OAuth2 form (`username`, `password`) → `{ access_token, token_type: "bearer" }`. 401 on invalid credentials.
- `POST /api/v1/auth/token` — backward-compatible alias for `/login`.

Jobs and batches (Bearer token required):

- `POST /api/v1/jobs` — create one job.
- `POST /api/v1/jobs/validate` — validate a batch without enqueueing.
- `POST /api/v1/jobs/batch` — create many jobs; supports `Idempotency-Key`.
- `GET /api/v1/jobs` — list jobs with filters and cursor pagination.
- `GET /api/v1/jobs/{job_id}` — get one job.
- `GET /api/v1/jobs/{job_id}/log` — sanitized FFmpeg log tail/download.
- `GET /api/v1/batches` — batch summaries.
- `GET /api/v1/jobs/stream` — SSE job updates (ticket auth, `request:jobs:stream`).
- `POST /api/v1/jobs/{job_id}/cancel` — cancel one job.
- `POST /api/v1/jobs/bulk/cancel` — bulk cancel.
- `POST /api/v1/jobs/bulk/start` — requeue/start eligible jobs.
- `POST /api/v1/jobs/bulk/archive` — archive jobs.
- `POST /api/v1/jobs/bulk/delete` — delete jobs.

Media and outputs (Bearer token required):

- `GET /api/v1/media/roots` — configured roots.
- `GET /api/v1/media/browse?root_key=...&path=...&q=...` — browse root-relative path.
- `GET /api/v1/media/scan?root_key=...&path=...&recursive=true&max_files=500` — recursively scan a folder for supported video files (with symlink/traversal protection and per-file sizes) for folder batch conversion.
- `GET /api/v1/media/streams?root_key=...&path=...` — probe all streams (video/audio/subtitle) via ffprobe (concurrency-bounded).
- `GET /api/v1/media/subtitles?root_key=...&path=...` — legacy subtitle probe (kept for compatibility).
- `POST /api/v1/media/uploads` — multipart upload into `DATA_ROOT/input`.
- `GET /api/v1/outputs` — list generated outputs in `DATA_ROOT/outputs`; files written next to source files are not listed.
- `GET /api/v1/outputs/{filename}/download` — sanitized download.
- `GET /api/v1/outputs/{filename}/preview` — inline preview with range support.
- `GET /api/v1/outputs/{filename}/thumbnail` — generated thumbnail.
- `DELETE /api/v1/outputs/{filename}` — delete one output.
- `DELETE /api/v1/outputs` — clear all outputs.
- `GET /api/v1/worker/health` — queue depth, running count, storage health.
- `POST /api/v1/tools/mp4-fix` — remux a new MP4 copy (`+genpts` + `+faststart`)
  under `DATA_ROOT/outputs`; source remains unchanged. Response includes the new
  `filename` and authenticated `download_url`. Partial work stays in `DATA_ROOT/temp`;
  FFmpeg failure, cancellation, timeout, or insufficient disk space does not
  publish partial output. Cancel disconnects the request and stops the repair;
  cancellation cannot undo a copy already published. Timeout uses the configured
  `FFMPEG_STALL_TIMEOUT_SECONDS` as a total repair deadline. Remux cannot reconstruct
  missing `moov` metadata.

System settings (Bearer token required):

- `GET /api/v1/settings` — persisted settings with safe defaults.
- `POST /api/v1/settings` — persist `worker_concurrency`, `default_export`, `auto_cleanup`, `output`, `ui`. `output.location` is `outputs_dir` (default) or `source_dir`; `output.delete_source_after_success` is off by default. In `source_dir` mode the worker encodes into a hidden `.bvc-*.part.*` file in the destination folder and renames it on success, so the file is never copied across devices. Older clients may send only `worker_concurrency`.
- `GET /api/v1/audit` — recent audit events.

Typical settings payload:

```json
{
  "worker_concurrency": 1,
  "default_export": {
    "profile": "h264_mp4",
    "video_export": "mp4",
    "audio_export": "copy",
    "subtitle_export": "none",
    "subtitle_language": null
  },
  "auto_cleanup": {
    "enabled": false,
    "retention_days": 30,
    "keep_minimum_outputs": 10
  },
  "ui": {
    "theme": "dark",
    "density": "comfortable"
  }
}
```

Typical job payload:

```json
{
  "source_root_key": "movies",
  "source_path": "Example/Movie.mkv",
  "profile": "h264_mp4",
  "video_export": "mp4",
  "copy_video": false,
  "audio_export": "copy",
  "subtitle_export": "embedded",
  "subtitle_language": "eng"
}
```

Export values used by the UI:

- `video_export`: `mp4`, `mkv`, `webm`
- `copy_video`: `true` remuxes the video stream (MP4/MKV only; no re-encode)
- `audio_export`: `copy`, `aac`, `mp3`, `opus`
- `subtitle_export`: `none`, `embedded`, `separate_srt`

Supported source extensions: `mp4`, `mov`, `mkv`, `avi`, `webm`, `m4v`, `mpg`, `mpeg`.

OpenAPI schema is served at `/openapi.json`; frontend types are generated via `npm run generate:api` (`openapi-typescript`).

## Frontend Usage

1. Open `http://localhost:8765/` (or Vite dev URL `http://localhost:5173`).
2. On first run, create the admin account in the setup screen (or log in with pre-provisioned `APP_USERNAME`/`APP_PASSWORD`).
3. Browse server media roots and select individual files, **or click "Convert folder"** on the current folder or any subfolder to scan all video files and ignore/exclude specific items before staging or queuing.
4. Add selected files to the staging list (or queue directly from the folder converter).
5. Choose export settings:
   - Video format & codec: MP4 (`H.264` or `H.265/HEVC`), MKV (`H.264` or `H.265/HEVC`), or WebM (`VP9`), or enable **Copy video** to remux without re-encoding.
   - Audio: copy, AAC, MP3, or Opus.
   - Subtitle: none, embedded, or separate SRT, with auto-detected language options.
   - Resolution, encoder preset, CRF/bitrate, hardware acceleration, retry count, queue priority, and skip-existing-output.
6. Queue jobs and monitor live progress, speed/ETA, clickable metric filters, batch summaries, worker health, and recent outputs.
7. Switch themes anytime from the header palette menu, or open **Settings → Appearance** to browse all 7 built-in themes and create, clone, import, or export custom JSON themes in the Theme Studio.
8. Download or preview completed outputs, or repair fragmented MP4s via the collapsible MP4 Fix tool.

## Custom Themes

Themes use a versioned JSON schema (`schemaVersion: 1`) with 16 semantic color tokens, dark/light color scheme mode, and corner radius style (`sharp`, `balanced`, `rounded`).

- Switch themes instantaneously via the palette menu in the top bar or **Settings → Appearance**.
- Click **Create custom theme** (or clone any built-in theme) to edit tokens with live UI preview and WCAG contrast ratio readouts.
- Use **Export JSON** / **Download `.json`** to share themes, and **Import JSON** to load community or custom themes.
- Active theme IDs (including custom theme slugs) persist in `localStorage` and sync to `SystemSettings.ui.theme`.

## Test Commands

Install dev deps first:

```sh
pip install -r requirements-dev.txt
```

Python lint and format:

```sh
ruff check .
black --check .
```

Auto-fix Python formatting:

```sh
ruff check . --fix
black .
```

Run all backend tests:

```sh
pytest
```

Targeted:

```sh
pytest tests/api
pytest tests/core
pytest tests/worker
pytest tests/worker/test_ffmpeg_command.py
pytest tests/core/test_job_repository.py tests/core/test_local_storage.py
```

Frontend quality gate (must pass in CI):

```sh
cd frontend
npm run lint
npm run format:check
npm run build
```

Docker compose config check:

```sh
docker compose config
```

Smoke test (if Docker available):

```sh
docker compose up --build
```

## Directory Structure

```text
.
|-- Dockerfile                        # Multi-stage frontend + backend image
|-- docker-compose.yml                # Unified local/Coolify/Pi stack
|-- .env.example                      # Deployment env template (generic paths)
|-- entrypoint.sh                     # Supervises Uvicorn + worker
|-- pyproject.toml                    # Black and Ruff config
|-- pytest.ini                        # pytest config (pythonpath=src)
|-- requirements.txt                  # Runtime Python deps
|-- requirements-dev.txt              # Runtime + test deps
|-- run_local.py                      # Local API/worker launcher
|-- frontend/                         # Vite + React + TypeScript app
|   |-- package.json
|   |-- vite.config.ts
|   `-- src/
|       |-- api.ts                    # Typed API client
|       |-- models.ts                 # Frontend types (mirrors Pydantic)
|       |-- themes/                   # Built-in themes, registry, JSON import/export, ThemeContext
|       |-- pages/                    # Dashboard, Convert, Presets, Settings
|       |-- components/               # ui, ModalDialog, FolderConvertModal, ThemeEditorModal, ThemeSwitcher, LoginPage, SettingsPanel
|       |-- hooks/useServerState.ts   # React Query + SSE + polling
|       |-- context/AppContext.tsx
|       `-- utils/constants.ts, helpers.ts
|-- src/video_converter/
|   |-- api/main.py                   # FastAPI app factory
|   |-- api/routers/                  # jobs, batches, media, outputs, etc.
|   |-- api/auth.py                   # JWT + password handling
|   |-- core/config.py                # Settings + MEDIA_MOUNTS parsing
|   |-- core/job_repository.py        # Job persistence + queue ops
|   |-- core/models.py                # Pydantic API/job models
|   |-- core/path_validation.py       # Traversal protection
|   |-- core/storage.py               # Redis / LocalFileStore
|   `-- worker/main.py                # FFmpeg worker
`-- tests/
    |-- api/
    |-- core/
    |-- support.py                    # shared FakeRedis / in-memory repository
    `-- worker/
```

## Security and Path Notes

- The API never trusts `source_path` as a raw filesystem path. Inputs are resolved as `source_root_key + source_path` and must remain inside the configured root after `Path.resolve()` (symlinks resolved).
- Path traversal, absolute-path escapes, missing files, invalid roots, and unsupported extensions are rejected with structured errors (`StructuredErrorResponse`).
- Host paths never leak to API payloads or frontend state; the UI uses root keys + root-relative paths.
- Docker media mounts should be read-only by default (`MEDIA_*_READ_ONLY=true`). The app modifies source media only in the opt-in **Next to the original file** mode, and deletes the original only when **Delete the original after successful conversion** is enabled.
- The only writable area is `DATA_ROOT`: `input`, `outputs`, `temp`, `logs`, `data`; source folders are writable only in that opt-in mode.
- Output downloads are filename-sanitized and cannot escape `DATA_ROOT/outputs`. Range and preview endpoints also sanitize. Outputs written next to the source are not served by the Outputs API.
- Do not commit real `.env` files, media, outputs, SQLite/Redis dumps, logs, `frontend/node_modules/`, `frontend/dist/`, `.pytest_cache/`, `.coverage*`, `venv/`, etc. See `.gitignore`.
- Auth: bcrypt (with legacy SHA fallback for migration), rate limit on login, `JWT_SECRET` persisted at `DATA_ROOT/data/jwt_secret` with `0600`.

## Troubleshooting

- Media roots empty: verify `MEDIA_MOUNTS` and matching `MEDIA_*_SOURCE` host paths. Run `docker inspect <app_container> --format '{{ json .Mounts }}' | python3 -m json.tool` — `Source` must be your host path (e.g. `/srv/media/movies`), not `/data/coolify/...` (stale **Application** deploy). `docker exec <app> ls -l /media/movies` must list files; `total 0` means a wrong bind was created. In **Docker Compose** deploy mode, leave Coolify Persistent Storage empty — only `redis-data` volume is needed.
- Paths with spaces: quote the env value (`MEDIA_SERIES_SOURCE="/srv/media/TV Series"`) — compose long syntax is already quoted.
- `GET /health/ready` → 503: Redis unavailable or `REDIS_URL` wrong when `VIDEO_CONVERTER_STORAGE=redis`.
- `/health/ready` is 200 but every `/api/v1/*` call returns 503 while `APP_PASSWORD` is empty: authentication is not configured (for example after a fresh `redis-data` volume). Open `/ui` in a private window, or clear the site's local storage, and complete the first-run setup screen. Setting `APP_USERNAME`/`APP_PASSWORD` in `.env` and redeploying also works. A stale browser token no longer hides this screen.
- Local run complains about Redis: use default (`--storage local`) or run `python run_local.py --storage local`; only `--storage redis` needs a local Redis.
- Jobs stay queued: worker not running or cannot reach the same Redis/local store and media mounts as the API. Check `GET /api/v1/worker/health`.
- Job fails before FFmpeg: check validation (path, extension, file exists, root valid) and that the media is mounted at the expected container path.
- Job fails with `Read-only file system` or `Invalid cross-device link` while output location is **Next to the original file**: the media bind is still read-only. Set `MEDIA_<ROOT>_READ_ONLY=false` for the relevant root in `.env` (for example `MEDIA_DOWNLOADS_READ_ONLY=false`), make sure the host folder is writable by uid 1000, then recreate the app container (`docker compose up -d --force-recreate app`). In Coolify, add the same variable and redeploy. The worker now checks the destination before encoding, so this fails immediately instead of after the conversion.
- Job fails during conversion: ensure `ffmpeg`/`ffprobe` are installed, check `log_tail` and `timeline` in job detail drawer, verify container/codec compatibility.
- WebM with `audio_export=copy` fallback: worker normalizes to `opus` for container compatibility — set explicitly to `opus` to avoid surprise.
- Built UI missing locally: `cd frontend && npm run build` or use Vite dev server with API running.
- Docker build fails in frontend stage: run `cd frontend && npm install && npm run build` locally for TypeScript/Vite errors.
- Coolify cannot route the app: ensure public service is `app`, container port `8765`, compose file `docker-compose.yml`, healthcheck `/health/ready`.

## Contributing

Contributions are welcome! Please:

1. Fork the repository and create a feature branch (`git checkout -b feat/my-change`).
2. Install dev deps and ensure checks pass:
   ```sh
   pip install -r requirements-dev.txt
   cd frontend && npm install
   pytest
   cd frontend && npm run lint && npm run format:check && npm run build
   ```
3. Keep backend and frontend types in sync: edit `src/video_converter/core/models.py` and `frontend/src/models.ts` together; regenerate `frontend/src/generated/api-schema.ts` via `npm run generate:api` if you change the API.
4. Add or update tests for new behavior (see `tests/api`, `tests/core`, `tests/worker`).
5. Run `ruff check .` and `black .` for Python, `npm run format` for frontend.
6. Open a pull request with a clear description and screenshots for UI changes.

Please do not commit secrets, media files, `data/`, `frontend/dist/`, or `frontend/node_modules/`. See `AGENTS.md` for detailed project conventions.

### Reporting Issues

Open a GitHub issue with steps to reproduce, expected vs actual behavior, logs (`log_tail` or `DATA_ROOT/logs/`), and your environment (Docker vs local, Pi vs VPS).

### Security

For security vulnerabilities, please open a private security advisory or contact the maintainers directly instead of filing a public issue.

## License

This project is released under the [MIT License](LICENSE). See `LICENSE` for details.
