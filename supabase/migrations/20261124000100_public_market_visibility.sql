-- Public market views run with owner rights, so base-table RLS does not filter
-- them. Every row visibility rule must therefore be explicit in the view.
--
-- Keep the published column lists unchanged, but admit only globally published
-- listings, professionals, jobs, firms, and portfolio items. Reviews inherit the
-- scope of their professional/firm parent. market_events has no is_global column
-- and is an intentionally public directory; retain its existing upcoming-event
-- predicate rather than inventing a private scope for that table.

begin;

create or replace view public.public_market_listings as
select
  ml.id,
  ml.name,
  ml.type,
  ml.condition,
  ml.price,
  ml.currency,
  ml.seller,
  ml.location,
  ml.description,
  ml.specs,
  ml.listing_type,
  ml.category,
  ml.latitude,
  ml.longitude,
  ml.created_at,
  ml.updated_at,
  coalesce(a.photos, '{}')::text[] as photos,
  ml.status,
  ml.expires_at,
  ml.quantity,
  ml.serial_number,
  ml.manufacture_year,
  ml.delivery,
  ml.warranty_months,
  ml.available_from,
  ml.available_to,
  ml.negotiable,
  ml.is_remote,
  ml.city,
  ml.country,
  ml.is_verified,
  coalesce(sv.saves, 0) as saves
from public.marketplace_listings ml
left join public.assets a on a.id = ml.asset_id
left join lateral (
  select count(*)::int as saves
  from public.market_favorites f
  where f.market_kind = 'listing' and f.market_id = ml.id
) sv on true
where ml.is_global
  and ml.status = 'available'
  and (ml.expires_at is null or ml.expires_at > now());

create or replace view public.public_market_professionals as
select
  p.id,
  p.name,
  p.title,
  p.discipline,
  p.experience,
  p.location,
  p.rate,
  p.rate_per,
  p.currency,
  p.availability,
  coalesce(rev.rating, p.rating) as rating,
  coalesce(rev.reviews, p.reviews) as reviews,
  p.skills,
  p.bio,
  p.certifications,
  p.latitude,
  p.longitude,
  p.created_at,
  p.updated_at,
  p.avatar_path,
  p.banner_path,
  p.is_verified,
  p.is_remote,
  p.city,
  p.country,
  p.languages,
  p.travel_radius_km,
  p.credential_issuer,
  p.credential_expires_on,
  coalesce(sv.saves, 0) as saves
from public.professionals p
left join lateral (
  -- nullif keeps the stored rating/review count when no review rows exist yet
  select round(avg(r.rating)::numeric, 1) as rating,
         nullif(count(*), 0)::int as reviews
  from public.market_reviews r
  where r.kind = 'professional' and r.item_id = p.id
) rev on true
left join lateral (
  select count(*)::int as saves
  from public.market_favorites f
  where f.market_kind = 'professional' and f.market_id = p.id
) sv on true
where p.is_global;

create or replace view public.public_market_jobs as
select
  j.id,
  j.title,
  j.discipline,
  j.employment_type,
  j.rate,
  j.rate_per,
  j.currency,
  j.location,
  j.description,
  j.requirements,
  j.latitude,
  j.longitude,
  j.created_at,
  j.updated_at,
  j.company,
  j.status,
  j.closes_at,
  j.starts_on,
  j.seniority,
  j.benefits,
  j.apply_url,
  j.photo_path,
  j.is_remote,
  j.city,
  j.country,
  coalesce(sv.saves, 0) as saves
from public.market_job_posts j
left join lateral (
  select count(*)::int as saves
  from public.market_favorites f
  where f.market_kind = 'job' and f.market_id = j.id
) sv on true
where j.is_global
  and j.status = 'open'
  and (j.closes_at is null or j.closes_at > now());

create or replace view public.public_market_firms as
select
  f.id,
  f.name,
  f.services,
  f.location,
  f.about,
  f.verified,
  f.staff_count,
  f.founded_year,
  f.latitude,
  f.longitude,
  f.created_at,
  f.updated_at,
  coalesce(rev.rating, 0) as rating,
  coalesce(rev.reviews, 0) as reviews,
  f.website,
  f.contact_email,
  f.logo_path,
  f.accreditations,
  f.service_areas,
  f.is_remote,
  f.city,
  f.country,
  coalesce(sv.saves, 0) as saves
from public.market_firms f
left join lateral (
  select round(avg(r.rating)::numeric, 1) as rating, count(*)::int as reviews
  from public.market_reviews r
  where r.kind = 'firm' and r.item_id = f.id
) rev on true
left join lateral (
  select count(*)::int as saves
  from public.market_favorites fa
  where fa.market_kind = 'firm' and fa.market_id = f.id
) sv on true
where f.is_global;

create or replace view public.public_market_events as
select
  e.id,
  e.title,
  e.kind,
  e.provider,
  e.starts_at,
  e.ends_at,
  e.location,
  e.price,
  e.currency,
  e.description,
  e.certification_body,
  e.seats_left,
  e.created_at,
  e.updated_at,
  e.venue_address,
  e.timezone,
  e.instructor,
  e.agenda,
  e.registration_url,
  e.registration_deadline,
  e.cpd_points,
  e.capacity,
  e.photo_path,
  e.is_remote,
  e.city,
  e.country,
  coalesce(sv.saves, 0) as saves,
  e.latitude,
  e.longitude
from public.market_events e
left join lateral (
  select count(*)::int as saves
  from public.market_favorites f
  where f.market_kind = 'event' and f.market_id = e.id
) sv on true
where coalesce(e.ends_at, e.starts_at) > now();

create or replace view public.public_market_reviews as
select
  r.id,
  r.kind,
  r.item_id,
  r.rating,
  r.body,
  r.created_at
from public.market_reviews r
where (
  r.kind = 'professional'
  and exists (
    select 1
    from public.professionals p
    where p.id = r.item_id and p.is_global
  )
) or (
  r.kind = 'firm'
  and exists (
    select 1
    from public.market_firms f
    where f.id = r.item_id and f.is_global
  )
);

create or replace view public.public_market_portfolio_items as
select
  pi.id,
  pi.professional_id,
  pi.title,
  pi.description,
  pi.year,
  pi.image_path,
  pi.sort_order,
  pi.created_at
from public.portfolio_items pi
join public.professionals p
  on p.id = pi.professional_id
 and p.is_global;

-- CREATE OR REPLACE preserves these options and grants; set and reapply them
-- explicitly so the completed definitions remain the owner-rights public surface.
alter view public.public_market_listings set (security_invoker = false);
alter view public.public_market_professionals set (security_invoker = false);
alter view public.public_market_jobs set (security_invoker = false);
alter view public.public_market_firms set (security_invoker = false);
alter view public.public_market_events set (security_invoker = false);
alter view public.public_market_reviews set (security_invoker = false);
alter view public.public_market_portfolio_items set (security_invoker = false);

grant select on public.public_market_listings to anon, authenticated;
grant select on public.public_market_professionals to anon, authenticated;
grant select on public.public_market_jobs to anon, authenticated;
grant select on public.public_market_firms to anon, authenticated;
grant select on public.public_market_events to anon, authenticated;
grant select on public.public_market_reviews to anon, authenticated;
grant select on public.public_market_portfolio_items to anon, authenticated;

commit;
