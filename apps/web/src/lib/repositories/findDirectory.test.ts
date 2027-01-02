import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAssetListings,
  listListedProfessionals,
  listWorkspaceListings,
  removeAssetListing,
  setProfessionalListed,
  upsertAssetListing,
  type ListedProfessionalRow,
} from "./findDirectory.ts";
import { supabase } from "../supabase/client.ts";

vi.mock("../supabase/client.ts", () => ({
  supabase: { from: vi.fn() },
}));

const fromMock = vi.mocked(supabase.from);

/**
 * A PostgREST builder stub: every setter returns itself so a chain can be built,
 * `single()` answers for the chains that end in it, and the builder is thenable
 * so `await query` resolves the way the real one does.
 */
function chain(result: unknown, error: { message: string } | null = null) {
  const settled = { data: result, error };
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    lte: vi.fn(),
    or: vi.fn(),
    order: vi.fn(),
    update: vi.fn(),
    upsert: vi.fn(),
    delete: vi.fn(),
    single: vi.fn(async () => settled),
    then: (resolve: (value: typeof settled) => unknown) => resolve(settled),
  };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.lte.mockReturnValue(builder);
  builder.or.mockReturnValue(builder);
  builder.order.mockReturnValue(builder);
  builder.update.mockReturnValue(builder);
  builder.upsert.mockReturnValue(builder);
  builder.delete.mockReturnValue(builder);
  return builder;
}

function serve(builder: ReturnType<typeof chain>) {
  fromMock.mockImplementation(() => builder as never);
}

/** A published profile as public.find_professionals returns it. */
function professionalRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Tendai Moyo",
    title: "Licensed land surveyor",
    discipline: "Cadastral",
    experience: "12 years",
    location: "Harare, Zimbabwe",
    rate: 95,
    rate_per: "hour",
    currency: "USD",
    availability: "Available",
    rating: 4.8,
    reviews: 21,
    skills: ["GNSS", "Boundary retracement"],
    bio: null,
    certifications: null,
    listed_at: "2027-01-02T09:00:00.000Z",
    created_at: "2026-11-01T09:00:00.000Z",
    avatar_path: null,
    banner_path: null,
    is_verified: true,
    is_remote: false,
    city: "Harare",
    country: "Zimbabwe",
    languages: ["English", "Shona"],
    travel_radius_km: 120,
    ...overrides,
  };
}

