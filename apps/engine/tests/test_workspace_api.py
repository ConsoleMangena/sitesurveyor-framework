"""
The workspace file manager's engine side: the folders the operator browses, and
the refusals that keep them the only reachable ones.

The point of these tests is not that FastAPI can list a directory — it is that a
browsable file tree stays inside the four folders the engine owns, that a
rename cannot become a move, and that nothing is overwritten by accident.
"""

from __future__ import annotations

import src.config as cfg

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app


@pytest.fixture()
def state(tmp_path, monkeypatch):
    """An isolated workspace: outputs, raw, external and scripts under tmp_path."""
    out = tmp_path / "outputs"
    raw = tmp_path / "raw"
    external = tmp_path / "external"
    for folder in (out, raw, external):
        folder.mkdir(parents=True)
    monkeypatch.setattr(cfg, "OUT", out)
    monkeypatch.setattr(cfg, "RAW", raw)
    monkeypatch.setattr(cfg, "EXTERNAL", external)
    return tmp_path


@pytest.fixture()
def client(state):
    with TestClient(create_app()) as test_client:
        yield test_client


def _write(path, name, content=b"data"):
    path.mkdir(parents=True, exist_ok=True)
    target = path / name
    target.write_bytes(content)
    return target


def test_the_root_lists_the_four_workspace_folders(client):
    body = client.get("/ws").json()
    assert body["path"] == ""
    assert body["parent"] is None
    assert [entry["name"] for entry in body["entries"]] == ["external", "outputs", "raw", "scripts"]
    assert {entry["type"] for entry in body["entries"]} == {"dir"}
    assert body["parts"] == [{"name": "Workspace", "path": ""}]


def test_a_folder_lists_folders_first_with_sizes_and_a_breadcrumb(client, state):
    _write(state / "outputs", "ndvi.tif", b"x" * 32)
    _write(state / "outputs", "stats.csv", b"a,b\n1,2\n")
    (state / "outputs" / "tiles").mkdir()
    (state / "outputs" / "tiles" / "deep.tif").write_bytes(b"y")

    body = client.get("/ws", params={"path": "outputs"}).json()

    assert [entry["name"] for entry in body["entries"]] == ["tiles", "ndvi.tif", "stats.csv"]
    assert body["parent"] == ""
    assert [part["path"] for part in body["parts"]] == ["", "outputs"]
    ndvi = next(entry for entry in body["entries"] if entry["name"] == "ndvi.tif")
    assert ndvi["kind"] == "raster"
    assert ndvi["size_bytes"] == 32
    assert ndvi["path"] == "outputs/ndvi.tif"
    assert ndvi["type"] == "file"

    # And the subfolder keeps its own breadcrumb, one level deeper.
    deep = client.get("/ws", params={"path": "outputs/tiles"}).json()
    assert [part["name"] for part in deep["parts"]] == ["Workspace", "outputs", "tiles"]
    assert deep["parent"] == "outputs"


def test_paths_cannot_leave_the_workspace(client, state):
    _write(state, "outside.txt", b"secret")

    assert client.get("/ws", params={"path": "../"}).status_code == 400
    assert client.get("/ws", params={"path": "outputs/../../"}).status_code == 400
    assert client.get("/ws", params={"path": "/etc"}).status_code == 400
    assert client.get("/ws", params={"path": "nowhere"}).status_code == 404
    assert client.get("/ws/download", params={"path": "../outside.txt"}).status_code == 400


def test_folders_are_created_and_never_silently_reused(client, state):
    created = client.post("/ws/folder", json={"path": "outputs/survey"})
    assert created.status_code == 200
    assert (state / "outputs" / "survey").is_dir()
    assert created.json()["entry"]["type"] == "dir"

    # Nested creation is allowed; a second create of the same name is not.
    assert client.post("/ws/folder", json={"path": "outputs/survey/2024"}).status_code == 200
    again = client.post("/ws/folder", json={"path": "outputs/survey"})
    assert again.status_code == 409
    assert client.post("/ws/folder", json={"path": "outputs/../../escape"}).status_code == 400


