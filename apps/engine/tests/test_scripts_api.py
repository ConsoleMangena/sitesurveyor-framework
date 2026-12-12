"""
Console script storage: snippets saved as real .py files in the workspace.

The console's saved scripts used to live only in the browser. These tests hold
the file side to account: a save is readable back, an overwrite replaces rather
than appends, a delete removes, and a name that could escape the scripts folder
or shadow an artifact kind is refused.
"""

from __future__ import annotations

import src.config as cfg

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app


@pytest.fixture()
def client(tmp_path, monkeypatch):
    """A TestClient over an isolated state dir: outputs/ and scripts/ inside it."""
    out = tmp_path / "outputs"
    out.mkdir(parents=True)
    monkeypatch.setattr(cfg, "OUT", out)
    with TestClient(create_app()) as test_client:
        yield test_client


def test_save_list_read_and_delete(client, tmp_path):
    listing = client.get("/scripts")
    assert listing.status_code == 200
    assert listing.json() == []

    saved = client.put("/scripts/ndvi_check.py", json={"code": "print('hi')\n"})
    assert saved.status_code == 200
    assert saved.json()["name"] == "ndvi_check.py"

    # It is a real file, in scripts/ beside outputs/ -- not inside the artifact dir.
    assert (tmp_path / "scripts" / "ndvi_check.py").read_text(encoding="utf-8") == "print('hi')\n"
    assert not (tmp_path / "outputs" / "ndvi_check.py").exists()

    names = [entry["name"] for entry in client.get("/scripts").json()]
    assert names == ["ndvi_check.py"]
    assert client.get("/scripts").json()[0]["size_bytes"] == len("print('hi')\n")

    read = client.get("/scripts/ndvi_check.py")
    assert read.status_code == 200
    assert read.json()["code"] == "print('hi')\n"

    deleted = client.delete("/scripts/ndvi_check.py")
    assert deleted.status_code == 200
    assert deleted.json()["status"] == "deleted"
    assert client.get("/scripts").json() == []
    assert client.delete("/scripts/ndvi_check.py").status_code == 404


def test_overwrite_replaces_the_file(client, tmp_path):
    client.put("/scripts/a.py", json={"code": "first()\n"})
    client.put("/scripts/a.py", json={"code": "second()\n"})
    assert (tmp_path / "scripts" / "a.py").read_text(encoding="utf-8") == "second()\n"
    # Write-then-rename leaves no staging file behind.
    assert sorted(p.name for p in (tmp_path / "scripts").iterdir()) == ["a.py"]


def test_saved_scripts_stay_out_of_the_artifact_list(client, tmp_path):
    client.put("/scripts/console_note.py", json={"code": "x = 1\n"})
    (tmp_path / "outputs" / "map.png").write_bytes(b"png")
    artifacts = [entry["name"] for entry in client.get("/files").json()]
    assert artifacts == ["map.png"]


@pytest.mark.parametrize("name", ["notes.tif", "notes", ".hidden.py", "two words.py", "x" * 70 + ".py"])
def test_rejects_names_that_are_not_plain_python_files(client, name):
    assert client.put(f"/scripts/{name}", json={"code": "x = 1\n"}).status_code == 400
    assert client.get(f"/scripts/{name}").status_code == 400


def test_rejects_a_traversal_name(client, tmp_path):
    # Encoded separator: the route may normalise it to a 404 before the handler
    # sees it, so the assertion that matters is that nothing outside scripts/
    # was written.
    status = client.put("/scripts/..%2Fescape.py", json={"code": "x = 1\n"}).status_code
    assert status in (400, 404)
    assert not (tmp_path / "escape.py").exists()
    assert not (tmp_path.parent / "escape.py").exists()
