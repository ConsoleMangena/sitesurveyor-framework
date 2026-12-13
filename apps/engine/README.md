# SiteSurveyor satellite engine

Python engine behind Earth Observation in the platform. It ingests multi-sensor satellite data —
Sentinel-2, Copernicus DEM 30 m, ALOS PALSAR, Landsat WOfS 1984–2024, ESA WorldCover, CHIRPS — and
runs AHP/MCDA scoring to produce site screening, hazard due diligence and ranked field targets.

It is a **backend worker**, not a user-facing client, and it is a different feature from full-file
anchoring: this analyses imagery, it does not store or prove files.

## Interfaces

1. **Worker (what the platform deploys).** `python worker.py` claims `survey_runs` rows written by the
   `satellite-survey` Edge Function (`FOR UPDATE SKIP LOCKED`), runs the pipelines and publishes
   deliverables and status back. It runs as one container on Railway, alongside the hosted API:
   [`docs/RAILWAY_DEPLOYMENT.md`](docs/RAILWAY_DEPLOYMENT.md). The website is separate — Render,
   [`render.yaml`](../../render.yaml).
2. **MCP server.** `python -m src.mcp_server` exposes the same screening as tools over stdio (or
   `--transport sse` on port 8000) for Claude, Cursor or another MCP host.
3. **CLI.** `python main.py` for batch runs, local testing and map generation with no database.
   Options include `--polygon <geojson>` (mask scores to a parcel ring), `--isolate-outputs`
   (per-AOI deliverable directories) and `--timeseries [YEAR ...]` (NDVI Mann–Kendall trend).
4. **Workbench API.** `python -m src.api` — the engine as a local FastAPI sidecar (127.0.0.1, free
   port, `ENGINE_API_READY` handshake on stdout). The desktop shell spawns it
   ([`apps/desktop/src-tauri/src/engine.rs`](../desktop/src-tauri/src/engine.rs)) and the
   QGIS-style Sandbox window talks to it: layer inventory, styled XYZ tiles (band picker,
   explicit stretch, true-colour RGB), identify, data-source/composite selection,
   fetch/survey/dossier/time-series jobs with a live SSE log, (the sandbox UI itself is
   category-free -- guided categories belong to the EO flow),
   candidate tables and artifact exports. It can also be deployed hosted: set
   `ENGINE_API_TOKEN` for the CLI and worker, and `SUPABASE_JWT_SECRET` so the
   browser workbench authenticates each signed-in user with their own session
   token instead of asking anyone to paste a shared secret.
   UI-only extras stay out of the worker image
   ([`requirements-workbench.txt`](requirements-workbench.txt)).

## Engine v2/v3 behaviour

- **Per-job site isolation.** AOI/model state lives in an immutable `SiteContext`
  (`src/config.py`); the API captures it per request/job and worker runs isolate outputs per
  AOI (`outputs/<slug>_<hash>/[<run_id>/]`), so sequential sites cannot overwrite each
  other's summaries.
- **Honest scoring.** Scores are labelled `relative_to_aoi_percentile` with method
  `weighted_linear_combination`; every category summary carries a one-at-a-time ±50%
  weight-perturbation sensitivity report (`src/utils/sensitivity.py`). Constraints
  (open water, wetland, floodway, very steep, built-up) *exclude* cells (nodata) instead
  of down-weighting them.
- **Validation ledger.** `record_outcome` (MCP tool, `POST /outcomes`, workbench ✓/✗
  buttons, web ground-truth panel) appends field outcomes to
  `eo_outcome_ledger.jsonl` and the `eo_outcomes` table; provenance reports measured
  accuracy with Wilson intervals once outcomes exist.
- **Inputs.** Sentinel-1 VH supplements the ALOS lineament mosaic when fetched;
  rainfall follows the composite year (24-month CHIRPS window + standardised anomaly);
  ISRIC SoilGrids 0–30 cm clay feeds soil erodibility. Outside DE Africa's envelope the
  STAC provider (`src/providers/stac.py`, Earth Search / Planetary Computer) serves
  Sentinel-2 L2A composites and Copernicus DEM through windowed COG reads.
