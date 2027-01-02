/**
 * The Find directory: what a signed-in reader may browse, and what an owner may
 * publish.
 *
 * find.sitesurveyor.tech was a static page drawn in a build; its cards are rows
 * now. The route lives inside the portal, so every read below carries the
 * reader's own token and row-level security decides the rest. Nothing in this
 * file filters for privacy — if a row arrives, a policy said it could.
 *
 * Both halves read a view rather than the table:
 *
 *   * public.find_asset_listings joins the asset to its listing, because an
 *     asset row is workspace-scoped and a browser-side join against another
 *     workspace's listing would return the listing with no asset to draw.
 *   * public.find_professionals publishes the fields a card shows and no others.
 *     It has no latitude or longitude column, so the precise point on a
 *     surveyor's profile — often their home — is not something this file could
 *     return even by mistake. A listed profile is consent to be found, not
 *     consent to publish where its owner lives.
 */

import { supabase } from "../supabase/client.ts";
import type { Database, Tables } from "../supabase/types.ts";

export type ListedProfessionalRow = Database["public"]["Views"]["find_professionals"]["Row"];
export type AssetListingRow = Tables<"asset_listings">;
export type AssetListingKind = "hire" | "sale";

export interface ProfessionalFilters {
  query?: string; // matches name, title, discipline, skills, city, country
  discipline?: string | null;
  country?: string | null;
  remoteOnly?: boolean;
  maxRate?: number | null; // in the row's own currency; only compares rows of that currency
}

export interface AssetListingResult {
  listing: Tables<"asset_listings">;
  asset: Pick<
    Tables<"assets">,
    "id" | "name" | "kind" | "make" | "model" | "category" | "photos" | "current_value" | "serial_number"
  >;
}

export interface AssetFilters {
  query?: string;
  mode?: AssetListingKind | null;
  category?: string | null;
}

/** A row of the directory view, as PostgREST returns it. */
type FindAssetListingRow = Database["public"]["Views"]["find_asset_listings"]["Row"];

/** The professional columns the free-text box searches, in the order they are sent. */
const PROFESSIONAL_SEARCH_COLUMNS = ["name", "title", "discipline", "city", "country"] as const;

/** The asset columns the free-text box searches, in the order they are sent. */
const ASSET_SEARCH_COLUMNS = ["asset_name", "asset_make", "asset_model", "asset_category", "terms"] as const;

/**
 * A search term that cannot break the filter it is pasted into.
 *
 * `or()` takes a comma-separated list of parenthesised predicates, so a comma or
 * a bracket typed into the search box would end the filter early and turn the
 * remainder of the term into a syntax error the reader would see as an empty
 * directory. Commas are common in place names ("Harare, Zimbabwe"), which is
 * exactly the sort of thing somebody types here.
 */
