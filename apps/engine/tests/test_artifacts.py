"""The archive in front of the disk.

Three behaviours matter here, and each of them is a way a hosted engine can get
the data story wrong:

* a sidecar must keep writing to its own disk and never touch the network;
* a fetch must upload what it downloaded, with provenance, under a path whose
  first segment is the workspace (that is what the bucket policy reads);
* a fresh container must find yesterday's raster in the archive instead of
  paying for the download again.

The fake session below is deliberately dumb: it records requests, so the tests
assert on what the engine *sent*, not on a mock's return value.
"""

from pathlib import Path

import pytest

import src.api.tenancy as tenancy
import src.artifacts as artifacts
import src.config as cfg

WORKSPACE = "11111111-1111-4111-8111-111111111111"
SLUG = "19.50S_29.85E"
KEY = "fd44f8a75938275cbdb8"


class _Response:
    def __init__(self, ok=True, status_code=200, payload=None, content=b"") -> None:
        self.ok = ok
        self.status_code = status_code
        self._payload = payload
        self.content = content
        self.text = ""

    def json(self):
        return self._payload


class _Session:
    """Records what the engine asked Storage and PostgREST to do."""

    def __init__(self, rows=None, objects=None) -> None:
        self.headers: dict[str, str] = {}
        self.rows = rows or []
        self.objects = objects or {}
        self.posts: list[tuple[str, dict]] = []
        self.gets: list[tuple[str, dict]] = []
        self.uploads: list[tuple[str, bytes, str]] = []
        self.deletes: list[tuple[str, dict]] = []

    def post(self, url, json=None, data=None, headers=None, timeout=None):
        if isinstance(data, bytes):
            self.uploads.append((url, data, (headers or {}).get("Content-Type", "")))
            return _Response()
        self.posts.append((url, json or {}))
        return _Response()

    def delete(self, url, params=None, headers=None, timeout=None):
        self.deletes.append((url, params or {}))
        return _Response()

    def get(self, url, params=None, headers=None, timeout=None):
        if params is not None and "/rest/v1/" in url:
            self.gets.append((url, params))
            return _Response(payload=self.rows)
        body = self.objects.get(url)
        if body is None:
            return _Response(ok=False, status_code=404)
        return _Response(content=body)