def test_a_rename_stays_in_its_folder(client, state):
    _write(state / "outputs", "old.tif", b"z")

    renamed = client.post("/ws/rename", json={"path": "outputs/old.tif", "name": "new.tif"})
    assert renamed.status_code == 200
    assert renamed.json()["path"] == "outputs/new.tif"
    assert (state / "outputs" / "new.tif").exists()
    assert not (state / "outputs" / "old.tif").exists()

    # A name is a name, not a path: separators are refused.
    assert client.post("/ws/rename", json={"path": "outputs/new.tif", "name": "sub/new.tif"}).status_code == 400
    assert client.post("/ws/rename", json={"path": "outputs/new.tif", "name": ".."}).status_code == 400

    # And a rename never lands on an existing entry.
    _write(state / "outputs", "other.tif", b"o")
    clash = client.post("/ws/rename", json={"path": "outputs/new.tif", "name": "other.tif"})
    assert clash.status_code == 409


def test_delete_removes_files_and_only_empty_folders(client, state):
    _write(state / "outputs", "gone.tif", b"g")
    deleted = client.delete("/ws", params={"path": "outputs/gone.tif"})
    assert deleted.status_code == 200
    assert not (state / "outputs" / "gone.tif").exists()

    (state / "outputs" / "full").mkdir()
    _write(state / "outputs" / "full", "inside.txt", b"i")
    refused = client.delete("/ws", params={"path": "outputs/full"})
    assert refused.status_code == 409
    assert "not empty" in refused.json()["detail"]

    # Explicit recursion empties it; a whole workspace folder is never deleted.
    assert client.delete("/ws", params={"path": "outputs/full", "recursive": True}).status_code == 200
    assert not (state / "outputs" / "full").exists()
    assert client.delete("/ws", params={"path": "outputs"}).status_code == 400


def test_upload_writes_into_the_named_folder_and_never_overwrites(client, state):
    uploaded = client.post(
        "/ws/upload",
        params={"path": "outputs"},
        files={"file": ("site.geojson", b'{"type":"FeatureCollection","features":[]}', "application/json")},
    )
    assert uploaded.status_code == 200
    assert uploaded.json()["path"] == "outputs/site.geojson"
    assert (state / "outputs" / "site.geojson").read_bytes().startswith(b'{"type"')

    again = client.post(
        "/ws/upload",
        params={"path": "outputs"},
        files={"file": ("site.geojson", b"second", "application/json")},
    )
    assert again.status_code == 409
    assert (state / "outputs" / "site.geojson").read_bytes().startswith(b'{"type"')

    # No folder named, or a folder that does not exist, is a refusal.
    assert client.post("/ws/upload", files={"file": ("x.txt", b"x")}).status_code == 400
    assert (
        client.post("/ws/upload", params={"path": "outputs/missing"}, files={"file": ("x.txt", b"x")}).status_code
        == 404
    )


def test_a_file_downloads_by_its_workspace_path(client, state):
    _write(state / "raw", "scene.tif", b"tiff-bytes")
    response = client.get("/ws/download", params={"path": "raw/scene.tif"})
    assert response.status_code == 200
    assert response.content == b"tiff-bytes"

    folder = client.get("/ws/download", params={"path": "raw"})
    assert folder.status_code == 404


def test_an_isolated_site_outputs_folder_keeps_the_workspace_name(state, monkeypatch):
    """A per-site OUT is a generated folder; the browser still calls it outputs.

    Checked on the module rather than the app: the app re-applies its stored site
    context on every request, which is exactly what a per-site OUT comes from.
    """
    from src.api import workspace

    session = state / "outputs" / "19.50S_29.83E_abc123"
    session.mkdir(parents=True)
    (session / "ndvi.tif").write_bytes(b"x")
    monkeypatch.setattr(cfg, "OUT", session)

    root = workspace.listing("")
    outputs = next(entry for entry in root["entries"] if entry["name"] == "outputs")
    assert outputs["path"] == "outputs"

    inside = workspace.listing("outputs")
    assert [entry["name"] for entry in inside["entries"]] == ["ndvi.tif"]
    assert inside["parts"][-1] == {"name": "outputs", "path": "outputs"}


def test_dotfiles_stay_out_of_the_listing(client, state):
    _write(state / "outputs", ".hidden", b"h")
    _write(state / "outputs", "shown.txt", b"s")
    names = [entry["name"] for entry in client.get("/ws", params={"path": "outputs"}).json()["entries"]]
    assert names == ["shown.txt"]