/** A row of public.find_asset_listings: the listing flattened with its asset. */
function listingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    workspace_id: "22222222-2222-4222-8222-222222222222",
    asset_id: "44444444-4444-4444-8444-444444444444",
    mode: "hire",
    price: 450,
    currency: "USD",
    terms: "Collection only, Harare",
    is_listed: true,
    created_by: "55555555-5555-4555-8555-555555555555",
    created_at: "2027-01-05T08:00:00.000Z",
    updated_at: "2027-01-05T08:00:00.000Z",
    asset_name: "Leica TS16 total station",
    asset_kind: "instrument",
    asset_make: "Leica",
    asset_model: "TS16",
    asset_category: "Total station",
    asset_photos: ["22222222-2222-4222-8222-222222222222/ts16.jpg"],
    asset_serial_number: "TS16-88421",
    asset_current_value: 18500,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("listListedProfessionals", () => {
  it("reads the directory view, never the table, and best first", async () => {
    const builder = chain([professionalRow()]);
    serve(builder);

    const rows = await listListedProfessionals();

    // The view is the only cross-workspace read path; the table grants a
    // non-member nothing, so there is nothing to filter on it either.
    expect(fromMock).toHaveBeenCalledWith("find_professionals");
    expect(fromMock).not.toHaveBeenCalledWith("professionals");
    expect(builder.select).toHaveBeenCalledWith("*");
    expect(builder.eq).not.toHaveBeenCalled();
    // Verified first, then rated, then freshest: an unrated profile is new, not
    // excellent, so it sorts below every rated one.
    expect(builder.order).toHaveBeenNthCalledWith(1, "is_verified", { ascending: false });
    expect(builder.order).toHaveBeenNthCalledWith(2, "rating", { ascending: false, nullsFirst: false });
    expect(builder.order).toHaveBeenNthCalledWith(3, "listed_at", { ascending: false });
    expect(builder.or).not.toHaveBeenCalled();
    expect(rows).toHaveLength(1);
  });

  it("cannot read a surveyor's coordinates, because the view has no such column", () => {
    // Checked by the compiler, not at run time: `CoordinateKey` collapses to
    // `never` only while the row type is free of latitude and longitude. If the
    // view ever grew them the annotation would become `false` and `true` would no
    // longer assign — which is the point, because a directory card shows a city
    // and a travel radius, never the point the surveyor works from.
    type CoordinateKey = Extract<keyof ListedProfessionalRow, "latitude" | "longitude">;
    const noCoordinates: [CoordinateKey] extends [never] ? true : false = true;

    expect(noCoordinates).toBe(true);
  });

  it("keeps every field the directory cards draw", () => {
    // Every name has to be a key of the view's row type, so dropping a column
    // from public.find_professionals stops this file compiling before a card
    // renders half empty. The list is what FindPage is written against.
    const drawnFields: readonly (keyof ListedProfessionalRow)[] = [
      "id",
      "name",
      "title",
      "discipline",
      "skills",
      "bio",
      "experience",
      "city",
      "country",
      "location",
      "is_remote",
      "travel_radius_km",
      "availability",
      "rate",
      "rate_per",
      "currency",
      "is_verified",
      "rating",
      "reviews",
      "languages",
      "certifications",
      "avatar_path",
      "banner_path",
      "listed_at",
      "created_at",
    ];

    expect(drawnFields).toHaveLength(25);
  });

  it("pushes the column filters into the query instead of filtering in the browser", async () => {
    const builder = chain([professionalRow()]);
    serve(builder);

    await listListedProfessionals({
      discipline: "Cadastral",
      country: "Zimbabwe",
      remoteOnly: true,
      maxRate: 120,
    });

    expect(builder.eq).toHaveBeenCalledWith("discipline", "Cadastral");
    expect(builder.eq).toHaveBeenCalledWith("country", "Zimbabwe");
    expect(builder.eq).toHaveBeenCalledWith("is_remote", true);
    expect(builder.lte).toHaveBeenCalledWith("rate", 120);
  });

  it("sends the trimmed free-text search as one ilike filter across the text columns", async () => {
    const builder = chain([professionalRow()]);
    serve(builder);

    await listListedProfessionals({ query: "  Harare  " });

    expect(builder.or).toHaveBeenCalledTimes(1);
    expect(builder.or).toHaveBeenCalledWith(
      "name.ilike.%Harare%,title.ilike.%Harare%,discipline.ilike.%Harare%,city.ilike.%Harare%,country.ilike.%Harare%",
    );
  });

  it("keeps a comma typed into the search box from ending the filter early", async () => {
    const builder = chain([professionalRow()]);
    serve(builder);

    await listListedProfessionals({ query: "Harare, Zimbabwe" });

    // The term carries no comma of its own: the only commas are the four that
    // separate the five predicates.
    expect(builder.or).toHaveBeenCalledWith(
      "name.ilike.%Harare Zimbabwe%,title.ilike.%Harare Zimbabwe%,discipline.ilike.%Harare Zimbabwe%,city.ilike.%Harare Zimbabwe%,country.ilike.%Harare Zimbabwe%",
    );
  });

  it("matches a skill the query cannot reach, ignoring case", async () => {
    const bySkill = professionalRow({
      id: "66666666-6666-4666-8666-666666666666",
      name: "Rudo Chiweshe",
      title: "Aerial survey pilot",
      discipline: "Photogrammetry",
      city: "Bulawayo",
      country: "Zimbabwe",
      skills: ["Drone survey", "Orthomosaic"],
    });
    const unrelated = professionalRow({
      id: "77777777-7777-4777-8777-777777777777",
      name: "Kudzai Ncube",
      title: "Quantity surveyor",
      discipline: "Costing",
      city: "Mutare",
      country: "Zimbabwe",
      skills: ["Bills of quantities"],
    });
    const builder = chain([bySkill, unrelated]);
    serve(builder);

    const rows = await listListedProfessionals({ query: "DRONE" });

    expect(builder.or).toHaveBeenCalledTimes(1);
    expect(rows.map((row) => row.id)).toEqual([bySkill.id]);
  });

  it("throws a mapped error when the read is refused", async () => {
    serve(chain(null, { message: "permission denied for table professionals" }));

    await expect(listListedProfessionals()).rejects.toThrow(
      "Failed to list professionals: permission denied for table professionals",
    );
  });
});

