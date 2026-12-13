"""Settings → Secrets: the engine holds credentials without ever handing them back.

The geodetic sources read their keys from the environment at call time, so a
saved key has to land there -- and survive a restart -- while never appearing in
a response, a log or the workspace. These tests hold that contract: status only,
values applied, whitespace and over-long input refused, and a fresh app picking
the saved values back up.
"""
from __future__ import annotations

import os

import src.config as cfg

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app

VARS = ("SITESURVEYOR_SLIDERULE_API_KEY", "EARTHDATA_TOKEN")


@pytest.fixture()
def client(tmp_path, monkeypatch):
    """A client whose secret store and environment are both scratch."""
    for name in VARS:
        monkeypatch.delenv(name, raising=False)
    state = tmp_path / "state"
    state.mkdir(parents=True)
    monkeypatch.setattr(cfg, "STATE_DIR", state)
    with TestClient(create_app()) as test_client:
        yield test_client


def test_nothing_is_configured_at_first(client):
    report = client.get("/settings/secrets").json()["secrets"]

    assert report["sliderule_api_key"] == {"configured": False, "source": "none"}
    assert report["earthdata_token"] == {"configured": False, "source": "none"}


def test_a_saved_key_is_applied_and_never_echoed(client):
    response = client.post("/settings/secrets", json={"sliderule_api_key": "sr-secret-123"})

    assert response.status_code == 200
    assert response.json()["secrets"]["sliderule_api_key"] == {"configured": True, "source": "saved"}
    # The value reached the environment the providers read...
    assert os.environ["SITESURVEYOR_SLIDERULE_API_KEY"] == "sr-secret-123"
    # ...and never comes back out.
    assert "sr-secret-123" not in response.text
    assert "sr-secret-123" not in client.get("/settings/secrets").text


def test_each_key_is_independent_and_clearable(client):
    client.post("/settings/secrets", json={"sliderule_api_key": "a" * 40, "earthdata_token": "b" * 40})
    report = client.get("/settings/secrets").json()["secrets"]
    assert report["sliderule_api_key"]["configured"] and report["earthdata_token"]["configured"]

    cleared = client.post("/settings/secrets", json={"sliderule_api_key": ""}).json()["secrets"]

    assert cleared["sliderule_api_key"] == {"configured": False, "source": "none"}
    assert cleared["earthdata_token"] == {"configured": True, "source": "saved"}
    assert "SITESURVEYOR_SLIDERULE_API_KEY" not in os.environ


def test_an_environment_key_is_reported_as_such(client, monkeypatch):
    monkeypatch.setenv("EARTHDATA_TOKEN", "from-the-server")

    report = client.get("/settings/secrets").json()["secrets"]

    assert report["earthdata_token"] == {"configured": True, "source": "environment"}


def test_a_saved_key_survives_a_restart(tmp_path, monkeypatch):
    for name in VARS:
        monkeypatch.delenv(name, raising=False)
    state = tmp_path / "state"
    state.mkdir(parents=True)
    monkeypatch.setattr(cfg, "STATE_DIR", state)

    with TestClient(create_app()) as first:
        first.post("/settings/secrets", json={"earthdata_token": "eyJ-saved-token"})

    # A new process would start with an empty environment: the file is the memory.
    monkeypatch.delenv("EARTHDATA_TOKEN", raising=False)
    with TestClient(create_app()) as second:
        report = second.get("/settings/secrets").json()["secrets"]
        assert report["earthdata_token"] == {"configured": True, "source": "saved"}
        assert os.environ["EARTHDATA_TOKEN"] == "eyJ-saved-token"


def test_a_pasted_line_break_is_refused(client):
    response = client.post("/settings/secrets", json={"sliderule_api_key": "abc\ndef"})

    assert response.status_code == 400
    assert "whitespace" in response.json()["detail"]


def test_an_over_long_value_is_refused(client):
    response = client.post("/settings/secrets", json={"earthdata_token": "x" * 5000})

    assert response.status_code == 400
    assert "longer than 4096" in response.json()["detail"]


def test_an_empty_payload_is_refused(client):
    assert client.post("/settings/secrets", json={}).status_code == 400