function normaliseSearch(query: string | undefined): string {
  if (!query) return "";
  return query
    .replace(/[,()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The single `or=…ilike…` expression for a free-text search. */
function searchFilter(columns: readonly string[], search: string): string {
  return columns.map((column) => `${column}.ilike.%${search}%`).join(",");
}

/**
 * Case-insensitive match across the searchable professional fields, `skills`
 * included.
 *
 * Skills are a text[]: PostgREST can test membership (`cs`, `ov`) but there is no
 * `ilike` over the elements of an array without an RPC or a generated search
 * column, so the case-insensitive half of the match happens here instead of in
 * the query. The trade is that this pass can only work with the rows the query
 * returned — a professional whose sole match is a skill that appears nowhere in
 * their name, title or discipline is not in that set.
 */
function matchesProfessionalSearch(row: ListedProfessionalRow, search: string): boolean {
  const needle = search.toLowerCase();
  const fields = [row.name, row.title, row.discipline, row.city, row.country];
  if (fields.some((field) => field?.toLowerCase().includes(needle))) return true;
  return (row.skills ?? []).some((skill) => skill.toLowerCase().includes(needle));
}

/** The view row, flattened into the listing plus the asset fields a card draws. */
function toAssetListingResult(row: FindAssetListingRow): AssetListingResult {
  return {
    listing: {
      id: row.id,
      workspace_id: row.workspace_id,
      asset_id: row.asset_id,
      mode: row.mode,
      price: row.price,
      currency: row.currency,
      terms: row.terms,
      is_listed: row.is_listed,
      created_by: row.created_by,
      created_at: row.created_at,
      updated_at: row.updated_at,
    },
    asset: {
      id: row.asset_id,
      name: row.asset_name,
      kind: row.asset_kind,
      make: row.asset_make,
      model: row.asset_model,
      category: row.asset_category,
      photos: row.asset_photos,
      current_value: row.asset_current_value,
      serial_number: row.asset_serial_number,
    },
  };
}

/**
 * Every published profile, best first: verified ahead of unverified, then
 * rating, then the most recently published.
 *
 * "Published" is the view's WHERE clause, not a filter here: the table grants a
 * non-member nothing, so `is_listed` does not exist to be compared against. What
 * a reader gets is the view's column list, which is the card and nothing more.
 *
 * A row with no rating sorts below every rated row (`nullsFirst: false`) rather
 * than above them, which is what a plain descending order would do — an unrated
 * profile is new, not excellent.
 */
export async function listListedProfessionals(
  filters: ProfessionalFilters = {},
): Promise<ListedProfessionalRow[]> {
  const search = normaliseSearch(filters.query);

  let query = supabase.from("find_professionals").select("*");

  if (filters.discipline) query = query.eq("discipline", filters.discipline);
  if (filters.country) query = query.eq("country", filters.country);
  if (filters.remoteOnly) query = query.eq("is_remote", true);
  // `rate` is numeric in the row's own currency, so a ceiling compares numbers
  // across currencies without converting them. The card shows the currency next
  // to the figure; converting here would invent a rate this file has no business
  // inventing.
  if (typeof filters.maxRate === "number") query = query.lte("rate", filters.maxRate);
  if (search) query = query.or(searchFilter(PROFESSIONAL_SEARCH_COLUMNS, search));

  const { data, error } = await query
    .order("is_verified", { ascending: false })
    .order("rating", { ascending: false, nullsFirst: false })
    .order("listed_at", { ascending: false });

  if (error) {
    throw new Error(`Failed to list professionals: ${error.message}`);
  }

  const rows = data ?? [];
  return search ? rows.filter((row) => matchesProfessionalSearch(row, search)) : rows;
}

/**
 * Every published asset listing, newest first.
 *
 * `terms` is in the search because an owner often writes the useful words there
 * ("available from April, collection only") and nowhere else.
 */
export async function listAssetListings(filters: AssetFilters = {}): Promise<AssetListingResult[]> {
  const search = normaliseSearch(filters.query);

  let query = supabase.from("find_asset_listings").select("*");

  if (filters.mode) query = query.eq("mode", filters.mode);
  if (filters.category) query = query.eq("asset_category", filters.category);
  if (search) query = query.or(searchFilter(ASSET_SEARCH_COLUMNS, search));

  const { data, error } = await query.order("created_at", { ascending: false });

  if (error) {
    throw new Error(`Failed to list asset listings: ${error.message}`);
  }

  return (data ?? []).map(toAssetListingResult);
}

/**
 * Publish or withdraw a professional profile.
 *
 * `listed_at` is cleared on withdrawal rather than kept: the directory sorts by
 * it, and a withdrawn profile that reappears a year later must take its place in
 * the order by being published again, not by the date it first appeared.
 */
export async function setProfessionalListed(professionalId: string, listed: boolean): Promise<void> {
  const { error } = await supabase
    .from("professionals")
    .update({
      is_listed: listed,
      listed_at: listed ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", professionalId);

  if (error) {
    throw new Error(`Failed to update professional listing: ${error.message}`);
  }
}

/** What this workspace has offered, published or withdrawn, newest first. */
export async function listWorkspaceListings(workspaceId: string): Promise<AssetListingRow[]> {
  const { data, error } = await supabase
    .from("asset_listings")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false });

  if (error) {
    throw new Error(`Failed to list workspace listings: ${error.message}`);
  }
  return data ?? [];
}

/**
 * Offer an asset for hire or for sale, or re-price an offer already up.
 *
 * The conflict target is the table's `unique (asset_id, mode)`: an asset can be
 * on hire and for sale at once, but publishing the same mode twice is an edit of
 * the price rather than a second row, so the button is safe to press again.
 * `created_by` is left to the column default (auth.uid()) and out of this
 * payload, so re-pricing never rewrites who published it.
 */
export async function upsertAssetListing(input: {
  workspaceId: string;
  assetId: string;
  mode: AssetListingKind;
  price: number;
  currency: string;
  terms?: string | null;
  isListed?: boolean;
}): Promise<AssetListingRow> {
  const { data, error } = await supabase
    .from("asset_listings")
    .upsert(
      {
        workspace_id: input.workspaceId,
        asset_id: input.assetId,
        mode: input.mode,
        price: input.price,
        currency: input.currency,
        terms: input.terms ?? null,
        is_listed: input.isListed ?? true,
      },
      { onConflict: "asset_id,mode" },
    )
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to save asset listing: ${error.message}`);
  }
  return data;
}

/** Take a listing down for good, rather than merely unlisting it. */
export async function removeAssetListing(listingId: string): Promise<void> {
  const { error } = await supabase.from("asset_listings").delete().eq("id", listingId);

  if (error) {
    throw new Error(`Failed to remove asset listing: ${error.message}`);
  }
}
