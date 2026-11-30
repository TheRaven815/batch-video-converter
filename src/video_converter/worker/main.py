from __future__ import annotations

import errno
import json
import logging
import os
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from collections import defaultdict, deque
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor
from concurrent.futures import wait as wait_futures
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import redis

from video_converter.core.config import WORKER_HEARTBEAT_KEY, ensure_runtime_dirs, get_settings
from video_converter.core.job_repository import DEFAULT_STALE_RUNNING_SECONDS, JobRepository
from video_converter.core.models import (
    JobStatus,
    OutputLocation,
    OutputSettings,
    RetrySettings,
    now_iso,
    validate_audio_container,
)
from video_converter.core.path_validation import validate_source_path
from video_converter.core.storage import create_storage_client, is_redis_storage
from video_converter.worker.mp4_fix import fix_mp4 as fix_mp4

settings = get_settings()
ensure_runtime_dirs(settings)

storage_client = create_storage_client(settings)
job_repository = JobRepository(storage_client)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s service=worker job_id=%(job_id)s message=%(message)s",
)
logger = logging.getLogger("worker")


class _JobIdFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if not hasattr(record, "job_id"):
            record.job_id = "-"
        return True


for _handler in logging.getLogger().handlers:
    _handler.addFilter(_JobIdFilter())


