"""Sandbox v3 backend: stateful console kernel, hosted-exec gate, raster
import (bring-your-own GeoTIFF) and per-layer deletion.
"""
from __future__ import annotations

import io
import time

import src.config as cfg

import numpy as np
import pytest
import rasterio
from fastapi.testclient import TestClient
from rasterio.transform import from_origin

from src.api.app import create_app
from src.api.kernel import ConsoleKernel


# ------------------------------------------------------------------ kernel


@pytest.fixture()
def kernel():
    k = ConsoleKernel()
    yield k
    k.shutdown()


def test_kernel_is_stateful_across_runs(kernel):
    kernel.run("x = 41")
    out = kernel.run("print(x + 1)")
    assert out == ["42"]


def test_kernel_restart_clears_state(kernel):
    kernel.run("y = 7")
    kernel.restart()
    out = kernel.run("print(y)")
    assert any("NameError" in line for line in out)


def test_kernel_survives_exception_and_streams_stderr(kernel):
    out = kernel.run("raise ValueError('deliberate')")
    assert any("ValueError: deliberate" in line for line in out)
    # Still usable afterwards.
    assert kernel.run("print('alive')") == ["alive"]


# ------------------------------------------------------------------ API


@pytest.fixture()
def client(tmp_path, monkeypatch):
    raw, external, out = tmp_path / "raw", tmp_path / "external", tmp_path / "outputs"
    for d in (raw, external, out):
        d.mkdir(parents=True)
    monkeypatch.setattr(cfg, "RAW", raw)
    monkeypatch.setattr(cfg, "EXTERNAL", external)
    monkeypatch.setattr(cfg, "OUT", out)
    monkeypatch.delenv("ENGINE_API_TOKEN", raising=False)
    monkeypatch.delenv("ENGINE_API_ALLOW_EXEC", raising=False)
    with TestClient(create_app()) as test_client:
        yield test_client


def _wait(client, job_id, timeout=60):
    deadline = time.time() + timeout
    while time.time() < deadline:
        job = client.get(f"/jobs/{job_id}").json()
        if job["status"] not in ("queued", "running"):
            return job
        time.sleep(0.1)
    raise AssertionError("job did not finish")


def _tif_bytes() -> bytes:
    buffer = io.BytesIO()
    with rasterio.open(
        buffer, "w", driver="GTiff", height=4, width=4, count=1, dtype="float32",
        crs="EPSG:4326", transform=from_origin(29.8, -19.4, 0.001, 0.001),
    ) as dst:
        dst.write(np.ones((4, 4), dtype="float32"), 1)
    return buffer.getvalue()


def test_exec_stateful_and_restart_endpoints(client):
    job = client.post("/exec", json={"code": "acc = 5", "stateful": True}).json()
    assert _wait(client, job["job_id"])["status"] == "done"
    job = client.post("/exec", json={"code": "print(acc)", "stateful": True}).json()
    done = _wait(client, job["job_id"])
    assert done["status"] == "done", done.get("error")
    import json as _json

    events = [
        _json.loads(line[len("data: "):])
        for line in client.get(f"/jobs/{job['job_id']}/events").text.splitlines()
        if line.startswith("data: ")
    ]
    assert any(e.get("line") == "5" for e in events)
    assert client.post("/console/restart").json()["status"] == "restarted"
    job = client.post("/exec", json={"code": "print(acc)", "stateful": True}).json()
    assert _wait(client, job["job_id"])["status"] == "done"
    events = [
        _json.loads(line[len("data: "):])
        for line in client.get(f"/jobs/{job['job_id']}/events").text.splitlines()
        if line.startswith("data: ")
    ]
    assert any("NameError" in str(e.get("line")) for e in events)


def test_exec_blocked_on_hosted_engine_unless_opted_in(client, monkeypatch):
    monkeypatch.setenv("ENGINE_API_TOKEN", "secret")
    assert client.get("/health").json()["exec_allowed"] is False  # health is public
    headers = {"Authorization": "Bearer secret"}
    assert client.post("/exec", json={"code": "print(1)"}, headers=headers).status_code == 403
    assert client.post("/console/restart", headers=headers).status_code == 403
    monkeypatch.setenv("ENGINE_API_ALLOW_EXEC", "1")
    assert client.get("/health").json()["exec_allowed"] is True
    assert client.post("/exec", json={"code": "print(1)"}).status_code == 401  # token still required
    assert client.post("/console/restart", headers=headers).status_code == 200


