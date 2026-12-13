-- Geodetic credentials, set from Settings → Secrets next to the DE Africa token.
--
-- Two geodetic sources are credential-gated and had nowhere to live: ICESat-2
-- laser altimetry wants a (free) SlideRule API key, and SWOT water-surface
-- points want a NASA Earthdata token. The engine could only read them from its
-- own environment, which a workspace owner cannot change -- so the sources
-- reported "needs an API key" and stayed dark.
--
-- They now live in the same per-workspace table as the DE Africa token: only
-- owners/admins of the workspace can read or set them (RLS below is the table's
-- existing policy set), and the engine receives them through
-- POST /settings/secrets rather than ever exposing them to a browser again.

alter table public.workspace_eo_tokens
  add column if not exists sliderule_api_key text,
  add column if not exists earthdata_token text;

-- A workspace may set only the geodetic keys, or only the DE Africa one.
alter table public.workspace_eo_tokens
  alter column deafrica_token drop not null;

comment on table public.workspace_eo_tokens is
  'Per-workspace source credentials: DE Africa sandbox token plus the geodetic keys (SlideRule, NASA Earthdata). Manager-readable only.';
comment on column public.workspace_eo_tokens.sliderule_api_key is
  'SlideRule API key for ICESat-2 ATL06 (SITESURVEYOR_SLIDERULE_API_KEY equivalent).';
comment on column public.workspace_eo_tokens.earthdata_token is
  'NASA Earthdata token for SWOT/PO.DAAC subsetting (EARTHDATA_TOKEN equivalent).';