class JobAdapter(logging.LoggerAdapter):
    def process(self, msg: str, kwargs: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        kwargs.setdefault("extra", {})
        kwargs["extra"].setdefault("job_id", self.extra.get("job_id", "-"))
        return msg, kwargs


# ---------------------------------------------------------------------------
# Graceful shutdown manager
# ---------------------------------------------------------------------------


class _ShutdownManager:
    """Tracks active FFmpeg processes and in-progress job IDs for graceful shutdown.

    When a SIGTERM/SIGINT signal arrives the manager quickly terminates active
    FFmpeg subprocesses and requeues interrupted work for the next worker.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._active_procs: dict[str, subprocess.Popen[str]] = {}  # job_id → process
        self._active_job_ids: set[str] = set()
        self._shutdown_requested = threading.Event()

    # -- query ---------------------------------------------------------------

    @property
    def is_shutting_down(self) -> bool:
        return self._shutdown_requested.is_set()

    # -- registration --------------------------------------------------------

    def register_proc(self, job_id: str, proc: subprocess.Popen[str]) -> None:
        with self._lock:
            self._active_procs[job_id] = proc

    def unregister_proc(self, job_id: str) -> None:
        with self._lock:
            self._active_procs.pop(job_id, None)

    def register_job(self, job_id: str) -> None:
        with self._lock:
            self._active_job_ids.add(job_id)

    def unregister_job(self, job_id: str) -> None:
        with self._lock:
            self._active_job_ids.discard(job_id)
            self._active_procs.pop(job_id, None)

    # -- signal handling -----------------------------------------------------

    def request_shutdown(self) -> None:
        logger.info("graceful shutdown requested", extra={"job_id": "-"})
        self._shutdown_requested.set()

    def active_job_ids(self) -> set[str]:
        with self._lock:
            return set(self._active_job_ids)

    # -- cleanup actions -----------------------------------------------------

    def terminate_active_procs(self, timeout: float = 5.0) -> None:
        """SIGTERM all tracked FFmpeg processes, then SIGKILL stragglers."""
        with self._lock:
            procs = dict(self._active_procs)

        if not procs:
            return

        logger.info("terminating %d active FFmpeg process(es)", len(procs), extra={"job_id": "-"})
        for _job_id, proc in procs.items():
            try:
                proc.terminate()
            except OSError:
                pass

        deadline = time.monotonic() + timeout
        for _job_id, proc in procs.items():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                try:
                    proc.kill()
                except OSError:
                    pass
                continue
            try:
                proc.wait(timeout=remaining)
            except subprocess.TimeoutExpired:
                try:
                    proc.kill()
                except OSError:
                    pass

    def requeue_active_jobs(self, message: str = "Worker shutdown; job requeued") -> None:
        """Return interrupted work to the queue during a routine shutdown."""
        with self._lock:
            job_ids = list(self._active_job_ids)

        for job_id in job_ids:
            try:
                record = job_repository.get(job_id)
                if record is not None and record.status == JobStatus.running:
                    _requeue_after_shutdown(record, message)
                    logger.info("requeued running job during shutdown", extra={"job_id": job_id})
            except Exception:
                logger.exception("could not requeue job during shutdown", extra={"job_id": job_id})

    def graceful_shutdown(self, proc_timeout: float = 5.0) -> None:
        """Full graceful-shutdown sequence: terminate FFmpeg → requeue work."""
        self._shutdown_requested.set()
        self.terminate_active_procs(timeout=proc_timeout)
        self.requeue_active_jobs()


_shutdown = _ShutdownManager()


# ---------------------------------------------------------------------------
# Path & export helpers
# ---------------------------------------------------------------------------


def _resolve_input_path(data: dict[str, Any]) -> Path:
    source_root_key = data.get("source_root_key")
    source_path = data.get("source_path")

    if source_root_key and source_path:
        return validate_source_path(
            {root.key: root.path for root in settings.media_roots},
            str(source_root_key),
            str(source_path),
            file_not_found_message="Source file not found",
        )

    input_filename = data.get("input_filename")
    if not input_filename:
        raise ValueError("input_filename is empty")

    candidate = (settings.input_dir / str(input_filename)).resolve()
    try:
        candidate.relative_to(settings.input_dir.resolve())
    except ValueError as exc:
        raise ValueError("input_filename is invalid") from exc

    if not candidate.exists() or not candidate.is_file():
        raise ValueError("input file not found")

    return candidate


def _legacy_exports_from_profile(profile: str) -> tuple[str, str]:
    if profile == "vp9_webm":
        return "webm", "opus"
    if profile == "h264_mkv":
        return "mkv", "aac"
    return "mp4", "aac"


def _resolve_export_options(data: dict[str, Any]) -> tuple[str, str, str, str, str | None]:
    profile = str(data.get("profile") or "h264_mp4").strip()

    legacy_video, legacy_audio = _legacy_exports_from_profile(profile)

    raw_video = str(data.get("video_export") or "").lower().strip()
    raw_audio = str(data.get("audio_export") or "").lower().strip()
    raw_subtitle = str(data.get("subtitle_export") or "").lower().strip()
    raw_subtitle_language = str(data.get("subtitle_language") or "").lower().strip()

    video_export = raw_video if raw_video in {"mp4", "mkv", "webm"} else legacy_video
    audio_export = raw_audio if raw_audio in {"copy", "aac", "mp3", "opus"} else legacy_audio
    validate_audio_container(video_export, audio_export)
    subtitle_export = (
        raw_subtitle if raw_subtitle in {"none", "embedded", "separate_srt"} else "none"
    )
    subtitle_language = raw_subtitle_language if raw_subtitle_language else None

    # Profile normalization for container/codec compatibility:
    # - Force VP9 profile on WebM target (prevents libx264 + webm errors)
    # - Fallback to H.264 default on MP4/MKV target if invalid/empty profile received
    if video_export == "webm":
        profile = "vp9_webm"
        # Keep "copy" here: _audio_copy_fallback still copies compatible
        # Opus/Vorbis streams and only re-encodes incompatible codecs.
    elif profile not in {"h264_mp4", "h264_mkv", "h265_mp4", "vp9_webm"}:
        profile = "h264_mp4"

    return profile, video_export, audio_export, subtitle_export, subtitle_language


def _resolve_output_settings(raw_settings: dict[str, Any] | None = None) -> OutputSettings:
    """Read the global output destination, falling back to the safe default."""
    raw = raw_settings if raw_settings is not None else _runtime_settings()
    configured = raw.get("output")
    if not isinstance(configured, dict):
        return OutputSettings()
    try:
        return OutputSettings.model_validate(configured)
    except ValueError:
        return OutputSettings()


def _build_output_path(
    input_path: Path,
    video_export: str,
    job_id: str,
    output_location: OutputLocation | str = OutputLocation.outputs_dir,
) -> Path:
    ext = f".{video_export}" if video_export in {"mp4", "mkv", "webm"} else ".mp4"
    filename = f"{input_path.stem}.{job_id[:8]}{ext}"
    directory = (
        input_path.parent if output_location == OutputLocation.source_dir else settings.outputs_dir
    )
    return directory / filename


def _build_temp_output_path(
    output_path: Path,
    job_id: str,
    output_location: OutputLocation | str,
) -> Path:
    """Choose a temp path on the same filesystem as the final output.

    Source-folder mode encodes directly into a hidden file beside the
    destination, so publishing is a same-directory rename instead of a
    potentially slow cross-device copy.  App-output mode keeps the existing
    ``DATA_ROOT/temp`` staging area.
    """

    if output_location == OutputLocation.source_dir:
        return output_path.with_name(f".bvc-{job_id}.part{output_path.suffix}")
    return settings.temp_dir / output_path.name


def _delete_source_after_success(input_path: Path, output_path: Path) -> None:
    """Remove the source only when a distinct, non-empty output exists."""
    if not output_path.is_file():
        raise RuntimeError("Converted output is missing; source file was kept")
    if output_path.stat().st_size <= 0:
        raise RuntimeError("Converted output is empty; source file was kept")
    if output_path.resolve() == input_path.resolve():
        raise RuntimeError("Converted output matches the source path; source file was kept")
    input_path.unlink()


def _ensure_output_directory_writable(directory: Path, *, source_dir: bool = False) -> None:
    """Fail fast when the output directory cannot be written.

    Docker media binds are read-only by default, so source-folder output
    would otherwise encode the whole file before failing at publish time.
    """

    probe_path: Path | None = None
    try:
        fd, probe_name = tempfile.mkstemp(prefix=".bvc-write-probe-", dir=directory)
        probe_path = Path(probe_name)
        try:
            os.write(fd, b"ok")
        finally:
            os.close(fd)
    except OSError as exc:
        if exc.errno in {errno.EACCES, errno.EPERM, errno.EROFS, errno.ENOSPC}:
            hint = (
                " Make the source media mount writable "
                "(Docker: read_only: false or MEDIA_*_READ_ONLY=false), "
                "or choose the app outputs folder as the output location."
                if source_dir
                else " Check the output folder permissions and free space."
            )
            raise RuntimeError(f"Output folder is not writable: {directory}.{hint}") from exc
        raise
    finally:
        if probe_path is not None:
            try:
                probe_path.unlink(missing_ok=True)
            except OSError:
                pass


def _atomic_move(src: Path, dst: Path) -> None:
    """Move *src* to *dst*, publishing cross-device outputs atomically.

    ``os.replace`` is atomic when *src* and *dst* are on the same filesystem
    but raises ``EXDEV`` (cross-device link) when Docker bind mounts and named
    volumes live on different devices.  In that case copy into a hidden temp
    file beside *dst*, then rename it so the final name never exposes a
    partially copied video.  A read-only destination fails here with a clear
    OS error; the worker checks writability before encoding as well.
    """

    try:
        os.replace(src, dst)
        return
    except OSError as exc:
        if exc.errno != errno.EXDEV:
            raise

    temp_dst: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            "wb",
            dir=dst.parent,
            prefix=".bvc-publish-",
            suffix=".part",
            delete=False,
        ) as target_file:
            temp_dst = Path(target_file.name)
            with src.open("rb") as source_file:
                shutil.copyfileobj(source_file, target_file, length=1024 * 1024)
        os.replace(temp_dst, dst)
        temp_dst = None
    finally:
        if temp_dst is not None:
            try:
                temp_dst.unlink(missing_ok=True)
            except OSError:
                pass

    try:
        src.unlink()
    except OSError:
        # The destination is already published; temp cleanup in process_job
        # will retry removing the source copy.
        pass


# Subtitle codecs that can be transcoded to text-based formats (mov_text/webvtt).
# Everything else (PGS, VOBSUB, DVB, …) is bitmap-based and cannot be embedded
# into MP4/WebM containers.
_TEXT_SUBTITLE_CODECS = {"subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text"}

_PROBE_TIMEOUT_SECONDS = 30


def _run_ffprobe_json(
    probe_cmd: list[str], timeout: float = _PROBE_TIMEOUT_SECONDS
) -> dict[str, Any] | None:
    try:
        proc = subprocess.run(
            probe_cmd,
            capture_output=True,
            text=True,
            check=False,
            timeout=timeout,
        )
        if proc.returncode != 0:
            return None
    except (OSError, subprocess.TimeoutExpired):
        return None

    try:
        payload = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError:
        return None

    return payload if isinstance(payload, dict) else None


def _probe_subtitle_streams(input_path: Path) -> list[dict[str, Any]] | None:
    """Return global subtitle indexes, codecs and languages; None means probe failed."""
    payload = _run_ffprobe_json(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "s",
            "-show_entries",
            "stream=index,codec_name:stream_tags=language",
            "-of",
            "json",
            str(input_path),
        ]
    )
    if payload is None:
        return None

    streams = payload.get("streams", [])
    if not isinstance(streams, list):
        return None

    result: list[dict[str, Any]] = []
    for stream in streams:
        if not isinstance(stream, dict):
            continue
        try:
            index = int(stream["index"])
        except (KeyError, TypeError, ValueError):
            continue
        tags = stream.get("tags") if isinstance(stream.get("tags"), dict) else {}
        result.append(
            {
                "index": index,
                "codec": str(stream.get("codec_name") or "").strip().lower(),
                "language": str((tags or {}).get("language") or "").strip().lower(),
            }
        )
    return result


def _parse_probe_streams(payload: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    """Group stream entries from one ffprobe payload by media type."""
    streams = payload.get("streams", [])
    result: dict[str, list[dict[str, Any]]] = {"video": [], "audio": [], "subtitle": []}
    if not isinstance(streams, list):
        return result
    for stream in streams:
        if not isinstance(stream, dict):
            continue
        codec_type = str(stream.get("codec_type") or "").strip().lower()
        if codec_type not in result:
            continue
        raw_index = stream.get("index")
        try:
            index = int(raw_index)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        tags = stream.get("tags") if isinstance(stream.get("tags"), dict) else {}
        language = str((tags or {}).get("language") or "").strip().lower() or None
        title_raw = (tags or {}).get("title")
        title = str(title_raw).strip() if title_raw is not None and str(title_raw).strip() else None
        channels_raw = stream.get("channels")
        channels: int | None = None
        if isinstance(channels_raw, int):
            channels = channels_raw
        else:
            try:
                channels = int(str(channels_raw)) if channels_raw is not None else None
            except (TypeError, ValueError):
                channels = None
        result[codec_type].append(
            {
                "index": index,
                "codec": str(stream.get("codec_name") or "").strip().lower(),
                "language": language,
                "channels": channels,
                "title": title,
            }
        )
    return result


def _duration_from_payload(payload: dict[str, Any]) -> float | None:
    fmt = payload.get("format")
    if not isinstance(fmt, dict):
        return None
    try:
        duration = float(fmt.get("duration"))
    except (TypeError, ValueError):
        return None
    return duration if duration > 0 else None


def _probe_all_streams(input_path: Path) -> dict[str, list[dict[str, Any]]] | None:
    """Probe all streams at once (video/audio/subtitle) via a single ffprobe call.

    Returns a dict with ``video``/``audio``/``subtitle`` lists where each item
    is ``{index, codec, language, channels, title}``.  Returns ``None`` when
    probing fails, consistent with ``_probe_subtitle_streams``.
    """
    payload = _run_ffprobe_json(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=index,codec_type,codec_name,channels:stream_tags=language,title",
            "-of",
            "json",
            str(input_path),
        ]
    )
    if payload is None:
        return None
    return _parse_probe_streams(payload)


def _probe_media_info(input_path: Path) -> dict[str, Any] | None:
    """Single ffprobe pass yielding duration plus every stream type.

    ``process_job`` needs duration, video/audio codecs and subtitle streams; the
    old path launched 4-5 separate probes for the same file.
    """
    payload = _run_ffprobe_json(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration:stream=index,codec_type,codec_name,channels:"
            "stream_tags=language,title",
            "-of",
            "json",
            str(input_path),
        ]
    )
    if payload is None:
        return None
    streams = _parse_probe_streams(payload)
    return {"duration": _duration_from_payload(payload), **streams}


def _probe_video_codec(input_path: Path) -> str | None:
    payload = _run_ffprobe_json(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_name",
            "-of",
            "json",
            str(input_path),
        ]
    )
    if payload is None:
        return None

    streams = payload.get("streams")
    if not isinstance(streams, list) or not streams or not isinstance(streams[0], dict):
        return None

    codec = str(streams[0].get("codec_name") or "").strip().lower()
    return codec or None


def _probe_audio_codec(input_path: Path) -> str | None:
    payload = _run_ffprobe_json(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_name",
            "-of",
            "json",
            str(input_path),
        ]
    )
    if payload is None:
        return None
    streams = payload.get("streams")
    if not isinstance(streams, list) or not streams or not isinstance(streams[0], dict):
        return None
    codec = str(streams[0].get("codec_name") or "").strip().lower()
    return codec or None


def _calculate_bitrate(channels: int | None) -> str:
    """Legacy formula: 96k per channel (e.g. 2ch → 192k, 6ch → 576k)."""
    try:
        ch = int(channels) if channels is not None else 2
    except (TypeError, ValueError):
        ch = 2
    ch = max(1, min(8, ch))
    return f"{96 * ch}k"


def _audio_copy_fallback(
    audio_export: str,
    video_export: str,
    audio_codec: str | None,
) -> str:
    """Return a container-safe audio mode without changing explicit encodes.

    Matrix:
      mp4: {aac,ac3,mp3,eac3,alac} -> copy else aac
      mkv: all copy
      webm: {opus,vorbis} -> copy else opus
    """
    if audio_export != "copy":
        return audio_export
    if video_export == "mkv":
        return "copy"
    if video_export == "mp4":
        if audio_codec not in {"aac", "mp3", "ac3", "eac3", "alac"}:
            return "aac"
        return "copy"
    if video_export == "webm":
        if audio_codec not in {"opus", "vorbis"}:
            return "opus"
        return "copy"
    # Fallback for unknown containers: behave like mp4
    if audio_codec not in {"aac", "mp3", "ac3", "eac3", "alac"}:
        return "aac"
    return audio_export


def _audio_encoder_args(
    audio_export: str,
    bitrate: str | None,
    channels: int | None,
    stream_suffix: str = "",
) -> list[str]:
    if audio_export == "copy":
        return [f"-c:a{stream_suffix}", "copy"]
    codec, default_bitrate = {
        "aac": ("aac", "128k"),
        "mp3": ("libmp3lame", "192k"),
        "opus": ("libopus", "96k"),
    }.get(audio_export, ("aac", "128k"))
    args = [f"-c:a{stream_suffix}", codec, f"-b:a{stream_suffix}", bitrate or default_bitrate]
    if channels is not None:
        args.extend([f"-ac:a{stream_suffix}", str(channels)])
    return args


def _build_audio_ffmpeg_args(
    video_export: str,
    audio_stream_indexes: list[int] | None,
    audio_codec_map: dict[int, str | None] | None,
    audio_channels_map: dict[int, int | None] | None,
    audio_channel_mode: str | None,
    audio_export: str,
    audio_bitrate_kbps: int | None,
) -> tuple[list[str], list[str]]:
    """Build maps and per-stream codec args for multi-audio.

    Returns (maps, codec_args) where *maps* are ["-map", "0:<idx>", ...]
    and *codec_args* are per-stream ["-c:a:<n>", ..., "-b:a:<n>", ...].
    Empty lists mean fallback to single-audio logic.
    """
    if not audio_stream_indexes:
        return [], []
    # Deduplicate while preserving order and validate integer
    seen: set[int] = set()
    deduped: list[int] = []
    for raw in audio_stream_indexes:
        try:
            idx = int(raw)
        except (TypeError, ValueError):
            continue
        if idx not in seen:
            seen.add(idx)
            deduped.append(idx)
    if not deduped:
        return [], []

    maps: list[str] = []
    codec_args: list[str] = []
    for n, idx in enumerate(deduped):
        maps.extend(["-map", f"0:{idx}"])
        codec = (audio_codec_map or {}).get(idx) if audio_codec_map else None
        codec_norm = str(codec or "").strip().lower() or None
        channels_raw = (audio_channels_map or {}).get(idx) if audio_channels_map else None
        try:
            channels = int(channels_raw) if channels_raw is not None else 2
        except (TypeError, ValueError):
            channels = 2
        if audio_channel_mode == "downmix2":
            channels = 2
        # Clamp
        channels = max(1, min(8, channels))
        bitrate = (
            f"{audio_bitrate_kbps}k"
            if audio_bitrate_kbps is not None
            else _calculate_bitrate(channels)
        )
        mode = _audio_copy_fallback(audio_export, video_export, codec_norm)
        if mode == "copy" and audio_channel_mode == "downmix2":
            mode = "opus" if video_export == "webm" else "aac"
        codec_args.extend(_audio_encoder_args(mode, bitrate, channels, f":{n}"))
    return maps, codec_args


def _subtitle_codec_for_container(output_path: Path) -> str:
    suffix = output_path.suffix.lower()
    if suffix == ".mp4":
        return "mov_text"
    if suffix == ".webm":
        return "webvtt"
    return "copy"


def _srt_suffix_for_lang(lang: str, count: int) -> str:
    """Legacy suffix: first occurrence '.<lang>.srt', next '.<lang><count>.srt'."""
    normalized = str(lang or "und").strip().lower() or "und"
    normalized = (
        "".join(char for char in normalized if char.isascii() and (char.isalnum() or char in "_-"))
        or "und"
    )
    return f".{normalized}.srt" if count == 0 else f".{normalized}{count}.srt"


def _ffmpeg_command(
    input_path: Path,
    output_path: Path,
    profile: str,
    video_export: str,
    audio_export: str,
    subtitle_export: str,
    subtitle_language: str | None,
    *,
    prefer_stream_copy_video: bool = False,
    ffmpeg_threads: int = 1,
    quality_crf: int | None = None,
    target_video_bitrate: str | None = None,
    audio_bitrate_kbps: int | None = None,
    resolution: str = "original",
    encoder_preset: str | None = None,
    hardware_encoder: str | None = None,
    audio_stream_indexes: list[int] | None = None,
    audio_codec_map: dict[int, str | None] | None = None,
    audio_channels_map: dict[int, int | None] | None = None,
    audio_channel_mode: str | None = None,
    subtitle_stream_indexes: list[int] | None = None,
) -> list[str]:
    threads = str(max(1, min(32, ffmpeg_threads)))
    cmd = [
        "ffmpeg",
        "-y",
        "-nostdin",
        "-filter_threads",
        threads,
        "-filter_complex_threads",
        threads,
        "-threads",
        threads,
        "-i",
        str(input_path),
    ]
    prefer_stream_copy_video = (
        prefer_stream_copy_video
        and quality_crf is None
        and not target_video_bitrate
        and resolution == "original"
    )
    if quality_crf is not None and not target_video_bitrate:
        # V4L2 bitrate-only encoders cannot honor a CRF request.
        hardware_encoder = None

    effective_crf: int | None = None
    if not prefer_stream_copy_video and hardware_encoder is None and not target_video_bitrate:
        default_crf = 33 if profile == "vp9_webm" else 28 if profile == "h265_mp4" else 23
        effective_crf = max(0, min(51, default_crf if quality_crf is None else quality_crf))

    if prefer_stream_copy_video:
        cmd.extend(["-c:v", "copy"])
    elif hardware_encoder == "h264_v4l2m2m":
        cmd.extend(["-c:v", "h264_v4l2m2m", "-b:v", target_video_bitrate or "4M"])
    elif hardware_encoder == "hevc_v4l2m2m":
        cmd.extend(["-c:v", "hevc_v4l2m2m", "-b:v", target_video_bitrate or "4M"])
    elif profile == "h265_mp4":
        cmd.extend(["-c:v", "libx265", "-preset", encoder_preset or "medium"])
        cmd.extend(["-x265-params", f"pools={threads}:frame-threads={threads}"])
    elif profile == "vp9_webm":
        vp9_cpu_used = {
            "ultrafast": "5",
            "veryfast": "4",
            "fast": "3",
            "medium": "2",
            "slow": "1",
        }.get(encoder_preset or "veryfast", "4")
        cmd.extend(
            ["-c:v", "libvpx-vp9", "-deadline", "good", "-cpu-used", vp9_cpu_used, "-row-mt", "1"]
        )
    else:
        cmd.extend(["-c:v", "libx264", "-preset", encoder_preset or "veryfast"])
        if effective_crf != 0:
            # Ensure 10-bit / 4:4:4 sources produce universally playable 8-bit 4:2:0 H.264.
            cmd.extend(["-pix_fmt", "yuv420p"])

    if not prefer_stream_copy_video and hardware_encoder is None:
        if target_video_bitrate:
            cmd.extend(["-b:v", target_video_bitrate])
        else:
            assert effective_crf is not None
            cmd.extend(["-crf", str(effective_crf)])
            if profile == "vp9_webm":
                cmd.extend(["-b:v", "0"])

    resolution_heights = {"1080p": 1080, "720p": 720, "480p": 480}
    if resolution in resolution_heights and not prefer_stream_copy_video:
        height = resolution_heights[resolution]
        cmd.extend(["-vf", f"scale=-2:'min({height},ih)'"])

    # Bound each encoder independently so concurrent jobs cannot each consume
    # every CPU visible to the container.
    cmd.extend(["-threads", threads])

    # -- multi-audio handling (backward compatible) ---------------------------------
    audio_maps, audio_codec_args = _build_audio_ffmpeg_args(
        video_export,
        audio_stream_indexes,
        audio_codec_map,
        audio_channels_map,
        audio_channel_mode,
        audio_export,
        audio_bitrate_kbps,
    )
    has_multi_audio = bool(audio_maps)

    if has_multi_audio:
        # Explicit stream selection prevents ffmpeg from auto-mapping all audios/attachments.
        cmd.extend(["-map", "0:v:0"])
        cmd.extend(audio_maps)
        cmd.extend(audio_codec_args)
    else:
        mode = audio_export
        if mode == "copy" and audio_channel_mode == "downmix2":
            mode = "opus" if video_export == "webm" else "aac"
        bitrate = f"{audio_bitrate_kbps}k" if audio_bitrate_kbps is not None else None
        channels = 2 if audio_channel_mode == "downmix2" else None
        cmd.extend(_audio_encoder_args(mode, bitrate, channels))

    if subtitle_export == "embedded":
        if subtitle_stream_indexes is None:
            selected, _warnings = _select_subtitle_streams(
                _probe_subtitle_streams(input_path),
                None,
                subtitle_language,
                "embedded",
                video_export,
            )
            subtitle_stream_indexes = [stream["index"] for stream in selected]
        if not has_multi_audio:
            cmd.extend(["-map", "0:v:0", "-map", "0:a:0?"])
        for index in dict.fromkeys(subtitle_stream_indexes):
            cmd.extend(["-map", f"0:{index}"])
        cmd.extend(["-c:s", _subtitle_codec_for_container(output_path)])
    else:
        # "none" and "separate_srt" must not embed subtitles in the video output.
        cmd.append("-sn")

    if output_path.suffix.lower() == ".mp4":
        cmd.extend(["-movflags", "+faststart"])

    cmd.append(str(output_path))
    return cmd


def _probe_duration_seconds(
    input_path: Path, timeout: float = _PROBE_TIMEOUT_SECONDS
) -> float | None:
    probe_cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "json",
        str(input_path),
    ]
    try:
        proc = subprocess.run(
            probe_cmd, capture_output=True, text=True, check=False, timeout=timeout
        )
        if proc.returncode != 0:
            return None
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return None

    try:
        payload = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError:
        return None

    if not isinstance(payload, dict):
        return None

    fmt = payload.get("format")
    if not isinstance(fmt, dict):
        return None

    raw_duration = fmt.get("duration")
    try:
        duration = float(raw_duration)
    except (TypeError, ValueError):
        return None

    if duration <= 0:
        return None

    return duration


def _parse_ffmpeg_out_time_seconds(progress_snapshot: dict[str, str]) -> float | None:
    out_time_us = progress_snapshot.get("out_time_us")
    if out_time_us:
        try:
            return max(0.0, float(out_time_us) / 1_000_000.0)
        except ValueError:
            pass

    out_time_ms = progress_snapshot.get("out_time_ms")
    if out_time_ms:
        try:
            return max(0.0, float(out_time_ms) / 1_000_000.0)
        except ValueError:
            pass

    raw_out_time = progress_snapshot.get("out_time")
    if not raw_out_time:
        return None

    parts = raw_out_time.split(":")
    if len(parts) != 3:
        return None

    try:
        hours = float(parts[0])
        minutes = float(parts[1])
        seconds = float(parts[2])
    except ValueError:
        return None

    return max(0.0, hours * 3600.0 + minutes * 60.0 + seconds)


def _is_cancel_requested(job_id: str) -> bool:
    record = job_repository.get(job_id)
    return bool(record and record.cancel_requested)


class _SubtitleExtractionCancelled(RuntimeError):
    """Raised when SRT sidecar extraction is stopped by cancel or shutdown."""


def _extract_subtitle_sidecars(
    job_id: str,
    input_path: Path,
    indexes: list[int],
    targets: list[Path],
) -> None:
    """Extract every selected subtitle track in one cancellable FFmpeg pass.

    One invocation avoids re-demuxing the whole video per track, and polling
    ``cancel_requested``/shutdown keeps a 30-minute extraction from hanging
    the worker past a stop request.
    """
    if not indexes:
        return
    threads = str(max(1, min(32, settings.ffmpeg_threads)))
    cmd = [
        "ffmpeg",
        "-y",
        "-nostdin",
        "-loglevel",
        "error",
        "-filter_threads",
        threads,
        "-filter_complex_threads",
        threads,
        "-threads",
        threads,
        "-i",
        str(input_path),
    ]
    for index, target in zip(indexes, targets, strict=True):
        cmd.extend(["-map", f"0:{index}", "-c:s", "srt", "-threads", threads, str(target)])

    log_path = settings.temp_dir / f"{job_id}-srt.log"
    timeout = 1800.0
    deadline = time.monotonic() + timeout
    detail = ""
    with log_path.open("w+b") as error_log:
        if _is_cancel_requested(job_id) or _shutdown.is_shutting_down:
            raise _SubtitleExtractionCancelled("SRT export cancelled")
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=error_log, text=True)
        _shutdown.register_proc(job_id, proc)
        try:
            while True:
                if _is_cancel_requested(job_id) or _shutdown.is_shutting_down:
                    proc.terminate()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
                    raise _SubtitleExtractionCancelled("SRT export cancelled")
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    proc.kill()
                    proc.wait()
                    raise RuntimeError("SRT export timed out after 1800 seconds")
                try:
                    proc.wait(timeout=min(0.5, remaining))
                    break
                except subprocess.TimeoutExpired:
                    continue
        finally:
            _shutdown.unregister_proc(job_id)
            error_log.seek(max(0, error_log.seek(0, os.SEEK_END) - 400))
            detail = error_log.read().decode("utf-8", errors="replace").strip()
    try:
        log_path.unlink(missing_ok=True)
    except OSError:
        pass
    if proc.returncode != 0:
        raise RuntimeError(detail or "SRT export failed")


def _minimum_free_disk_bytes() -> int:
    configured = _runtime_settings().get("disk_safety", {})
    if isinstance(configured, dict):
        try:
            return max(0, int(configured.get("minimum_free_bytes", settings.min_free_disk_bytes)))
        except (TypeError, ValueError):
            pass
    return settings.min_free_disk_bytes


def _ensure_output_disk_space(
    output_path: Path,
    required_bytes: int,
    *,
    temp_directory: Path | None = None,
) -> None:
    """Check every filesystem involved in writing and publishing the output.

    The transcode is written to ``temp_directory`` (``DATA_ROOT/temp`` by
    default, or beside the destination in source-folder mode) and then moved.
    When those live on different devices the move is a copy, so both
    filesystems need room.
    """
    staging_directory = temp_directory if temp_directory is not None else settings.temp_dir
    minimum_free = max(_minimum_free_disk_bytes(), required_bytes)
    checked_devices: set[int] = set()
    for directory in (staging_directory, output_path.parent):
        try:
            device = directory.stat().st_dev
        except OSError:
            continue
        if device in checked_devices:
            continue
        checked_devices.add(device)
        disk = shutil.disk_usage(directory)
        if disk.free < minimum_free:
            raise RuntimeError(
                f"Insufficient free disk space on {directory}: {disk.free} bytes "
                f"available, {minimum_free} bytes required"
            )


_MAX_JOB_LOG_BYTES = 10 * 1024 * 1024
_DISK_CHECK_INTERVAL_SECONDS = 5.0


def _terminate_or_kill(proc: subprocess.Popen[str], timeout: float = 5.0) -> None:
    """Terminate a subprocess gracefully, escalating to SIGKILL if it hangs."""
    try:
        proc.terminate()
    except OSError:
        return
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
        except OSError:
            pass


def _run_ffmpeg_with_progress(
    job_id: str,
    cmd: list[str],
    *,
    duration_seconds: float | None,
    watch_dir: Path | None = None,
) -> tuple[int, str]:
    progress_cmd = [*cmd[:-1], "-progress", "pipe:1", "-nostats", cmd[-1]]
    try:
        proc = subprocess.Popen(
            progress_cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
    except FileNotFoundError:
        return (
            127,
            "ffmpeg executable not found. Please ensure FFmpeg is installed and in your PATH.",
        )

    stderr_lines: deque[str] = deque(maxlen=50)
    stderr_lock = threading.Lock()
    log_path = settings.logs_dir / f"{job_id}.ffmpeg.log"
    last_progress = {"at": time.monotonic()}
    disk_exhausted = {"value": False}
    stop_event = threading.Event()
    disk_watch_path = watch_dir if watch_dir is not None else settings.data_root

    def _append_stderr(line: str) -> None:
        with stderr_lock:
            stderr_lines.append(line)

    def _read_stderr() -> None:
        if not proc.stderr:
            return
        written_bytes = 0
        lines_since_flush = 0
        truncated_noted = False
        with log_path.open("a", encoding="utf-8", errors="replace") as log_file:
            for raw_line in proc.stderr:
                if written_bytes < _MAX_JOB_LOG_BYTES:
                    log_file.write(raw_line)
                    written_bytes += len(raw_line.encode("utf-8", errors="replace"))
                    lines_since_flush += 1
                    if lines_since_flush >= 32:
                        log_file.flush()
                        lines_since_flush = 0
                elif not truncated_noted:
                    log_file.write("\n[log truncated after 10 MiB limit]\n")
                    log_file.flush()
                    truncated_noted = True
                _append_stderr(raw_line)

    stderr_thread = threading.Thread(target=_read_stderr, daemon=True)
    stderr_thread.start()

    # Track the process so the shutdown manager can terminate it
    _shutdown.register_proc(job_id, proc)

    snapshot: dict[str, str] = {}
    cancelled_flag = {"value": False}
    last_progress_write = {"at": 0.0}

    def _cancel_watcher() -> None:
        last_disk_check = 0.0
        while not stop_event.is_set() and proc.poll() is None:
            # Check graceful shutdown first (local flag, no Redis round-trip)
            if _shutdown.is_shutting_down:
                cancelled_flag["value"] = True
                _terminate_or_kill(proc)
                return
            if _is_cancel_requested(job_id):
                cancelled_flag["value"] = True
                _terminate_or_kill(proc)
                return
            now_mono = time.monotonic()
            if now_mono - last_progress["at"] > settings.ffmpeg_stall_timeout_seconds:
                _append_stderr(
                    f"FFmpeg stalled for more than {settings.ffmpeg_stall_timeout_seconds}s\n"
                )
                _terminate_or_kill(proc)
                return
            if now_mono - last_disk_check >= _DISK_CHECK_INTERVAL_SECONDS:
                last_disk_check = now_mono
                try:
                    free_bytes = shutil.disk_usage(disk_watch_path).free
                except OSError:
                    free_bytes = shutil.disk_usage(settings.data_root).free
                if free_bytes < _minimum_free_disk_bytes():
                    disk_exhausted["value"] = True
                    _terminate_or_kill(proc)
                    return
            stop_event.wait(1.0)

    watcher = threading.Thread(target=_cancel_watcher, daemon=True)
    watcher.start()

    try:
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue

            if "=" in line:
                key, value = line.split("=", 1)
                snapshot[key.strip()] = value.strip()

            if snapshot.get("progress") == "continue":
                now = time.monotonic()
                last_progress["at"] = now
                if now - last_progress_write["at"] < 1.0:
                    snapshot.clear()
                    continue
                last_progress_write["at"] = now
                processed_seconds = _parse_ffmpeg_out_time_seconds(snapshot)
                telemetry: dict[str, Any] = {
                    "progress_fps": _safe_float(snapshot.get("fps")),
                    "progress_speed": snapshot.get("speed"),
                    "progress_bitrate": snapshot.get("bitrate"),
                    "progress_out_time_seconds": processed_seconds,
                }
                if duration_seconds and processed_seconds is not None:
                    percent = int(
                        max(0.0, min(99.0, (processed_seconds / duration_seconds) * 100.0))
                    )
                    speed_value = _parse_speed_multiplier(snapshot.get("speed"))
                    if speed_value and speed_value > 0:
                        telemetry["progress_eta_seconds"] = int(
                            max(0.0, (duration_seconds - processed_seconds) / speed_value)
                        )
                    job_repository.update_status(
                        job_id,
                        JobStatus.running,
                        progress_percent=percent,
                        progress_phase="transcoding",
                        progress_message=f"FFmpeg processing ({percent}%)",
                        telemetry=telemetry,
                        log_line=f"frame={snapshot.get('frame', '?')} fps={snapshot.get('fps', '?')} bitrate={snapshot.get('bitrate', '?')} speed={snapshot.get('speed', '?')}",
                    )
                else:
                    job_repository.update_status(
                        job_id,
                        JobStatus.running,
                        progress_percent=None,
                        progress_phase="transcoding",
                        progress_message="FFmpeg processing",
                        telemetry=telemetry,
                        log_line=f"frame={snapshot.get('frame', '?')} fps={snapshot.get('fps', '?')} bitrate={snapshot.get('bitrate', '?')} speed={snapshot.get('speed', '?')}",
                    )
                snapshot.clear()

        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()

        stop_event.set()
        stderr_thread.join(timeout=2)
        with stderr_lock:
            stderr_text = "".join(stderr_lines)

        # Once FFmpeg has successfully finalized the container, completion
        # wins over a cancellation request arriving in the tiny post-exit gap.
        if proc.returncode == 0:
            return 0, stderr_text
        if disk_exhausted["value"]:
            return 28, (stderr_text or "Insufficient free disk space")
        if cancelled_flag["value"]:
            return 130, (stderr_text or "cancelled")

        return proc.returncode or 0, (stderr_text or "")
    finally:
        stop_event.set()
        _shutdown.unregister_proc(job_id)
        watcher.join(timeout=2)


def _safe_float(value: str | None) -> float | None:
    try:
        return float(str(value)) if value not in {None, "N/A"} else None
    except ValueError:
        return None


def _parse_speed_multiplier(value: str | None) -> float | None:
    if not value:
        return None
    return _safe_float(value.rstrip("x"))


def _select_subtitle_streams(
    streams: list[dict[str, Any]] | None,
    indexes: list[int] | None,
    language: str | None,
    mode: str,
    container: str,
) -> tuple[list[dict[str, Any]], list[str]]:
    if streams is None:
        return [], ["Subtitle probe failed; requested subtitles were not exported"]
    streams = sorted(streams, key=lambda stream: stream["index"])
    warnings: list[str] = []
    if indexes:
        by_index = {stream["index"]: stream for stream in streams}
        selected = []
        for index in dict.fromkeys(indexes):
            if index in by_index:
                selected.append(by_index[index])
            else:
                warnings.append(f"Requested subtitle index {index} was not found")
    elif language:
        selected = [stream for stream in streams if stream.get("language") == language.lower()]
        if not selected:
            warnings.append(f"Requested subtitle language {language} was not found")
    else:
        selected = streams[:1]
        if not selected:
            warnings.append("No subtitle stream was found")
    compatible = []
    for stream in selected:
        if (mode == "separate_srt" or container in {"mp4", "webm"}) and (
            stream.get("codec") not in _TEXT_SUBTITLE_CODECS
        ):
            warnings.append(
                f"Subtitle index {stream['index']} ({stream.get('codec') or 'unknown codec'}) "
                f"cannot be exported as {'SRT' if mode == 'separate_srt' else container}; skipped"
            )
        else:
            compatible.append(stream)
    return compatible, warnings


def _add_job_warning(job_id: str, message: str, job_logger: logging.LoggerAdapter) -> None:
    job_logger.warning(message)
    current = job_repository.get(job_id)
    if current is not None and message not in current.warnings:
        current.warnings.append(message)
        job_repository.persist(current)


def process_job(job_id: str) -> None:
    job_logger = JobAdapter(logger, {"job_id": job_id})
    job_logger.info("picked from queue")

    # Track this job so routine shutdown can safely return it to the queue.
    _shutdown.register_job(job_id)

    try:
        record = job_repository.get(job_id)
        if not record:
            job_logger.error("job payload not found/invalid")
            return

        data = record.model_dump()

        if record.cancel_requested:
            job_repository.update_status(
                job_id,
                JobStatus.cancelled,
                progress_percent=0,
                progress_phase="cancelled",
                progress_message="Job cancelled before start",
            )
            job_logger.info("job cancelled before processing")
            return

        if record.warnings or record.hardware_acceleration_used is not None:
            record.warnings = []
            record.hardware_acceleration_used = None
            job_repository.persist(record)

        job_repository.update_status(
            job_id,
            JobStatus.running,
            progress_percent=0,
            progress_phase="preparing",
            progress_message="Preparing conversion",
            log_line="Worker picked up job and is preparing FFmpeg command",
        )

        try:
            input_path = _resolve_input_path(data)
            profile, video_export, audio_export, subtitle_export, subtitle_language = (
                _resolve_export_options(data)
            )
            output_settings = _resolve_output_settings()
            output_location = output_settings.location
            output_path = _build_output_path(input_path, video_export, job_id, output_location)
            if output_path.resolve() == input_path.resolve():
                raise RuntimeError("Output path must differ from the source file")
            # Skip existing output when requested
            skip_existing = bool(data.get("skip_existing_output"))
            if skip_existing and output_path.exists():
                job_logger.info("output already exists, skipping: %s", output_path.name)
                job_repository.update_status(
                    job_id,
                    JobStatus.completed,
                    progress_percent=100,
                    progress_phase="completed",
                    progress_message="Output already exists; skipped",
                    output_filename=output_path.name,
                    output_location=output_location,
                    log_line="Output already exists; skipped",
                )
                return
            if output_location == OutputLocation.source_dir:
                job_logger.info("output will be written to source folder: %s", output_path.parent)
            output_path.parent.mkdir(parents=True, exist_ok=True)
            _ensure_output_directory_writable(
                output_path.parent,
                source_dir=output_location == OutputLocation.source_dir,
            )
            # Source-folder mode encodes directly into the destination folder;
            # app-output mode stages under DATA_ROOT/temp. Either way the final
            # name only appears after a successful publish.
            temp_output_path = _build_temp_output_path(output_path, job_id, output_location)
            temp_output_path.parent.mkdir(parents=True, exist_ok=True)
            _ensure_output_disk_space(
                output_path,
                input_path.stat().st_size,
                temp_directory=temp_output_path.parent,
            )
            # One ffprobe covers duration, video/audio codecs and subtitles.
            media_info = _probe_media_info(input_path)
            if media_info is not None:
                subtitle_probe = media_info["subtitle"]
                duration_seconds = media_info["duration"]
                video_codec_probe = (
                    media_info["video"][0]["codec"] or None if media_info["video"] else None
                )
                audio_codec_probe = (
                    media_info["audio"][0]["codec"] or None if media_info["audio"] else None
                )
            else:
                subtitle_probe = (
                    _probe_subtitle_streams(input_path)
                    if subtitle_export in {"embedded", "separate_srt"}
                    else None
                )
                duration_seconds = _probe_duration_seconds(input_path)
                video_codec_probe = _probe_video_codec(input_path)
                audio_codec_probe = _probe_audio_codec(input_path)
            selected_subtitles: list[dict[str, Any]] = []
            subtitle_stream_indexes: list[int] = []
            if subtitle_export in {"embedded", "separate_srt"}:
                selected_subtitles, subtitle_warnings = _select_subtitle_streams(
                    subtitle_probe,
                    data.get("subtitle_stream_indexes"),
                    subtitle_language,
                    subtitle_export,
                    video_export,
                )
                subtitle_stream_indexes = [stream["index"] for stream in selected_subtitles]
                for warning in subtitle_warnings:
                    _add_job_warning(job_id, warning, job_logger)

            quality_crf = data.get("quality_crf")
            quality_crf = int(quality_crf) if quality_crf is not None else None
            raw_audio_bitrate = data.get("audio_bitrate_kbps")
            audio_bitrate_kbps = int(raw_audio_bitrate) if raw_audio_bitrate is not None else None
            copy_video = bool(data.get("copy_video"))
            target_video_bitrate = data.get("target_video_bitrate")
            resolution = str(data.get("resolution") or "original")
            if copy_video and video_export == "webm":
                raise ValueError(
                    "Video copy (remux) is not supported for WebM output; choose MP4 or MKV"
                )
            if copy_video and (
                quality_crf is not None or target_video_bitrate or resolution != "original"
            ):
                _add_job_warning(
                    job_id,
                    "Video copy is enabled; CRF, video bitrate and resolution settings are ignored",
                    job_logger,
                )
                # Copy mode cannot encode or scale; drop the conflicting knobs
                # before building the command instead of letting FFmpeg fail.
                quality_crf = None
                target_video_bitrate = None
                resolution = "original"
            prefer_stream_copy_video = copy_video or (
                profile in {"h264_mp4", "h264_mkv"}
                and video_export in {"mp4", "mkv"}
                and quality_crf is None
                and not target_video_bitrate
                and resolution == "original"
                and video_codec_probe == "h264"
            )
            hardware_request = str(data.get("hardware_acceleration") or "auto")
            if copy_video:
                # Stream copy does not use an encoder; ignore an explicit
                # hardware request instead of failing on unavailable V4L2.
                hardware_request = "disabled"
            hardware_encoder: str | None = None
            requested_encoder = {
                "h264_mp4": "h264_v4l2m2m",
                "h264_mkv": "h264_v4l2m2m",
                "h265_mp4": "hevc_v4l2m2m",
            }.get(profile)
            hardware_compatible = quality_crf is None or bool(target_video_bitrate)
            if not copy_video and hardware_request == "v4l2m2m":
                if not hardware_compatible:
                    raise ValueError(
                        "Explicit V4L2 encoding cannot honor CRF; select bitrate or software encoding"
                    )
                if requested_encoder not in _available_hardware_encoders():
                    raise ValueError(
                        f"Explicit V4L2 encoding unavailable for {profile}; hardware encode probe failed"
                    )
                prefer_stream_copy_video = False
            if (
                not copy_video
                and hardware_request != "disabled"
                and hardware_compatible
                and requested_encoder in _available_hardware_encoders()
                and not prefer_stream_copy_video
            ):
                hardware_encoder = requested_encoder
            if hardware_encoder is not None:
                current_record = job_repository.get(job_id)
                if current_record is not None:
                    current_record.hardware_acceleration_used = hardware_encoder
                    job_repository.persist(current_record)
            # -- multi-audio preparation -------------------------------------------------
            raw_audio_indexes = data.get("audio_stream_indexes")
            audio_stream_indexes: list[int] | None = None
            if isinstance(raw_audio_indexes, list) and raw_audio_indexes:
                try:
                    audio_stream_indexes = [int(x) for x in raw_audio_indexes]
                except (TypeError, ValueError):
                    audio_stream_indexes = None
            audio_channel_mode = str(data.get("audio_channel_mode") or "preserve")
            # Probe all streams once for multi-audio channel/codec info (fallback to per-probe if needed)
            audio_codec_map: dict[int, str | None] | None = None
            audio_channels_map: dict[int, int | None] | None = None
            if audio_stream_indexes:
                all_streams = (
                    media_info if media_info is not None else _probe_all_streams(input_path)
                )
                if all_streams is not None:
                    audio_codec_map = {}
                    audio_channels_map = {}
                    audio_dict = {s["index"]: s for s in all_streams.get("audio", [])}
                    for idx in audio_stream_indexes:
                        info = audio_dict.get(idx)
                        if info is not None:
                            audio_codec_map[idx] = info.get("codec")
                            audio_channels_map[idx] = info.get("channels")
                        else:
                            audio_codec_map[idx] = None
                            audio_channels_map[idx] = None
                else:
                    # Probe failed: keep maps empty, per-stream transcode will fallback to aac/opus
                    audio_codec_map = {idx: None for idx in audio_stream_indexes}
                    audio_channels_map = {idx: None for idx in audio_stream_indexes}
            # Single-audio fallback matrix (mp4/mkv/webm)
            if not audio_stream_indexes and audio_export == "copy":
                audio_codec = audio_codec_probe
                safe_audio_export = _audio_copy_fallback(audio_export, video_export, audio_codec)
                if safe_audio_export != audio_export:
                    job_logger.warning(
                        "audio codec %s is not %s-safe; falling back to %s",
                        audio_codec or "unknown",
                        video_export,
                        safe_audio_export.upper(),
                    )
                    audio_export = safe_audio_export
            try:
                cmd = _ffmpeg_command(
                    input_path,
                    temp_output_path,
                    profile,
                    video_export,
                    audio_export,
                    subtitle_export,
                    subtitle_language,
                    prefer_stream_copy_video=prefer_stream_copy_video,
                    ffmpeg_threads=settings.ffmpeg_threads,
                    quality_crf=quality_crf,
                    target_video_bitrate=target_video_bitrate,
                    audio_bitrate_kbps=audio_bitrate_kbps,
                    resolution=resolution,
                    encoder_preset=str(data.get("encoder_preset") or "veryfast"),
                    hardware_encoder=hardware_encoder,
                    audio_stream_indexes=audio_stream_indexes,
                    audio_codec_map=audio_codec_map,
                    audio_channels_map=audio_channels_map,
                    audio_channel_mode=audio_channel_mode,
                    subtitle_stream_indexes=subtitle_stream_indexes,
                )
                return_code, stderr_text = _run_ffmpeg_with_progress(
                    job_id,
                    cmd,
                    duration_seconds=duration_seconds,
                    watch_dir=temp_output_path.parent,
                )

                if (
                    return_code not in {0, 130}
                    and not copy_video
                    and (
                        prefer_stream_copy_video
                        or (hardware_encoder and hardware_request == "auto")
                    )
                    and not _is_cancel_requested(job_id)
                    and not _shutdown.is_shutting_down
                ):
                    fallback_reason = (
                        "Stream copy failed"
                        if prefer_stream_copy_video
                        else "Hardware encode failed"
                    )
                    job_logger.warning("%s, falling back to software re-encode", fallback_reason)
                    hardware_encoder = None
                    current_record = job_repository.get(job_id)
                    if current_record is not None:
                        current_record.hardware_acceleration_used = None
                        job_repository.persist(current_record)
                    job_repository.update_status(
                        job_id,
                        JobStatus.running,
                        progress_percent=0,
                        progress_phase="preparing",
                        progress_message=f"{fallback_reason}, retrying with software re-encode",
                    )
                    fallback_cmd = _ffmpeg_command(
                        input_path,
                        temp_output_path,
                        profile,
                        video_export,
                        audio_export,
                        subtitle_export,
                        subtitle_language,
                        prefer_stream_copy_video=False,
                        ffmpeg_threads=settings.ffmpeg_threads,
                        quality_crf=quality_crf,
                        target_video_bitrate=target_video_bitrate,
                        audio_bitrate_kbps=audio_bitrate_kbps,
                        resolution=resolution,
                        encoder_preset=str(data.get("encoder_preset") or "veryfast"),
                        hardware_encoder=hardware_encoder,
                        audio_stream_indexes=audio_stream_indexes,
                        audio_codec_map=audio_codec_map,
                        audio_channels_map=audio_channels_map,
                        audio_channel_mode=audio_channel_mode,
                        subtitle_stream_indexes=subtitle_stream_indexes,
                    )
                    return_code, stderr_text = _run_ffmpeg_with_progress(
                        job_id,
                        fallback_cmd,
                        duration_seconds=duration_seconds,
                        watch_dir=temp_output_path.parent,
                    )

                if return_code == 130:
                    # Distinguish between cancel and shutdown
                    if _shutdown.is_shutting_down and not _is_cancel_requested(job_id):
                        current = job_repository.get(job_id)
                        if current is not None:
                            _requeue_after_shutdown(current, "Worker shutdown; job requeued")
                        job_logger.info("job requeued after worker shutdown")
                        return
                    if _is_cancel_requested(job_id):
                        job_repository.update_status(
                            job_id,
                            JobStatus.cancelled,
                            progress_percent=0,
                            progress_phase="cancelled",
                            progress_message="Job cancelled",
                        )
                        job_logger.info("status set to cancelled")
                        return

                if return_code != 0:
                    stderr_tail = (stderr_text or "ffmpeg failed").strip()[-700:]
                    if copy_video:
                        stderr_tail = (
                            f"Video copy (remux) failed for {video_export.upper()}; the source "
                            "video codec may not be compatible with this container. Disable "
                            f"video copy to re-encode. {stderr_tail}"
                        )
                    elif hardware_request == "v4l2m2m":
                        stderr_tail = f"Explicit V4L2 encoding failed: {stderr_tail}"
                    raise RuntimeError(stderr_tail)

                # Publish successful video before optional sidecars; their failure must not lose it.
                _atomic_move(temp_output_path, output_path)
                if subtitle_export == "separate_srt":
                    lang_counts: dict[str, int] = defaultdict(int)
                    plan: list[tuple[int, Path, Path]] = []
                    for stream in selected_subtitles:
                        index = stream["index"]
                        lang = stream.get("language") or "und"
                        suffix = _srt_suffix_for_lang(lang, lang_counts[lang])
                        lang_counts[lang] += 1
                        if not data.get("subtitle_stream_indexes") and len(selected_subtitles) == 1:
                            suffix = ".srt"
                        plan.append(
                            (
                                index,
                                settings.temp_dir / f"{job_id}-{index}.srt",
                                output_path.parent / f"{output_path.stem}{suffix}",
                            )
                        )
                    try:
                        _extract_subtitle_sidecars(
                            job_id,
                            input_path,
                            [index for index, _, _ in plan],
                            [temp_srt for _, temp_srt, _ in plan],
                        )
                    except _SubtitleExtractionCancelled:
                        job_repository.update_status(
                            job_id,
                            JobStatus.cancelled,
                            progress_percent=0,
                            progress_phase="cancelled",
                            progress_message="Job cancelled",
                        )
                        job_logger.info("status set to cancelled")
                        return
                    except (OSError, RuntimeError) as exc:
                        _add_job_warning(
                            job_id,
                            f"SRT export failed: {exc}",
                            job_logger,
                        )
                    else:
                        for index, temp_srt, subtitle_output in plan:
                            try:
                                if not temp_srt.exists() or temp_srt.stat().st_size == 0:
                                    raise RuntimeError("SRT file missing or empty")
                                _atomic_move(temp_srt, subtitle_output)
                            except (OSError, RuntimeError) as exc:
                                _add_job_warning(
                                    job_id,
                                    f"SRT export failed for subtitle index {index}: {exc}",
                                    job_logger,
                                )
                            finally:
                                try:
                                    temp_srt.unlink(missing_ok=True)
                                except OSError as exc:
                                    _add_job_warning(
                                        job_id,
                                        f"SRT temporary file cleanup failed for index {index}: {exc}",
                                        job_logger,
                                    )

                current_record = job_repository.get(job_id)
                has_warnings = bool(current_record and current_record.warnings)

                job_repository.update_status(
                    job_id,
                    JobStatus.completed,
                    progress_percent=100,
                    progress_phase="completed",
                    progress_message=(
                        "Conversion completed with warnings"
                        if has_warnings
                        else "Conversion completed"
                    ),
                    output_filename=output_path.name,
                    output_location=output_location,
                )
                job_logger.info("status set to completed")
                if output_settings.delete_source_after_success:
                    try:
                        _delete_source_after_success(input_path, output_path)
                    except (OSError, RuntimeError) as exc:
                        _add_job_warning(
                            job_id,
                            f"Source file was not deleted: {exc}",
                            job_logger,
                        )
                    else:
                        job_logger.info("source file deleted after successful conversion")
            finally:
                # On success the temp files were moved away; on failure,
                # cancel, or shutdown this removes the partial output.
                temp_output_path.unlink(missing_ok=True)
                # Cleanup any remaining multi-SRT per-index temps
                try:
                    for _p in settings.temp_dir.glob(f"{job_id}-*.srt"):
                        try:
                            _p.unlink(missing_ok=True)
                        except OSError:
                            pass
                except OSError:
                    pass
        except Exception as exc:  # noqa: BLE001
            current = job_repository.get(job_id)
            raw_retry = _runtime_settings().get("retry")
            try:
                retry_settings = RetrySettings.model_validate(
                    raw_retry if isinstance(raw_retry, dict) else {}
                )
            except ValueError:
                retry_settings = RetrySettings()
            max_attempts = current.max_attempts if current else retry_settings.max_attempts
            if (
                current is not None
                and retry_settings.enabled
                and current.attempt_count < max_attempts
                and _is_transient_failure(str(exc))
            ):
                initial = retry_settings.initial_backoff_seconds
                maximum = max(initial, retry_settings.max_backoff_seconds)
                delay = min(maximum, initial * (2 ** max(0, current.attempt_count - 1)))
                job_repository.schedule_retry(current, delay_seconds=delay, reason=str(exc))
                job_logger.warning("transient failure; retry scheduled in %ss", delay)
            else:
                job_repository.update_status(
                    job_id,
                    JobStatus.failed,
                    progress_percent=None,
                    progress_phase="failed",
                    progress_message="Conversion failed",
                    error=str(exc),
                )
                job_logger.exception("status set to failed")
    finally:
        _shutdown.unregister_job(job_id)
        try:
            job_repository.acknowledge(job_id)
        except Exception:
            job_logger.exception("failed to acknowledge job on processing list")


def _get_dynamic_concurrency() -> int:
    ceiling = max(1, min(8, settings.worker_concurrency))
    try:
        raw = storage_client.get("system:settings")
        if raw:
            data = json.loads(raw)
            return max(
                1,
                min(ceiling, int(data.get("worker_concurrency", ceiling))),
            )
    except Exception:
        pass
    return ceiling


def _requeue_after_shutdown(record: Any, message: str) -> None:
    now = now_iso()
    record.status = JobStatus.queued
    record.cancel_requested = False
    record.progress_phase = "queued"
    record.progress_message = message
    record.progress_updated_at = now
    record.updated_at = now
    record.finished_at = None
    job_repository.requeue_existing(record)


_PERIODIC_RECOVERY_INTERVAL_SECONDS = 600
_OUTPUT_CLEANUP_INTERVAL_SECONDS = 60 * 60


_RUNTIME_SETTINGS_CACHE_SECONDS = 5.0
_runtime_settings_cache: dict[int, tuple[float, dict[str, Any]]] = {}
_runtime_settings_cache_lock = threading.Lock()


def _runtime_settings() -> dict[str, Any]:
    cache_key = id(storage_client)
    now = time.monotonic()
    with _runtime_settings_cache_lock:
        cached = _runtime_settings_cache.get(cache_key)
        if cached is not None and cached[0] > now:
            return dict(cached[1])
    try:
        raw = storage_client.get("system:settings")
        data = json.loads(raw) if raw else {}
        result = data if isinstance(data, dict) else {}
    except Exception:
        result = {}
    with _runtime_settings_cache_lock:
        _runtime_settings_cache[cache_key] = (now + _RUNTIME_SETTINGS_CACHE_SECONDS, result)
    return dict(result)


def _is_transient_failure(message: str) -> bool:
    normalized = message.lower()
    return any(
        marker in normalized
        for marker in (
            "temporarily unavailable",
            "resource busy",
            "connection reset",
            "input/output error",
            "timed out",
            "timeout",
            "network is unreachable",
            "stalled",
        )
    )


def _delete_job_artifacts(record: Any) -> None:
    log_path = settings.logs_dir / f"{record.id}.ffmpeg.log"
    try:
        log_path.unlink(missing_ok=True)
    except OSError:
        logger.exception("failed to remove job log", extra={"job_id": record.id})
    if record.source_path or not record.input_filename:
        return
    input_root = settings.input_dir.resolve()
    input_path = (input_root / record.input_filename).resolve()
    try:
        input_path.relative_to(input_root)
    except ValueError:
        return
    try:
        input_path.unlink(missing_ok=True)
    except OSError:
        logger.exception("failed to remove uploaded input", extra={"job_id": record.id})


def _cleanup_outputs(
    raw_settings: dict[str, Any] | None = None, *, now: float | None = None
) -> int:
    """Delete expired outputs while preserving the configured newest minimum."""
    if raw_settings is None:
        try:
            stored = storage_client.get("system:settings")
            raw_settings = json.loads(stored) if stored else {}
        except Exception:
            logger.exception("failed to load output cleanup settings", extra={"job_id": "-"})
            return 0

    cleanup = raw_settings.get("auto_cleanup")
    if not isinstance(cleanup, dict) or not cleanup.get("enabled"):
        return 0

    retention_days = max(1, min(365, int(cleanup.get("retention_days", 30))))
    keep_minimum = max(0, min(10000, int(cleanup.get("keep_minimum_outputs", 10))))
    cutoff = (now if now is not None else time.time()) - retention_days * 24 * 60 * 60
    video_extensions = {".mp4", ".mkv", ".webm"}
    scanned: list[tuple[Path, float]] = []
    for path in settings.outputs_dir.iterdir():
        if path.name.startswith(".") or path.suffix.lower() not in video_extensions:
            continue
        try:
            if not path.is_file():
                continue
            scanned.append((path, path.stat().st_mtime))
        except OSError:
            continue
    scanned.sort(key=lambda item: (item[1], item[0].name), reverse=True)

    deleted = 0
    temp_dir = getattr(settings, "temp_dir", None)
    thumbnails_dir = temp_dir / "thumbnails" if temp_dir is not None else None
    for path, mtime in scanned[keep_minimum:]:
        try:
            if mtime >= cutoff:
                continue
            path.unlink()
            deleted += 1
            # Remove SRT sidecars and thumbnails as one output group so the
            # video/SRT quota cannot split pairs.
            sidecars = [
                *settings.outputs_dir.glob(f"{path.stem}.srt"),
                *settings.outputs_dir.glob(f"{path.stem}.*.srt"),
            ]
            for sidecar in sidecars:
                try:
                    sidecar.unlink()
                    deleted += 1
                except OSError:
                    logger.exception("failed to delete sidecar %s", sidecar, extra={"job_id": "-"})
            for thumbnail_name in (f"{path.name}.jpg", f"{path.stem}.jpg"):
                if thumbnails_dir is None:
                    break
                try:
                    (thumbnails_dir / thumbnail_name).unlink(missing_ok=True)
                except OSError:
                    logger.exception(
                        "failed to delete thumbnail %s", thumbnail_name, extra={"job_id": "-"}
                    )
        except OSError:
            logger.exception("failed to delete expired output %s", path, extra={"job_id": "-"})
    if cleanup.get("delete_terminal_jobs") is not False:
        job_days = max(1, min(3650, int(cleanup.get("job_retention_days") or 90)))
        cutoff_datetime = datetime.now(timezone.utc) - timedelta(days=job_days)
        deleted += job_repository.delete_terminal_before(
            cutoff_datetime, on_delete=_delete_job_artifacts
        )
    return deleted


def _probe_hardware_encoders() -> list[str]:
    supported = []
    for encoder in ("h264_v4l2m2m", "hevc_v4l2m2m"):
        try:
            result = subprocess.run(
                [
                    "ffmpeg",
                    "-hide_banner",
                    "-v",
                    "error",
                    "-nostdin",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=size=128x128:rate=5",
                    "-frames:v",
                    "2",
                    "-an",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:v",
                    encoder,
                    "-b:v",
                    "1M",
                    "-threads",
                    "1",
                    "-f",
                    "null",
                    "-",
                ],
                capture_output=True,
                text=True,
                check=False,
                timeout=10,
            )
        except (OSError, subprocess.TimeoutExpired):
            continue
        if result.returncode == 0:
            supported.append(encoder)
    return supported


_hardware_encoders: list[str] | None = None
_hardware_encoders_lock = threading.Lock()


def _available_hardware_encoders() -> list[str]:
    """Probe hardware encoders lazily, never during module import."""
    global _hardware_encoders
    if _hardware_encoders is None:
        with _hardware_encoders_lock:
            if _hardware_encoders is None:
                _hardware_encoders = _probe_hardware_encoders()
    return _hardware_encoders


def _run_concurrent(max_pool_size: int) -> None:
    """Run the worker loop with concurrent job processing via a thread pool."""
    max_pool_size = min(max(1, max_pool_size), max(1, min(8, settings.worker_concurrency)))
    active_futures: dict[Future[None], str] = {}
    last_recovery = time.monotonic()
    last_cleanup = 0.0
    last_heartbeat = 0.0

    with ThreadPoolExecutor(max_workers=max_pool_size, thread_name_prefix="job") as executor:
        while not _shutdown.is_shutting_down:
            # Reap completed futures to free tracking slots before computing load
            for future in [f for f in active_futures if f.done()]:
                jid = active_futures.pop(future)
                try:
                    future.result()  # propagate exceptions for logging
                except Exception:
                    logger.exception("unhandled exception in job thread", extra={"job_id": jid})

            dynamic_concurrency = _get_dynamic_concurrency()

            if time.monotonic() - last_heartbeat >= 5:
                last_heartbeat = time.monotonic()
                try:
                    storage_client.set(
                        WORKER_HEARTBEAT_KEY,
                        json.dumps(
                            {
                                "timestamp": time.time(),
                                "hardware_encoders": _available_hardware_encoders(),
                                "active_jobs": len(active_futures),
                                "worker_concurrency_limit": max(
                                    1, min(8, settings.worker_concurrency)
                                ),
                                "effective_worker_concurrency": dynamic_concurrency,
                            }
                        ),
                        ex=30,
                    )
                    job_repository.requeue_due_retries()
                except Exception:
                    logger.exception("worker heartbeat or retry tick failed", extra={"job_id": "-"})

            # Periodically requeue jobs stuck in "running" (e.g. after a crash
            # elsewhere); jobs actively handled by this worker are excluded.
            if time.monotonic() - last_recovery >= _PERIODIC_RECOVERY_INTERVAL_SECONDS:
                last_recovery = time.monotonic()
                try:
                    recovered = job_repository.recover_stale_running_jobs(
                        stale_after_seconds=DEFAULT_STALE_RUNNING_SECONDS,
                        exclude_ids=_shutdown.active_job_ids(),
                    )
                    if recovered:
                        logger.info(
                            "recovered %d stale running job(s)",
                            len(recovered),
                            extra={"job_id": "-"},
                        )
                except Exception:
                    logger.exception("periodic stale job recovery failed", extra={"job_id": "-"})

            if time.monotonic() - last_cleanup >= _OUTPUT_CLEANUP_INTERVAL_SECONDS:
                last_cleanup = time.monotonic()
                deleted = _cleanup_outputs()
                if deleted:
                    logger.info("deleted %d expired output(s)", deleted, extra={"job_id": "-"})

            # If dynamic limit reached, wake as soon as any active job finishes
            # instead of blindly sleeping 500ms after completion.
            if len(active_futures) >= dynamic_concurrency:
                if active_futures:
                    wait_futures(active_futures.keys(), timeout=0.5, return_when=FIRST_COMPLETED)
                else:
                    time.sleep(0.5)
                continue

            try:
                job_id = job_repository.dequeue(timeout=5)
                if not job_id:
                    continue
                # Settings can change while dequeue blocks; do not start above new limit.
                if _shutdown.is_shutting_down or len(active_futures) >= _get_dynamic_concurrency():
                    current = job_repository.get(job_id)
                    if current is not None:
                        job_repository.requeue_existing(current)
                    else:
                        job_repository.acknowledge(job_id)
                    continue

                future = executor.submit(process_job, job_id)
                active_futures[future] = job_id
                logger.info(
                    "dispatched job (%d/%d active, max %d slots)",
                    len(active_futures),
                    dynamic_concurrency,
                    max_pool_size,
                    extra={"job_id": job_id},
                )
            except redis.RedisError:
                logger.exception("redis error in worker loop", extra={"job_id": "-"})
                time.sleep(2)
            except Exception:
                if is_redis_storage(storage_client):
                    logger.exception("storage error in worker loop", extra={"job_id": "-"})
                else:
                    logger.exception("local storage error in worker loop", extra={"job_id": "-"})
                time.sleep(2)

        # Graceful drain: terminate FFmpeg first so futures complete quickly
        if active_futures:
            logger.info("draining %d active job(s)", len(active_futures), extra={"job_id": "-"})
            _shutdown.terminate_active_procs(timeout=5.0)
            for future in active_futures:
                try:
                    future.result(timeout=600)
                except Exception:
                    pass


def _handle_signal(signum: int, _frame: Any) -> None:
    logger.info("received signal %s, initiating graceful shutdown", signum, extra={"job_id": "-"})
    _shutdown.request_shutdown()


def run() -> None:
    concurrency = settings.worker_concurrency
    logger.info("worker started (concurrency=%d)", concurrency, extra={"job_id": "-"})

    # Install signal handlers for graceful shutdown (both modes)
    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    # At startup this worker owns no jobs, so anything on the processing list
    # or still marked "running" was orphaned by a previous worker process.
    try:
        recovered = job_repository.recover_processing_orphans()
        recovered += job_repository.recover_stale_running_jobs(stale_after_seconds=0)
    except redis.RedisError:
        logger.exception("startup job recovery failed", extra={"job_id": "-"})
    except Exception:
        if is_redis_storage(storage_client):
            logger.exception("startup job recovery failed", extra={"job_id": "-"})
    else:
        if recovered:
            logger.info(
                "recovered %s interrupted/stale jobs", len(recovered), extra={"job_id": "-"}
            )

    # Environment is hard ceiling; persisted settings may only reduce dispatch.
    pool_size = max(1, min(8, concurrency))
    _run_concurrent(pool_size)

    # Post-loop cleanup: safety net to catch any jobs still marked as running
    _shutdown.graceful_shutdown(proc_timeout=5.0)
    logger.info("worker shut down", extra={"job_id": "-"})


if __name__ == "__main__":
    run()