def test_a_move_lands_in_the_folder_asked_for_and_nowhere_else(client, state):
    _write(state / "outputs", "ndvi.tif", b"x" * 8)
    (state / "external").mkdir(exist_ok=True)

    moved = client.post("/ws/move", json={"path": "outputs/ndvi.tif", "to": "external"})
    assert moved.status_code == 200
    assert moved.json()["path"] == "external/ndvi.tif"
    assert (state / "external" / "ndvi.tif").exists()
    assert not (state / "outputs" / "ndvi.tif").exists()

    # A move needs a real destination folder, and never overwrites a file there.
    _write(state / "outputs", "ndvi.tif", b"second")
    absent = client.post("/ws/move", json={"path": "outputs/ndvi.tif", "to": "missing"})
    assert absent.status_code == 404
    clash = client.post("/ws/move", json={"path": "outputs/ndvi.tif", "to": "external"})
    assert clash.status_code == 409
    # A move that would stay put is refused rather than silently doing nothing.
    here = client.post("/ws/move", json={"path": "outputs/ndvi.tif", "to": "outputs"})
    assert here.status_code == 400


def test_a_folder_moves_with_its_tree_but_not_into_itself(client, state):
    _write(state / "outputs" / "survey", "a.csv", b"a,b\n")
    (state / "outputs" / "survey" / "deep").mkdir()
    _write(state / "outputs" / "survey" / "deep", "b.csv", b"c,d\n")

    moved = client.post("/ws/move", json={"path": "outputs/survey", "to": "external"})
    assert moved.status_code == 200
    assert (state / "external" / "survey" / "deep" / "b.csv").exists()

    into_self = client.post("/ws/move", json={"path": "external/survey", "to": "external/survey/deep"})
    assert into_self.status_code == 400
    assert "into itself" in into_self.json()["detail"]


def test_a_copy_leaves_the_original_and_refuses_a_collision(client, state):
    _write(state / "outputs", "stats.csv", b"a,b\n1,2\n")
    copied = client.post("/ws/copy", json={"path": "outputs/stats.csv", "to": "external"})
    assert copied.status_code == 200
    assert (state / "outputs" / "stats.csv").exists()
    assert (state / "external" / "stats.csv").read_bytes() == b"a,b\n1,2\n"

    again = client.post("/ws/copy", json={"path": "outputs/stats.csv", "to": "external"})
    assert again.status_code == 409

    # A folder copies its tree, and copying into itself is refused up front.
    _write(state / "outputs" / "run", "keep.tif", b"k")
    assert client.post("/ws/copy", json={"path": "outputs/run", "to": "external"}).status_code == 200
    assert (state / "external" / "run" / "keep.tif").exists()
    into_self = client.post("/ws/copy", json={"path": "outputs/run", "to": "outputs/run"})
    assert into_self.status_code == 400


def test_text_is_read_created_and_saved(client, state):
    made = client.post("/ws/text", json={"path": "scripts/check.py", "text": "print('hi')\n"})
    assert made.status_code == 200
    assert made.json()["path"] == "scripts/check.py"
    assert (state / "scripts" / "check.py").read_text(encoding="utf-8") == "print('hi')\n"

    read = client.get("/ws/text", params={"path": "scripts/check.py"})
    assert read.status_code == 200
    assert read.json()["text"] == "print('hi')\n"

    saved = client.put("/ws/text", json={"path": "scripts/check.py", "text": "print('bye')\n"})
    assert saved.status_code == 200
    assert (state / "scripts" / "check.py").read_text(encoding="utf-8") == "print('bye')\n"

    # Create never overwrites, and save never creates.
    again = client.post("/ws/text", json={"path": "scripts/check.py", "text": ""})
    assert again.status_code == 409
    nowhere = client.put("/ws/text", json={"path": "scripts/none.py", "text": ""})
    assert nowhere.status_code == 404
    # A folder is not a file to write into.
    folder = client.put("/ws/text", json={"path": "outputs", "text": ""})
    assert folder.status_code == 400


def test_text_refuses_binaries_and_oversized_files(client, state):
    (state / "outputs" / "blob.bin").write_bytes(bytes(range(256)))
    binary = client.get("/ws/text", params={"path": "outputs/blob.bin"})
    assert binary.status_code == 400

    big = state / "outputs" / "huge.txt"
    big.write_text("x" * (513 * 1024), encoding="utf-8")
    refused = client.get("/ws/text", params={"path": "outputs/huge.txt"})
    assert refused.status_code == 400
    assert "too large" in refused.json()["detail"]