describe("listAssetListings", () => {
  it("reads the directory view, newest first", async () => {
    const builder = chain([listingRow()]);
    serve(builder);

    const results = await listAssetListings();

    expect(fromMock).toHaveBeenCalledWith("find_asset_listings");
    expect(builder.select).toHaveBeenCalledWith("*");
    expect(builder.eq).not.toHaveBeenCalled();
    expect(builder.or).not.toHaveBeenCalled();
    expect(builder.order).toHaveBeenCalledWith("created_at", { ascending: false });
    expect(results).toHaveLength(1);
  });

  it("filters by mode and category in the query", async () => {
    const builder = chain([listingRow({ mode: "sale" })]);
    serve(builder);

    await listAssetListings({ mode: "sale", category: "Total station" });

    expect(builder.eq).toHaveBeenCalledWith("mode", "sale");
    expect(builder.eq).toHaveBeenCalledWith("asset_category", "Total station");
  });

  it("searches the asset's display fields and the owner's terms", async () => {
    const builder = chain([listingRow()]);
    serve(builder);

    await listAssetListings({ query: "leica" });

    expect(builder.or).toHaveBeenCalledWith(
      "asset_name.ilike.%leica%,asset_make.ilike.%leica%,asset_model.ilike.%leica%,asset_category.ilike.%leica%,terms.ilike.%leica%",
    );
  });

  it("flattens a view row into the listing plus the fields a card draws", async () => {
    serve(chain([listingRow()]));

    const [result] = await listAssetListings();

    expect(result).toEqual({
      listing: {
        id: "33333333-3333-4333-8333-333333333333",
        workspace_id: "22222222-2222-4222-8222-222222222222",
        asset_id: "44444444-4444-4444-8444-444444444444",
        mode: "hire",
        price: 450,
        currency: "USD",
        terms: "Collection only, Harare",
        is_listed: true,
        created_by: "55555555-5555-4555-8555-555555555555",
        created_at: "2027-01-05T08:00:00.000Z",
        updated_at: "2027-01-05T08:00:00.000Z",
      },
      asset: {
        id: "44444444-4444-4444-8444-444444444444",
        name: "Leica TS16 total station",
        kind: "instrument",
        make: "Leica",
        model: "TS16",
        category: "Total station",
        photos: ["22222222-2222-4222-8222-222222222222/ts16.jpg"],
        current_value: 18500,
        serial_number: "TS16-88421",
      },
    });
  });

  it("throws a mapped error when the view cannot be read", async () => {
    serve(chain(null, { message: "relation does not exist" }));

    await expect(listAssetListings()).rejects.toThrow(
      "Failed to list asset listings: relation does not exist",
    );
  });
});

describe("setProfessionalListed", () => {
  it("publishes the profile with the moment it was listed", async () => {
    const builder = chain(null);
    serve(builder);

    await setProfessionalListed("11111111-1111-4111-8111-111111111111", true);

    expect(fromMock).toHaveBeenCalledWith("professionals");
    expect(builder.update).toHaveBeenCalledWith(
      expect.objectContaining({
        is_listed: true,
        listed_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      }),
    );
    expect(builder.eq).toHaveBeenCalledWith("id", "11111111-1111-4111-8111-111111111111");
  });

  it("clears listed_at when the owner withdraws the profile", async () => {
    const builder = chain(null);
    serve(builder);

    await setProfessionalListed("11111111-1111-4111-8111-111111111111", false);

    // The directory sorts by listed_at, so a withdrawn profile must not keep a
    // date to rank by when it comes back.
    expect(builder.update).toHaveBeenCalledWith(
      expect.objectContaining({ is_listed: false, listed_at: null }),
    );
  });

  it("throws a mapped error when the update is refused", async () => {
    serve(chain(null, { message: "new row violates row-level security policy" }));

    await expect(
      setProfessionalListed("11111111-1111-4111-8111-111111111111", true),
    ).rejects.toThrow(
      "Failed to update professional listing: new row violates row-level security policy",
    );
  });
});

