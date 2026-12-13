"""
Layer download: streaming, atomicity and the retry/skip decision.

`_download` decides whether a survey runs on real evidence or silently loses a layer, and
it is also where a cold fetch used to buffer a 188 MB coverage into RAM before writing it —
the peak that killed the instance during `[6/6] Exporting…`. The fake response below
deliberately has no `.content` attribute, so reading the body in one piece fails the test.
"""
from __future__ import annotations

import warnings

import numpy as np
import pytest

import src.config as cfg
import src.fetch_data as fd

import rasterio


class _StreamedResponse:
    def __init__(self, status_code: int, body: bytes):
        self.status_code = status_code
        self._body = body
        self.text = body.decode("utf-8", "replace")
        self.chunks_served = 0

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False

    def iter_content(self, chunk_size: int):
        step = max(1, chunk_size)
        for i in range(0, len(self._body), step):
            self.chunks_served += 1
            yield self._body[i : i + step]


def _install(monkeypatch, responses: list[_StreamedResponse]):
    calls: list[int] = []

    def fake_get(url, headers=None, timeout=None, stream=False, **kwargs):
        calls.append(len(calls) + 1)
        return responses[min(len(responses) - 1, len(calls) - 1)]

    monkeypatch.setattr(fd.requests, "get", fake_get)
    monkeypatch.setattr(fd._time, "sleep", lambda _s: None)
    return calls


def _valid_geotiff_bytes(tmp_path) -> bytes:
    """A real 2x2 GeoTIFF, because _download opens the finished file to log its shape."""
    import numpy as np
    import rasterio

    path = tmp_path / "source.tif"
    with rasterio.open(
        path, "w", driver="GTiff", width=2, height=2, count=1, dtype="uint8",
        crs="EPSG:4326", transform=rasterio.transform.from_origin(29.8, -19.5, 0.001, 0.001),
    ) as ds:
        ds.write(np.ones((2, 2), dtype="uint8"), 1)
    return path.read_bytes()


GEOTIFF_HEADER = b"II*\x00"


def test_body_is_streamed_to_disk_and_moved_into_place(tmp_path, monkeypatch):
    out = tmp_path / "geomad.tif"
    body = _valid_geotiff_bytes(tmp_path)
    calls = _install(monkeypatch, [_StreamedResponse(200, body)])

    assert fd._download("https://example/wcs", out, retries=1) is True
    assert out.read_bytes() == body
    assert calls == [1], "first attempt should have been enough"
    assert not list(tmp_path.glob("*.part")), "part file survived a successful download"


def test_corrupt_tiff_does_not_replace_a_valid_cached_layer(tmp_path, monkeypatch):
    out = tmp_path / "dem.tif"
    original = _valid_geotiff_bytes(tmp_path)
    out.write_bytes(original)
    _install(monkeypatch, [_StreamedResponse(200, b"II*\x00" + b"broken raster")])

    assert fd._download("https://example/wcs", out, retries=1, optional=True) is False
    assert out.read_bytes() == original
    assert not list(tmp_path.glob("*.part"))


def test_a_missing_optional_layer_is_skipped_not_retried(tmp_path, monkeypatch):
    out = tmp_path / "wq_annual.tif"
    calls = _install(monkeypatch, [_StreamedResponse(404, b"NoCoverage")])

    assert fd._download("https://example/wcs", out, retries=4, optional=True) is False
    assert calls == [1], "an empty archive is a fact, not a transient fault"
    assert not out.exists()


def test_a_200_that_is_not_a_geotiff_is_retried_then_fails_loudly(tmp_path, monkeypatch):
    out = tmp_path / "dem.tif"
    xml_error = b"<?xml version='1.0'?><Exception code='NoApplicableCode'>boom</Exception>"
    calls = _install(monkeypatch, [_StreamedResponse(200, xml_error)])

    with pytest.raises(RuntimeError):
        fd._download("https://example/wcs", out, retries=3)
    assert len(calls) == 3
    assert not out.exists(), "an invalid body must never be published as a layer"
    assert not list(tmp_path.glob("*.part")), "failed attempt left a partial file behind"


@pytest.mark.parametrize("mismatched_grid", [False, True])
def test_rainfall_mean_masks_nodata_and_records_actual_months(tmp_path, monkeypatch, mismatched_grid):
    monkeypatch.setattr(cfg, "RAW", tmp_path)
    transform = rasterio.transform.from_origin(29.8, -19.5, 0.001, 0.001)
    for name, data in {
        "rain_202301": [[10, -9999], [-9999, 40]],
        "rain_202302": [[30, 20], [-9999, -9999]],
    }.items():
        with rasterio.open(
            tmp_path / f"{name}.tif", "w", driver="GTiff", width=2, height=2,
            count=1, dtype="float32", crs="EPSG:4326", nodata=-9999,
            transform=transform if not mismatched_grid or name.endswith("01") else
            rasterio.transform.from_origin(30.8, -19.5, 0.001, 0.001),
        ) as dst:
            dst.write(np.asarray(data, dtype="float32"), 1)

    def fetch_month(name, *args, **kwargs):
        path = tmp_path / f"{name}.tif"
        return path if path.exists() else None

    monkeypatch.setattr(fd, "fetch", fetch_month)
    with warnings.catch_warnings():
        warnings.simplefilter("error", RuntimeWarning)
        result = fd.fetch_all(layers=["rain"])
    with rasterio.open(result["rain_mean"]) as ds:
        expected = [[10, np.nan], [np.nan, 40]] if mismatched_grid else [[20, 20], [np.nan, 40]]
        np.testing.assert_allclose(ds.read(1), expected, equal_nan=True)
        assert ds.transform == transform
    record = fd.provenance_detail("rain_mean")
    months = "2023-01" if mismatched_grid else "2023-01, 2023-02"
    assert record == (
        f"rainfall_chirps_monthly included_months={months} "
        "requested_months=24 reduction=observed_monthly_mean"
    )

    with rasterio.open(tmp_path / "rain_202301.tif", "r+") as dst:
        dst.write(np.full((2, 2), 50, dtype="float32"), 1)
    fd.fetch_all(layers=["rain"])
    with rasterio.open(result["rain_mean"]) as ds:
        assert ds.read(1)[0, 0] == (50 if mismatched_grid else 40)


