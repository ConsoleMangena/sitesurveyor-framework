"""Claim fencing and identity isolation for the background survey worker."""
from __future__ import annotations

from unittest.mock import Mock

import pytest

import src.config as cfg
import worker


@pytest.fixture(autouse=True)
def _restore_config():
    names = ("CLIENT", "CLIENT_ADDRESS")
    saved = {name: getattr(cfg, name) for name in names}
    yield
    for name, value in saved.items():
        setattr(cfg, name, value)


def test_sequential_execute_does_not_leak_client_or_address(monkeypatch):
    monkeypatch.setattr(worker, "reset_outputs", lambda: None)
    monkeypatch.setattr(cfg, "set_data_sources", lambda _sources: {})
    monkeypatch.setattr(cfg, "set_composite", lambda *_args: {})
    monkeypatch.setattr(cfg, "target_block", lambda *_args: {})
    seen = []

    def survey_site(**kwargs):
        seen.append((cfg.CLIENT, cfg.CLIENT_ADDRESS))
        return {}

    monkeypatch.setattr(worker, "survey_site", survey_site)
    first = worker.run_payload({
        "latitude": -19.5, "longitude": 29.8,
        "client_name": "Private Client", "address": "Private Address",
    })
    second = worker.run_payload({"latitude": -20.2, "longitude": 30.4})

    worker.execute(first)
    worker.execute(second)

    assert seen == [
        ("Private Client", "Private Address"),
        (cfg.DEFAULT_CLIENT, cfg.DEFAULT_CLIENT_ADDRESS),
    ]
    assert (cfg.CLIENT, cfg.CLIENT_ADDRESS) == (
        cfg.DEFAULT_CLIENT, cfg.DEFAULT_CLIENT_ADDRESS,
    )


@pytest.mark.parametrize("status", ["acquiring", "surveying", "publishing"])
def test_every_mutation_rpc_passes_worker_id(monkeypatch, status):
    platform = Mock()
    monkeypatch.setattr(worker, "WORKER_ID", "worker-a")
    run = {"id": "run-1", "workspace_id": "workspace-1"}
    worker.report_progress(platform, run["id"], status)("Scoring", 50)
    monkeypatch.setattr(worker, "survey_files", lambda: [])
    worker.publish(platform, run, {"scores": {}})
    assert platform.rpc.call_args_list[0].args[1]["p_worker_id"] == "worker-a"
    assert platform.rpc.call_args_list[1].args[0] == "publish_survey_run"
    assert platform.rpc.call_args_list[1].args[1]["p_worker_id"] == "worker-a"


def test_stale_publish_is_not_followed_by_failure(monkeypatch):
    platform = Mock()
    monkeypatch.setattr(worker, "WORKER_ID", "old-worker")
    monkeypatch.setattr(worker, "execute", lambda _payload: {})
    monkeypatch.setattr(worker, "web_tiles_payload", lambda _run: None)
    monkeypatch.setattr(worker, "set_progress_callback", lambda _callback: None)

    def rpc(name, params):
        if name == "publish_survey_run":
            assert params["p_worker_id"] == "old-worker"
            raise worker.PlatformError("publish_survey_run: Stale survey worker claim")
        raise AssertionError(f"unexpected RPC after stale publish: {name}")

    platform.rpc.side_effect = rpc
    worker.handle(platform, {
        "id": "run-1", "workspace_id": "workspace-1",
        "latitude": -19.5, "longitude": 29.8,
    })
    assert [call.args[0] for call in platform.rpc.call_args_list] == ["publish_survey_run"]


def test_execution_failure_passes_worker_id_to_fail_rpc(monkeypatch):
    platform = Mock()
    monkeypatch.setattr(worker, "WORKER_ID", "worker-a")
    monkeypatch.setattr(worker, "set_progress_callback", lambda _callback: None)
    monkeypatch.setattr(worker, "execute", Mock(side_effect=RuntimeError("engine stopped")))
    worker.handle(platform, {"id": "run-1", "latitude": -19.5, "longitude": 29.8})
    name, params = platform.rpc.call_args.args
    assert name == "fail_survey_run"
    assert params["p_worker_id"] == "worker-a"
    assert params["p_error"] == "RuntimeError: engine stopped"
