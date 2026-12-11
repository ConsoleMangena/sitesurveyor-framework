-- Remove the transport module completely: the public transport map, the
-- workspace transport admin, and every database object that backed them.
--
-- The module was an exploratory surface (vehicle hire runs, routes,
-- departures, checkpoints) and is retired. Every foreign key in it points
-- outward (marketplace, workspaces, auth.users); nothing outside the module
-- references these objects, so the drop is clean.

-- ── Views ────────────────────────────────────────────────────────────────
drop view if exists public.public_transport_checkpoints;
drop view if exists public.public_transport_runs;
drop view if exists public.public_transport_stops;
drop view if exists public.public_transport_corridors;
drop view if exists public.public_transport_fleet;

-- ── Functions ─────────────────────────────────────────────────────────────
-- Dropped by name through pg_proc so every overload goes without the drop
-- having to restate each signature.
do $$
declare
  sig text;
begin
  for sig in
    select p.oid::regprocedure::text
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'admin_cancel_transport_booking',
        'transport_advance_booking',
        'transport_advance_departure',
        'transport_apply_quorum',
        'transport_approve_load',
        'transport_cancel_booking',
        'transport_cancel_departure',
        'transport_confirm_fee',
        'transport_create_booking',
        'transport_direct_distance_km',
        'transport_evaluate_departures',
        'transport_governing_dimension',
        'transport_load_ratio',
        'transport_new_tracking_code',
        'transport_offers_for_city',
        'transport_record_checkpoint',
        'transport_release_capacity',
        'transport_stop_sequence'
      )
  loop
    execute format('drop function if exists %s', sig);
  end loop;
end $$;

-- ── Tables ────────────────────────────────────────────────────────────────
-- Policies, grants and realtime publication membership die with the tables.
drop table if exists public.transport_booking_events cascade;
drop table if exists public.transport_bookings cascade;
drop table if exists public.transport_checkpoints cascade;
drop table if exists public.transport_cities cascade;
drop table if exists public.transport_departures cascade;
drop table if exists public.transport_route_stops cascade;
drop table if exists public.transport_routes cascade;
drop table if exists public.transport_vehicle_classes cascade;
drop table if exists public.transport_vehicles cascade;