- **Time series.** `get_ndvi_trend` / `POST /timeseries` / `--timeseries` publish Sen
  slope, Mann–Kendall tau and p-value rasters plus target statistics.

```bash
python main.py --category all        # every category, then the dossier
python main.py --category water      # or minerals | soil | hazard
python main.py --report              # rebuild the dossier from existing outputs
```

## MCP tools

`survey_site(latitude, longitude, categories)` — full multi-domain screening ·
`get_boreholes(...)` — prioritised borehole targets with VES advice ·
`get_minerals(...)` — shear-zone gold prospectivity and alteration ·
`get_soil_capability(...)` — agricultural suitability and erosion risk ·
`get_hazard_safety(...)` — flood, slope and wildfire risk plus safest sites ·
`get_executive_dossier()` — multi-criteria scorecard across categories that ran.

Client config block: [`mcp_config.json`](mcp_config.json) · full guide: [`docs/MCP_GUIDE.md`](docs/MCP_GUIDE.md).

## Categories

| Category | Engine | Deliverables |
| --- | --- | --- |
| Water | `src/engines/water.py` | Groundwater potential map, candidate borehole sites (CSV/GeoJSON/KMZ), geoTIFF |
| Minerals | `src/engines/minerals.py` | Prospectivity map, ranked targets, commodity zone and index geoTIFFs — nine deposit styles screened, three named as unscreenable |
| Soil & land | `src/engines/soil.py` | Soil capability map, candidate land zones, index geoTIFF |
| Hazard | `src/engines/hazard.py` | Hazard risk map, safest buildable sites, composite index geoTIFF |
| Web layers | `src/utils/webtiles.py` | North-up EPSG:4326 geoTIFF and a PMTiles archive for the workbench drape |
| Dossier | `src/report.py` | `master_site_dossier.json`, the scorecard the app renders |
| Reports | `src/category_report.py` | Per-category HTML summary plus raster viewer |

## Structure

```text
main.py            CLI runner
worker.py          survey job worker (deployed)
src/config.py      SiteContext (immutable per-job AOI state), CRS/grid derivation,
                   weights + presets, constraints, data-source registry
src/fetch_data.py  WCS 2.1.0 acquisition from DE Africa; STAC fallback; CHIRPS +
                   anomaly; Sentinel-1; SoilGrids
src/providers/     STAC provider (Earth Search / Planetary Computer COGs)
src/engines/       water, minerals, soil, hazard
src/mcp/           MCP server definition and tools
src/api/           local/hosted workbench sidecar (FastAPI: layers, tiles incl.
                   band/RGB, jobs SSE, sources/presets/outcomes/cache)
src/utils/         raster I/O, terrain, spectral, lineaments, classification,
                   sensitivity, timeseries (Mann-Kendall), ledger, provenance,
                   geometry (polygon AOI), web tiles, KML/KMZ export
data/              cached rasters and external geological context
outputs/           maps, GeoJSON, CSV, KMZ, HTML (per-AOI subdirs when isolated)
```

Credentials: `SUPABASE_SERVICE_ROLE_KEY` (claims jobs, writes deliverables), `DE_AFRICA_TOKEN`
(read-only WCS access; per-workspace tokens set in Workspace Settings → DE Africa token take
precedence and are applied per run by the worker — see `workspace_eo_tokens`),
`SITESURVEYOR_STATE_DIR` (cached rasters). The worker never touches Auth,
sessions or wallets — see [AUTHENTICATION.md](../../AUTHENTICATION.md).

Every category also exports `.kmz` for Google Earth Mobile or Maps.me with ranked sites, scores and
field-verification instructions.

## Disclaimer

Automated Earth observation screening, not certified engineering. Output is probabilistic
potential, prospectivity and hazard zonation, and is **not** a replacement for on-site
hydrogeological (VES/ERT), geotechnical or assay verification. Ground truth before drilling,
excavation or capital expenditure.

## License

MIT — see [LICENSE](LICENSE).
