"""Which workspace a request works in, and therefore which files it can see.

The engine used to answer "this disk" for everyone. On a hosted deployment that
answer is a data breach with extra steps: two accounts, one `/ws`, one fetch
directory. These tests pin the replacement rule -- the caller may name a
workspace, the database decides whether they have one, and the directories
follow that decision.

The sidecar case matters just as much: a desktop install has no Supabase and
must keep reading the folders its data already sits in.
"""

import pytest
from fastapi.testclient import TestClient

import src.api.auth as engine_auth
import src.api.tenancy as tenancy
import src.config as cfg
from src.api.app import create_app

WORKSPACE_A = "11111111-1111-4111-8111-111111111111"
WORKSPACE_B = "22222222-2222-4222-8222-222222222222"
PROJECT_URL = "https://test.supabase.co"


@pytest.fixture(autouse=True)
def _clean():
    """Membership answers are cached for a minute; tests must not inherit one."""
    tenancy.forget()
    tenancy.bind(None)
    yield
    tenancy.forget()
    tenancy.bind(None)


@pytest.fixture
def hosted(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", PROJECT_URL)
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key")


def _members(monkeypatch, workspaces, calls=None):
    def _answer(_platform, _user_id):
        if calls is not None:
            calls.append(_user_id)
        return list(workspaces)

    monkeypatch.setattr(tenancy, "_memberships", _answer)


# ------------------------------------------------------------------ sidecar


def test_a_sidecar_works_in_local_and_keeps_its_directories(monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)

    assert tenancy.choose({"sub": "user-1"}, "") == tenancy.LOCAL_WORKSPACE
    # The same paths the install has always used: nothing moves under the user.
    assert cfg.state_dirs()["RAW_BASE"] == cfg.RAW_BASE
    assert cfg.state_dirs()["OUT"] == cfg.STATE_DIR / "outputs"


def test_an_old_install_is_not_moved_by_a_missing_claim(monkeypatch):
    """A request with no user (the operator token) stays local, not tenantless."""
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    assert tenancy.choose({}, WORKSPACE_A) == tenancy.LOCAL_WORKSPACE


# ------------------------------------------------------------------ hosted


def test_the_named_workspace_is_used_when_it_is_theirs(hosted, monkeypatch):
    _members(monkeypatch, [WORKSPACE_A, WORKSPACE_B])

    assert tenancy.choose({"sub": "user-1"}, WORKSPACE_B) == WORKSPACE_B


def test_the_first_membership_is_the_default(hosted, monkeypatch):
    """Every account with exactly one workspace never sends the header."""
    _members(monkeypatch, [WORKSPACE_A, WORKSPACE_B])

    assert tenancy.choose({"sub": "user-1"}) == WORKSPACE_A


def test_a_workspace_they_do_not_belong_to_is_refused(hosted, monkeypatch):
    _members(monkeypatch, [WORKSPACE_A])

    with pytest.raises(tenancy.WorkspaceRefused) as refused:
        tenancy.choose({"sub": "user-1"}, WORKSPACE_B)
    assert refused.value.status == 403


def test_an_account_with_no_workspace_is_refused(hosted, monkeypatch):
    _members(monkeypatch, [])

    with pytest.raises(tenancy.WorkspaceRefused) as refused:
        tenancy.choose({"sub": "user-1"}, "")
    assert refused.value.status == 403


def test_a_membership_that_cannot_be_read_is_not_guessed(hosted, monkeypatch):
    def _broken(_platform, _user_id):
        raise tenancy.WorkspaceRefused(503, "could not check workspace membership")

    monkeypatch.setattr(tenancy, "_memberships", _broken)

    with pytest.raises(tenancy.WorkspaceRefused) as refused:
        tenancy.choose({"sub": "user-1"})
    assert refused.value.status == 503


def test_a_workspace_is_remembered_for_a_minute(hosted, monkeypatch):
    calls: list[str] = []
    _members(monkeypatch, [WORKSPACE_A], calls)

    tenancy.choose({"sub": "user-1"}, WORKSPACE_A)
    tenancy.choose({"sub": "user-1"}, WORKSPACE_A)

    assert calls == ["user-1"]


# ---------------------------------------------------------------- the tree


def test_a_workspace_gets_its_own_directories(hosted, monkeypatch, tmp_path):
    _members(monkeypatch, [WORKSPACE_A])
    monkeypatch.setattr(cfg, "WORKSPACES_ROOT", tmp_path / "workspaces")
    sidecar_raw = cfg.RAW_BASE

    tenancy.bind(tenancy.choose({"sub": "user-1"}))
    directories = cfg.state_dirs()

    assert directories["RAW_BASE"] == tmp_path / "workspaces" / WORKSPACE_A / "data" / "raw"
    assert directories["OUT"] == tmp_path / "workspaces" / WORKSPACE_A / "outputs"
    # And nothing of the sidecar's tree is reachable from here.
    assert directories["RAW_BASE"] != sidecar_raw


def test_two_workspaces_do_not_share_a_directory(hosted, monkeypatch, tmp_path):
    monkeypatch.setattr(cfg, "WORKSPACES_ROOT", tmp_path / "workspaces")

    tenancy.bind(WORKSPACE_A)
    first = cfg.state_dirs()["RAW_BASE"]
    tenancy.bind(WORKSPACE_B)
    second = cfg.state_dirs()["RAW_BASE"]

    assert first != second


# ------------------------------------------------------------------- routes


def _client(tmp_path, monkeypatch):
    raw, external, out = tmp_path / "raw", tmp_path / "external", tmp_path / "outputs"
    for directory in (raw, external, out):
        directory.mkdir(parents=True)
    monkeypatch.setattr(cfg, "RAW", raw)
    monkeypatch.setattr(cfg, "EXTERNAL", external)
    monkeypatch.setattr(cfg, "OUT", out)
    return TestClient(create_app())


def test_status_reports_the_workspace_that_answered(tmp_path, monkeypatch):
    """The header is honoured, and the answer is visible from outside."""
    monkeypatch.setenv("SUPABASE_URL", PROJECT_URL)
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key")
    monkeypatch.setattr(engine_auth, "secret_configured", lambda: True)
    monkeypatch.setattr(engine_auth, "verify", lambda _token: {"sub": "user-1"})
    _members(monkeypatch, [WORKSPACE_A, WORKSPACE_B])
    monkeypatch.setattr(cfg, "WORKSPACES_ROOT", tmp_path / "workspaces")

    with _client(tmp_path, monkeypatch) as client:
        response = client.get(
            "/status",
            headers={"Authorization": "Bearer user-token", "X-Workspace-Id": WORKSPACE_B},
        )

    assert response.status_code == 200
    assert response.json()["workspace"] == WORKSPACE_B


def test_naming_somebody_elses_workspace_is_refused_over_http(tmp_path, monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", PROJECT_URL)
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key")
    monkeypatch.setattr(engine_auth, "secret_configured", lambda: True)
    monkeypatch.setattr(engine_auth, "verify", lambda _token: {"sub": "user-1"})
    _members(monkeypatch, [WORKSPACE_A])

    with _client(tmp_path, monkeypatch) as client:
        response = client.get(
            "/status",
            headers={"Authorization": "Bearer user-token", "X-Workspace-Id": WORKSPACE_B},
        )

    assert response.status_code == 403
    assert "workspace" in response.json()["detail"]


def test_an_unsigned_request_is_still_refused(tmp_path, monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", PROJECT_URL)
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key")
    monkeypatch.setattr(engine_auth, "secret_configured", lambda: True)
    monkeypatch.setattr(engine_auth, "verify", lambda _token: None)

    with _client(tmp_path, monkeypatch) as client:
        response = client.get("/status")

    assert response.status_code == 401


def test_health_stays_open_without_a_credential(tmp_path, monkeypatch):
    monkeypatch.setenv("ENGINE_API_TOKEN", "operator-secret")

    with _client(tmp_path, monkeypatch) as client:
        response = client.get("/health")

    assert response.status_code == 200


def test_the_live_folders_follow_the_workspace(hosted, monkeypatch, tmp_path):
    """`cfg.RAW` is what every engine module reads, so it has to move too."""
    monkeypatch.setattr(cfg, "WORKSPACES_ROOT", tmp_path / "workspaces")
    local_raw = cfg.RAW

    tenancy.bind(WORKSPACE_A)
    raw = cfg.RAW

    assert raw.parent.parent.parent == tmp_path / "workspaces" / WORKSPACE_A
    # The AOI is still the analyst's; only the folder it sits in moved.
    assert raw.name == local_raw.name
    assert raw.parent != local_raw.parent
    assert cfg.AOI_SLUG in local_raw.name


def test_leaving_a_workspace_leaves_its_folders(hosted, monkeypatch, tmp_path):
    monkeypatch.setattr(cfg, "WORKSPACES_ROOT", tmp_path / "workspaces")
    local_raw = cfg.RAW

    tenancy.bind(WORKSPACE_A)
    cfg.RAW
    tenancy.bind(None)

    assert cfg.RAW == local_raw
