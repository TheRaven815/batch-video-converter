from __future__ import annotations

from pathlib import Path

from video_converter.core.job_repository import JobRepository
from video_converter.core.models import JobRecord, JobStatus, UiPreferences, now_iso
from video_converter.core.storage import LocalFileStore
from video_converter.worker.main import _ffmpeg_command


def test_ffmpeg_command_includes_nostdin_yuv420p_and_vp9_cpu_used() -> None:
    h264_cmd = _ffmpeg_command(
        Path("/media/in.mkv"),
        Path("/data/out.mp4"),
        profile="h264_mp4",
        video_export="mp4",
        audio_export="aac",
        subtitle_export="none",
        subtitle_language=None,
    )
    assert h264_cmd[0] == "ffmpeg"
    assert h264_cmd[1] == "-y"
    assert "-nostdin" in h264_cmd
    assert h264_cmd[h264_cmd.index("-pix_fmt") + 1] == "yuv420p"

    # Lossless CRF=0 should not force 8-bit yuv420p downsampling
    lossless_cmd = _ffmpeg_command(
        Path("/media/in.mkv"),
        Path("/data/out.mp4"),
        profile="h264_mp4",
        video_export="mp4",
        audio_export="aac",
        subtitle_export="none",
        subtitle_language=None,
        quality_crf=0,
    )
    assert "-pix_fmt" not in lossless_cmd

    vp9_cmd = _ffmpeg_command(
        Path("/media/in.mkv"),
        Path("/data/out.webm"),
        profile="vp9_webm",
        video_export="webm",
        audio_export="opus",
        subtitle_export="none",
        subtitle_language=None,
        encoder_preset="fast",
    )
    assert "-nostdin" in vp9_cmd
    assert vp9_cmd[vp9_cmd.index("-deadline") + 1] == "good"
    assert vp9_cmd[vp9_cmd.index("-cpu-used") + 1] == "3"


def test_priority_dequeue_pops_normal_immediately_without_blocking(tmp_path: Path) -> None:
    store = LocalFileStore(tmp_path / "queue.sqlite3")
    repo = JobRepository(store)
    try:
        ts = now_iso()
        low = JobRecord(
            id="low-1",
            status=JobStatus.queued,
            profile="h264_mp4",
            priority=-5,
            created_at=ts,
            updated_at=ts,
        )
        normal = JobRecord(
            id="norm-1",
            status=JobStatus.queued,
            profile="h264_mp4",
            priority=0,
            created_at=ts,
            updated_at=ts,
        )
        high = JobRecord(
            id="high-1",
            status=JobStatus.queued,
            profile="h264_mp4",
            priority=5,
            created_at=ts,
            updated_at=ts,
        )
        repo.enqueue_many([low, normal, high])

        assert repo.dequeue(timeout=5) == "high-1"
        assert repo.dequeue(timeout=5) == "norm-1"
        assert repo.dequeue(timeout=5) == "low-1"
    finally:
        store.close()


def test_ui_preferences_accepts_custom_theme_slugs() -> None:
    assert UiPreferences(theme="midnight-aurora").theme == "midnight-aurora"
    assert UiPreferences(theme="custom_studio_1").theme == "custom_studio_1"
    assert UiPreferences(theme="dark").theme == "dark"
    assert UiPreferences(theme="system").theme == "system"