def test_upload_raster_lands_in_external_group_and_validates(client, tmp_path):
    payload = _tif_bytes()
    resp = client.post("/layers/upload", files={"file": ("my_dem.tif", payload, "image/tiff")})
    assert resp.status_code == 200, resp.text
    layer = resp.json()["layer"]
    assert layer["id"] == "external__my_dem.tif"
    assert (tmp_path / "external" / "my_dem.src").read_text(encoding="utf-8").startswith("user_upload")
    ids = [l["id"] for l in client.get("/layers").json()]
    assert "external__my_dem.tif" in ids

    bad = client.post("/layers/upload", files={"file": ("notes.tif", b"not a raster", "image/tiff")})
    assert bad.status_code == 400
    wrong_ext = client.post("/layers/upload", files={"file": ("photo.jpg", payload, "image/jpeg")})
    assert wrong_ext.status_code == 400
    traversal = client.post("/layers/upload", files={"file": ("../evil.tif", payload, "image/tiff")})
    assert traversal.status_code == 200
    assert (tmp_path / "external" / "evil.tif").exists()
    assert not (tmp_path / "evil.tif").exists()


def test_upload_size_cap(client, monkeypatch):
    monkeypatch.setenv("ENGINE_UPLOAD_MAX_MB", "1")
    big = _tif_bytes() + b"x" * (2 * 1024 * 1024)
    resp = client.post("/layers/upload", files={"file": ("big.tif", big, "image/tiff")})
    assert resp.status_code == 413


def test_delete_layer_removes_file_and_sidecar(client, tmp_path):
    payload = _tif_bytes()
    client.post("/layers/upload", files={"file": ("scratch.tif", payload, "image/tiff")})
    resp = client.delete("/layers/external__scratch.tif")
    assert resp.status_code == 200
    assert not (tmp_path / "external" / "scratch.tif").exists()
    assert not (tmp_path / "external" / "scratch.src").exists()
    assert client.delete("/layers/external__scratch.tif").status_code == 404
    assert client.delete("/layers/..%2Fevil.tif").status_code in (404, 400)


# ------------------------------------------------------------------ DE Africa token


def test_set_api_token_installs_and_restores_env_key(monkeypatch):
    monkeypatch.setattr(cfg, "_TOKEN_SOURCE", "env")
    original = cfg.API_KEY
    try:
        assert cfg.set_api_token("user-secret") == "user"
        assert cfg.API_KEY == "user-secret"
        assert cfg.HEADERS["Authorization"] == "Bearer user-secret"
        assert cfg.HEADERS["x-api-key"] == "user-secret"
        assert cfg.set_api_token("") == ("env" if original else "none")
        assert cfg.API_KEY == original
        if not original:
            assert "Authorization" not in cfg.HEADERS
    finally:
        cfg.set_api_token(None)


def test_token_endpoint_never_returns_the_token(client):
    status = client.get("/settings/token").json()
    assert set(status) == {"configured", "source"}
    posted = client.post("/settings/token", json={"token": "abc123"}).json()
    assert posted == {"configured": True, "source": "user"}
    assert "abc123" not in client.get("/settings/token").text
    assert client.get("/health").json()["has_api_key"] is True
    cleared = client.post("/settings/token", json={"token": ""}).json()
    assert cleared["source"] in ("env", "none")


def test_worker_token_lookup(monkeypatch):
    import worker as worker_mod

    class FakeResponse:
        ok = True
        status_code = 200

        def json(self):
            return [{"deafrica_token": "ws-token"}]

    class FakeSession:
        def get(self, url, params=None, timeout=None):
            assert "workspace_eo_tokens" in url
            assert params["workspace_id"] == "eq.ws-1"
            return FakeResponse()

    platform = object.__new__(worker_mod.Platform)
    platform.session = FakeSession()
    platform.rest = "https://x.test/rest/v1"
    platform.timeout = 5
    assert platform.workspace_deafrica_token("ws-1") == "ws-token"
    assert platform.workspace_deafrica_token(None) is None

    class EmptySession:
        def get(self, url, params=None, timeout=None):
            class R:
                ok = True
                status_code = 200

                def json(self):
                    return []

            return R()

    platform.session = EmptySession()
    assert platform.workspace_deafrica_token("ws-2") is None
