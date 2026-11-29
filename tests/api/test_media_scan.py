from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

from video_converter.api import routes
from video_converter.api.auth import get_current_user
from video_converter.api.main import app
from video_converter.core.config import MediaRoot


def _setup_roots(monkeypatch, tmp_path: Path) -> Path:
    root_dir = tmp_path / "media_root"
    root_dir.mkdir(parents=True)
    fake_settings = SimpleNamespace(
        media_roots=(MediaRoot(key="movies", label="Movies", path=root_dir),),
        data_root=tmp_path,
        input_dir=tmp_path / "input",
        outputs_dir=tmp_path / "outputs",
        temp_dir=tmp_path / "temp",
        logs_dir=tmp_path / "logs",
        data_dir=tmp_path / "data",
    )
    monkeypatch.setattr(routes, "settings", fake_settings)
    app.dependency_overrides[get_current_user] = lambda: "tester"
    return root_dir


def test_scan_folder_recursive_and_non_recursive(monkeypatch, tmp_path: Path) -> None:
    root = _setup_roots(monkeypatch, tmp_path)
    try:
        (root / "Season1").mkdir()
        (root / "Season1" / "Sub").mkdir()
        (root / "Season1" / "ep01.mkv").write_bytes(b"123456")
        (root / "Season1" / "ep02.mp4").write_bytes(b"1234")
        (root / "Season1" / "notes.txt").write_text("ignore me")
        (root / "Season1" / ".hidden.mp4").write_bytes(b"123")
        (root / "Season1" / "Sub" / "bonus.webm").write_bytes(b"12345678")

        client = TestClient(app)

        rec = client.get("/api/v1/media/scan", params={"root_key": "movies", "path": "Season1"})
        assert rec.status_code == 200
        data = rec.json()
        assert data["root_key"] == "movies"
        assert data["folder_path"] == "Season1"
        assert data["recursive"] is True
        assert data["total_count"] == 3
        assert data["total_size_bytes"] == 18
        assert data["truncated"] is False
        assert [f["rel_path"] for f in data["files"]] == [
            "Season1/ep01.mkv",
            "Season1/ep02.mp4",
            "Season1/Sub/bonus.webm",
        ]
        assert data["files"][2]["folder"] == "Sub"
        assert data["files"][0]["extension"] == "mkv"

        flat = client.get(
            "/api/v1/media/scan",
            params={"root_key": "movies", "path": "Season1", "recursive": "false"},
        )
        assert flat.status_code == 200
        flat_data = flat.json()
        assert flat_data["recursive"] is False
        assert flat_data["total_count"] == 2
        assert [f["name"] for f in flat_data["files"]] == ["ep01.mkv", "ep02.mp4"]
    finally:
        app.dependency_overrides.clear()


def test_scan_folder_rejects_traversal_and_truncates(monkeypatch, tmp_path: Path) -> None:
    root = _setup_roots(monkeypatch, tmp_path)
    try:
        for i in range(5):
            (root / f"clip_{i}.mp4").write_bytes(b"abcd")

        client = TestClient(app)

        bad = client.get("/api/v1/media/scan", params={"root_key": "movies", "path": "../outside"})
        assert bad.status_code == 400

        missing = client.get("/api/v1/media/scan", params={"root_key": "unknown", "path": ""})
        assert missing.status_code == 404

        capped = client.get(
            "/api/v1/media/scan", params={"root_key": "movies", "path": "", "max_files": 2}
        )
        assert capped.status_code == 200
        payload = capped.json()
        assert payload["total_count"] == 2
        assert payload["truncated"] is True
    finally:
        app.dependency_overrides.clear()