describe("listWorkspaceListings", () => {
  it("reads one workspace's offers, newest first, published or withdrawn", async () => {
    const builder = chain([listingRow({ is_listed: false })]);
    serve(builder);

    const rows = await listWorkspaceListings("22222222-2222-4222-8222-222222222222");

    expect(fromMock).toHaveBeenCalledWith("asset_listings");
    expect(builder.eq).toHaveBeenCalledWith("workspace_id", "22222222-2222-4222-8222-222222222222");
    expect(builder.order).toHaveBeenCalledWith("created_at", { ascending: false });
    expect(builder.or).not.toHaveBeenCalled();
    expect(rows).toHaveLength(1);
  });

  it("returns an empty list rather than undefined when the workspace has none", async () => {
    serve(chain(null));

    await expect(listWorkspaceListings("22222222-2222-4222-8222-222222222222")).resolves.toEqual([]);
  });

  it("throws a mapped error when the read is refused", async () => {
    serve(chain(null, { message: "permission denied for table asset_listings" }));

    await expect(listWorkspaceListings("22222222-2222-4222-8222-222222222222")).rejects.toThrow(
      "Failed to list workspace listings: permission denied for table asset_listings",
    );
  });
});

describe("upsertAssetListing", () => {
  it("publishes on the asset and mode, so pressing the button twice re-prices it", async () => {
    const builder = chain(listingRow());
    serve(builder);

    const row = await upsertAssetListing({
      workspaceId: "22222222-2222-4222-8222-222222222222",
      assetId: "44444444-4444-4444-8444-444444444444",
      mode: "hire",
      price: 450,
      currency: "USD",
    });

    expect(fromMock).toHaveBeenCalledWith("asset_listings");
    expect(builder.upsert).toHaveBeenCalledWith(
      {
        workspace_id: "22222222-2222-4222-8222-222222222222",
        asset_id: "44444444-4444-4444-8444-444444444444",
        mode: "hire",
        price: 450,
        currency: "USD",
        terms: null,
        is_listed: true,
      },
      { onConflict: "asset_id,mode" },
    );
    // created_by is left to the column default, so a re-price never rewrites who
    // published the listing.
    expect(builder.upsert.mock.calls[0][0]).not.toHaveProperty("created_by");
    expect(row.id).toBe("33333333-3333-4333-8333-333333333333");
  });

  it("keeps a withdrawn listing withdrawn when the owner saves it that way", async () => {
    const builder = chain(listingRow({ is_listed: false, terms: "Sold in March" }));
    serve(builder);

    await upsertAssetListing({
      workspaceId: "22222222-2222-4222-8222-222222222222",
      assetId: "44444444-4444-4444-8444-444444444444",
      mode: "sale",
      price: 17000,
      currency: "USD",
      terms: "Sold in March",
      isListed: false,
    });

    expect(builder.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "sale", is_listed: false, terms: "Sold in March" }),
      { onConflict: "asset_id,mode" },
    );
  });

  it("throws a mapped error when the price is rejected", async () => {
    serve(chain(null, { message: "new row violates check constraint" }));

    await expect(
      upsertAssetListing({
        workspaceId: "22222222-2222-4222-8222-222222222222",
        assetId: "44444444-4444-4444-8444-444444444444",
        mode: "sale",
        price: -1,
        currency: "USD",
      }),
    ).rejects.toThrow("Failed to save asset listing: new row violates check constraint");
  });
});

describe("removeAssetListing", () => {
  it("deletes the listed row by id", async () => {
    const builder = chain(null);
    serve(builder);

    await removeAssetListing("33333333-3333-4333-8333-333333333333");

    expect(fromMock).toHaveBeenCalledWith("asset_listings");
    expect(builder.delete).toHaveBeenCalledTimes(1);
    expect(builder.eq).toHaveBeenCalledWith("id", "33333333-3333-4333-8333-333333333333");
    expect(builder.select).not.toHaveBeenCalled();
  });

  it("throws a mapped error when the delete is refused", async () => {
    serve(chain(null, { message: "permission denied for table asset_listings" }));

    await expect(removeAssetListing("33333333-3333-4333-8333-333333333333")).rejects.toThrow(
      "Failed to remove asset listing: permission denied for table asset_listings",
    );
  });
});