def test_rainfall_all_nodata_stays_missing_without_runtime_warnings(tmp_path, monkeypatch):
    monkeypatch.setattr(cfg, "RAW", tmp_path)
    monthly = tmp_path / "rain_202301.tif"
    with rasterio.open(
        monthly, "w", driver="GTiff", width=2, height=2, count=1, dtype="float32",
        nodata=-9999, crs="EPSG:4326",
        transform=rasterio.transform.from_origin(29.8, -19.5, 0.001, 0.001),
    ) as dst:
        dst.write(np.full((2, 2), -9999, dtype="float32"), 1)
    monkeypatch.setattr(fd, "fetch", lambda name, *a, **k: monthly if name == "rain_202301" else None)
    with warnings.catch_warnings():
        warnings.simplefilter("error", RuntimeWarning)
        result = fd.fetch_all(layers=["rain"])
    with rasterio.open(result["rain_mean"]) as ds:
        assert np.isnan(ds.read(1)).all()


def test_fetch_cache_requires_the_requested_timestamp(tmp_path, monkeypatch):
    monkeypatch.setattr(cfg, "RAW", tmp_path)
    (tmp_path / "alos.tif").write_bytes(_valid_geotiff_bytes(tmp_path))
    (tmp_path / "alos.src").write_text("alos_palsar_mosaic 2007-01-01", encoding="utf-8")
    calls = _install(monkeypatch, [_StreamedResponse(200, _valid_geotiff_bytes(tmp_path))])
    fd.fetch("alos", "alos_palsar_mosaic", "2008-01-01")
    assert calls == [1]
    assert fd.provenance_detail("alos") == "alos_palsar_mosaic 2008-01-01"
    fd.fetch("alos", "alos_palsar_mosaic", "2008-01-01")
    assert calls == [1]


def test_a_dead_connection_is_retried_and_the_partial_is_discarded(tmp_path, monkeypatch):
    out = tmp_path / "alos.tif"

    class _Dying(_StreamedResponse):
        def iter_content(self, chunk_size: int):
            yield GEOTIFF_HEADER
            raise ConnectionError("chunked transfer closed")

    calls = _install(monkeypatch, [_Dying(200, GEOTIFF_HEADER)])

    assert fd._download("https://example/wcs", out, retries=2, optional=True) is False
    assert len(calls) == 2
    assert not out.exists(), "a half-written raster would open fine and read as garbage"
    assert not list(tmp_path.glob("*.part"))


OWS_NO_DATA = (
    b'<ows:ExceptionReport xmlns:ows="http://www.opengis.net/ows/2.0" version="2.0.1">'
    b'<ows:Exception exceptionCode="InvalidSubsetting">'
    b"<ows:ExceptionText>The requested spatio-temporal subsets return no data.</ows:ExceptionText>"
    b"</ows:Exception></ows:ExceptionReport>"
)


def test_a_subset_with_no_data_is_not_retried_and_says_why(tmp_path, monkeypatch, capsys):
    """A 404 from WCS means "nothing here", not "try again in two seconds".

    The AOI at 0,0 is outside the DE Africa footprint; the engine used to spend
    twelve seconds retrying it and report a download failure, which points the
    operator at the network instead of at their target.
    """
    out = tmp_path / "dem.tif"
    calls = _install(monkeypatch, [_StreamedResponse(404, OWS_NO_DATA)])

    with pytest.raises(RuntimeError) as excinfo:
        fd._download("https://example/wcs", out, retries=4)

    assert calls == [1], "a missing subset is an answer, not a transient fault"
    message = str(excinfo.value)
    assert "no data at this AOI" in message
    assert "InvalidSubsetting" in message and "return no data" in message
    printed = capsys.readouterr().out
    assert "[no data] dem" in printed
    assert "[retry" not in printed


def test_a_server_error_is_still_retried(tmp_path, monkeypatch):
    out = tmp_path / "dem.tif"
    calls = _install(monkeypatch, [_StreamedResponse(503, b"busy")])

    with pytest.raises(RuntimeError):
        fd._download("https://example/wcs", out, retries=3)
    assert len(calls) == 3, "5xx is the case retries exist for"


def test_the_reason_reader_keeps_a_plain_text_body_too():
    assert fd._ows_reason(OWS_NO_DATA) == (
        "InvalidSubsetting: The requested spatio-temporal subsets return no data."
    )
    assert fd._ows_reason(b"no coverage here\n") == "no coverage here"
    assert fd._ows_reason(b"<html><body>Not Found</body></html>") == ""