@pytest.fixture
def hosted(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://test.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key")
    tenancy.bind(WORKSPACE)
    yield
    tenancy.bind(None)


@pytest.fixture
def site(monkeypatch):
    """A site slug and cache key that do not depend on a real AOI."""
    monkeypatch.setattr(artifacts, "current_site", lambda: (SLUG, KEY))


def _use(monkeypatch, session):
    monkeypatch.setattr(
        artifacts,
        "_session",
        lambda _platform: (session, "https://test.supabase.co/rest/v1",
                           f"https://test.supabase.co/storage/v1/object/{artifacts.BUCKET}"),
    )
    return session


# ------------------------------------------------------------------ sidecar


def test_a_sidecar_never_archives(monkeypatch, tmp_path):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    tenancy.bind(None)
    (tmp_path / "dem.tif").write_bytes(b"x" * 2048)

    assert artifacts.mirror(tmp_path, "raw") == 0
    assert artifacts.restore(tmp_path, "raw") == []

    tenancy.bind(WORKSPACE)


def test_a_local_workspace_is_not_archived_even_with_a_platform(hosted, site, monkeypatch, tmp_path):
    tenancy.bind(None)
    session = _use(monkeypatch, _Session())
    (tmp_path / "dem.tif").write_bytes(b"x" * 2048)

    assert artifacts.mirror(tmp_path, "raw") == 0
    assert session.uploads == []
    tenancy.bind(WORKSPACE)


# ------------------------------------------------------------------ upload


def test_a_fetched_raster_is_stored_under_its_workspace(hosted, site, monkeypatch, tmp_path):
    session = _use(monkeypatch, _Session())
    (tmp_path / "dem.tif").write_bytes(b"x" * 2048)
    (tmp_path / "dem.src").write_text("dem_cog_30m 2024-01-01", encoding="utf-8")

    assert artifacts.mirror(tmp_path, "raw") == 1

    uploads = {url.rsplit("/", 1)[-1] for url, _body, _type in session.uploads}
    assert uploads == {"dem.tif", "dem.src"}
    assert all(f"/{WORKSPACE}/raw/{SLUG}/{KEY}/" in url for url, _b, _t in session.uploads)

    row = session.posts[0][1]
    assert row["workspace_id"] == WORKSPACE
    assert row["path"] == f"{WORKSPACE}/raw/{SLUG}/{KEY}/dem.tif"
    # The provenance travels in the row, so a cache hit can be told from a stale
    # file without opening the file.
    assert row["coverage"] == "dem_cog_30m 2024-01-01"


def test_a_tiny_file_is_not_worth_an_upload(hosted, site, monkeypatch, tmp_path):
    session = _use(monkeypatch, _Session())
    (tmp_path / "empty.tif").write_bytes(b"")

    assert artifacts.mirror(tmp_path, "raw") == 0
    assert session.uploads == []


def test_only_the_named_files_are_uploaded(hosted, site, monkeypatch, tmp_path):
    session = _use(monkeypatch, _Session())
    (tmp_path / "dem.tif").write_bytes(b"x" * 2048)
    (tmp_path / "unrelated.tif").write_bytes(b"y" * 2048)

    assert artifacts.mirror(tmp_path, "raw", names=["dem.tif"]) == 1
    assert [url.rsplit("/", 1)[-1] for url, _b, _t in session.uploads] == ["dem.tif"]


def test_an_archive_failure_does_not_fail_the_fetch(hosted, site, monkeypatch, tmp_path):
    class _Broken(_Session):
        def post(self, *args, **kwargs):
            raise ConnectionError("storage is down")

    _use(monkeypatch, _Broken())
    (tmp_path / "dem.tif").write_bytes(b"x" * 2048)

    assert artifacts.mirror(tmp_path, "raw") == 0


# ----------------------------------------------------------------- restore


def test_a_missing_raster_is_restored_from_the_archive(hosted, monkeypatch, tmp_path):
    path = f"{WORKSPACE}/raw/{SLUG}/{KEY}/dem.tif"
    session = _Session(
        rows=[{"path": path}],
        objects={f"https://test.supabase.co/storage/v1/object/{artifacts.BUCKET}/{path}": b"tiff-bytes"},
    )
    _use(monkeypatch, session)
    monkeypatch.setattr(artifacts, "current_site", lambda: (SLUG, KEY))

    restored = artifacts.restore(tmp_path, "raw", names=["dem.tif"])

    assert restored == ["dem.tif"]
    assert (tmp_path / "dem.tif").read_bytes() == b"tiff-bytes"


def test_the_index_is_asked_for_one_workspace_and_one_box(hosted, monkeypatch, tmp_path):
    session = _use(monkeypatch, _Session(rows=[]))
    monkeypatch.setattr(artifacts, "current_site", lambda: (SLUG, KEY))

    artifacts.restore(tmp_path, "raw")

    _url, params = session.gets[0]
    assert params["workspace_id"] == f"eq.{WORKSPACE}"
    assert params["cache_key"] == f"eq.{KEY}"
    assert params["kind"] == "eq.raw"


def test_a_file_already_on_disk_is_not_downloaded_again(hosted, monkeypatch, tmp_path):
    path = f"{WORKSPACE}/raw/{SLUG}/{KEY}/dem.tif"
    session = _Session(rows=[{"path": path}])
    _use(monkeypatch, session)
    monkeypatch.setattr(artifacts, "current_site", lambda: (SLUG, KEY))
    (tmp_path / "dem.tif").write_bytes(b"already here")

    assert artifacts.restore(tmp_path, "raw", names=["dem.tif"]) == []


def test_an_object_that_will_not_download_is_skipped(hosted, monkeypatch, tmp_path):
    path = f"{WORKSPACE}/raw/{SLUG}/{KEY}/dem.tif"
    _use(monkeypatch, _Session(rows=[{"path": path}]))  # no object body stored
    monkeypatch.setattr(artifacts, "current_site", lambda: (SLUG, KEY))

    assert artifacts.restore(tmp_path, "raw", names=["dem.tif"]) == []
    assert not (tmp_path / "dem.tif").exists()


def test_the_object_path_begins_with_the_workspace(hosted):
    """The bucket policy reads the first segment, so this is the security bit."""
    path = artifacts.object_path("raw", SLUG, KEY, "dem.tif")

    assert path.split("/")[0] == WORKSPACE
    assert path == f"{WORKSPACE}/raw/{SLUG}/{KEY}/dem.tif"


# ------------------------------------------------------------------ listing


def test_the_archive_lists_this_workspace_newest_first(hosted, monkeypatch):
    session = _Session(rows=[{"path": f"{WORKSPACE}/raw/{SLUG}/{KEY}/dem.tif",
                              "kind": "raw", "bytes": 2048, "site_slug": SLUG,
                              "cache_key": KEY, "created_at": "2027-01-06T00:00:00Z"}])
    _use(monkeypatch, session)

    items = artifacts.listing()

    assert items[0]["name"] == "dem.tif"
    assert items[0]["bytes"] == 2048
    _url, params = session.gets[0]
    assert params["workspace_id"] == f"eq.{WORKSPACE}"
    assert params["order"] == "created_at.desc"


def test_a_sidecar_has_no_archive(monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    tenancy.bind(None)

    assert artifacts.listing() == []
    assert artifacts.prune() == 0
    tenancy.bind(WORKSPACE)


# ------------------------------------------------------------------- one file


def test_an_archived_file_is_restored_into_the_raw_folder(hosted, monkeypatch, tmp_path):
    monkeypatch.setattr(cfg, "WORKSPACES_ROOT", tmp_path / "workspaces")
    path = f"{WORKSPACE}/raw/{SLUG}/{KEY}/dem.tif"
    _use(monkeypatch, _Session(
        objects={f"https://test.supabase.co/storage/v1/object/{artifacts.BUCKET}/{path}": b"tiff"},
    ))

    restored = artifacts.restore_object(path)

    assert restored is not None
    assert restored.read_bytes() == b"tiff"
    # Where the next fetch looks: `cfg.RAW / "dem.tif"` is now a real file.
    assert restored.parent == cfg.RAW


def test_a_dossier_is_restored_into_the_outputs_folder(hosted, monkeypatch, tmp_path):
    monkeypatch.setattr(cfg, "WORKSPACES_ROOT", tmp_path / "workspaces")
    path = f"{WORKSPACE}/output/dossier.json"
    _use(monkeypatch, _Session(
        objects={f"https://test.supabase.co/storage/v1/object/{artifacts.BUCKET}/{path}": b"{}"},
    ))

    restored = artifacts.restore_object(path)

    assert restored is not None
    assert restored.parent == cfg.OUT


def test_another_workspaces_object_is_not_readable_by_path(hosted, monkeypatch):
    """The path is checked here as well as by the bucket policy."""
    session = _use(monkeypatch, _Session(
        objects={f"https://test.supabase.co/storage/v1/object/{artifacts.BUCKET}/other/dem.tif": b"secret"},
    ))

    assert artifacts.object_bytes("99999999-9999-4999-8999-999999999999/raw/x/y/dem.tif") is None
    assert session.gets == []  # never even asked


# ---------------------------------------------------------------------- prune


def test_prune_deletes_only_old_raw_coverages(hosted, monkeypatch):
    session = _use(monkeypatch, _Session(rows=[{"path": f"{WORKSPACE}/raw/{SLUG}/{KEY}/dem.tif"}]))

    assert artifacts.prune(keep_days=30) == 1

    _url, params = session.gets[0]
    assert params["kind"] == "eq.raw"
    assert "created_at" in params
    kinds = [url for url, _ in session.deletes]
    assert any("/storage/v1/object/" in url for url in kinds)
    assert any("/rest/v1/workspace_artifacts" in url for url in kinds)


def test_prune_never_touches_outputs(hosted, monkeypatch):
    session = _use(monkeypatch, _Session(rows=[]))

    assert artifacts.prune() == 0

    _url, params = session.gets[0]
    assert params["kind"] == "eq.raw"
    assert session.deletes == []
