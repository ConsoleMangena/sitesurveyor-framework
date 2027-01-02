import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import FindPage from "./FindPage.tsx";
import {
  listAssetListings,
  listListedProfessionals,
  type AssetListingRow,
  type AssetListingResult,
  type ListedProfessionalRow,
} from "../../lib/repositories/findDirectory.ts";

/**
 * The directory is two reads and no workspace, so the repository module is the
 * only thing these tests stand in for. Both loaders are replaced wholesale:
 * what is under test is what the page asks for and what it draws from the
 * answer, not the SQL behind either.
 */
vi.mock("../../lib/repositories/findDirectory.ts", () => ({
  listListedProfessionals: vi.fn(),
  listAssetListings: vi.fn(),
}));

/**
 * The page resolves photographs through the storage layer, which needs a
 * client. Nothing here is meant to reach Supabase, so `getPublicUrl` is given a
 * deterministic origin. The profiles below carry no photograph and render
 * initials; the listing does not render its photos either, only counts them.
 */
vi.mock("../../lib/supabase/client.ts", () => ({
  supabase: {
    storage: {
      from: () => ({
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://media.test/${path}` } }),
      }),
    },
  },
}));

const BASE_PROFESSIONAL: ListedProfessionalRow = {
  id: "professional-1",
  name: "Naledi Mokoena",
  title: "Geodetic surveyor",
  discipline: "Geomatics",
  experience: "12 years",
  availability: "Available from March",
  bio: null,
  certifications: null,
  languages: ["English", "Shona"],
  location: "Harare, Zimbabwe",
  city: "Harare",
  country: "Zimbabwe",
  is_remote: false,
  is_verified: true,
  avatar_path: null,
  banner_path: null,
  currency: "USD",
  rate: 45,
  rate_per: "hour",
  rating: 4.8,
  reviews: 12,
  skills: ["GNSS", "Boundary retracement", "Topographic survey"],
  travel_radius_km: 40,
  listed_at: "2027-01-04T09:00:00.000Z",
  created_at: "2026-11-02T09:00:00.000Z",
};

function professional(overrides: Partial<ListedProfessionalRow>): ListedProfessionalRow {
  return { ...BASE_PROFESSIONAL, ...overrides };
}

const BASE_LISTING: AssetListingRow = {
  id: "listing-1",
  workspace_id: "workspace-2",
  asset_id: "asset-1",
  mode: "hire",
  price: 320,
  currency: "GBP",
  terms: "Minimum two weeks, collection in Harare.",
  is_listed: true,
  created_by: null,
  created_at: "2027-01-02T09:00:00.000Z",
  updated_at: "2027-01-02T09:00:00.000Z",
};

const TOTAL_STATION: AssetListingResult = {
  listing: BASE_LISTING,
  asset: {
    id: "asset-1",
    name: "Leica TS16 total station",
    kind: "instrument",
    make: "Leica",
    model: "TS16",
    category: "Total station",
    photos: ["one.jpg", "two.jpg"],
    current_value: 12000,
    serial_number: "LC-2231",
  },
};

const GNSS_RECEIVER: AssetListingResult = {
  listing: { ...BASE_LISTING, id: "listing-2", asset_id: "asset-2", mode: "sale", price: 1850 },
  asset: {
    id: "asset-2",
    name: "Trimble R12 receiver",
    kind: "instrument",
    make: "Trimble",
    model: "R12",
    category: "GNSS receiver",
    photos: [],
    current_value: 9500,
    serial_number: null,
  },
};

/**
 * The formatters the page uses, so an assertion cannot be right about a figure
 * the page renders in a different currency or locale.
 */
const pounds = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
const dollars = new Intl.NumberFormat("en-GB", { style: "currency", currency: "USD" });

function renderFind() {
  return render(
    <MemoryRouter initialEntries={["/find"]}>
      <FindPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listListedProfessionals).mockResolvedValue([
    BASE_PROFESSIONAL,
    professional({
      id: "professional-2",
      name: "Tomás Almeida",
      title: "Land surveyor",
      discipline: "Surveying",
      city: "Porto",
      country: "Portugal",
      location: "Porto, Portugal",
      is_remote: true,
      is_verified: false,
      rating: null,
      reviews: null,
      skills: ["Cadastral survey"],
      travel_radius_km: null,
      currency: "EUR",
      rate: 38,
    }),
    professional({
      id: "professional-3",
      name: "Rudo Chikomo",
      title: "GIS analyst",
      discipline: "Geographic information systems",
      is_remote: true,
      is_verified: false,
      rating: 4.2,
      reviews: 1,
      skills: null,
      travel_radius_km: null,
    }),
  ]);
  vi.mocked(listAssetListings).mockResolvedValue([TOTAL_STATION, GNSS_RECEIVER]);
});

describe("find page", () => {
  it("renders a card for every professional the directory returns", async () => {
    renderFind();

    const region = await screen.findByRole("region", {
      name: "Surveyors and geomaticians",
    });
    const card = await within(region).findByRole("article", { name: "Naledi Mokoena" });

    expect(within(card).getByText("Geodetic surveyor")).toBeInTheDocument();
    expect(within(card).getByText("Geomatics")).toBeInTheDocument();
    expect(within(card).getByText("Verified")).toBeInTheDocument();
    expect(card).toHaveTextContent("Harare, Zimbabwe");
    expect(card).toHaveTextContent("Travels up to 40 km");
    expect(card).toHaveTextContent("Available from March");
    expect(card).toHaveTextContent("Boundary retracement");
    expect(within(card).getByText("4.8")).toBeInTheDocument();
    expect(within(card).getByText("12 reviews")).toBeInTheDocument();

    // The rate is formatted with its own currency, then its period.
    expect(within(card).getByText(dollars.format(45))).toBeInTheDocument();
    expect(card).toHaveTextContent("/ hour");

    // Remote is stated on the profile that claims it, and only there.
    const remote = within(region).getByRole("article", { name: "Tomás Almeida" });
    expect(remote).toHaveTextContent("Porto, Portugal · Remote");

    // The count is announced, not only drawn.
    expect(within(region).getByRole("status")).toHaveTextContent("3 profiles");
  });

  it("asks the loader for the query the reader types", async () => {
    renderFind();

    const search = await screen.findByLabelText("Search practitioners");
    fireEvent.change(search, { target: { value: "geomatician" } });

    // The field is debounced, so the assertion waits for the request rather
    // than for the keystroke that started it.
    await waitFor(() =>
      expect(listListedProfessionals).toHaveBeenCalledWith(
        expect.objectContaining({ query: "geomatician" }),
      ),
    );
  });

  it("applies the remote-only and discipline filters", async () => {
    renderFind();

    fireEvent.click(await screen.findByLabelText("Remote only"));

    await waitFor(() =>
      expect(listListedProfessionals).toHaveBeenCalledWith(
        expect.objectContaining({ remoteOnly: true }),
      ),
    );

    fireEvent.change(screen.getByLabelText("Discipline"), {
      target: { value: "Geographic information systems" },
    });

    await waitFor(() =>
      expect(listListedProfessionals).toHaveBeenCalledWith(
        expect.objectContaining({
          remoteOnly: true,
          discipline: "Geographic information systems",
        }),
      ),
    );

    // The options are the disciplines the directory holds, not a list the page
    // keeps and drifts from.
    const discipline = screen.getByLabelText("Discipline");
    expect(within(discipline).getByRole("option", { name: "Surveying" })).toBeInTheDocument();
    expect(within(discipline).queryByRole("option", { name: "Hydrology" })).toBeNull();
  });

  it("states a maximum rate as a per-currency comparison once two currencies are listed", async () => {
    renderFind();

    // USD (the base profile) and EUR (the Porto one) are both in the list, so
    // the ceiling has to say what it does not do: convert.
    const note = await screen.findByText(/A maximum is compared with each quote/);
    expect(note).toHaveTextContent("EUR and USD");
    expect(note).toHaveTextContent("nothing is converted");
  });

  it("shows a distinct empty state for each section", async () => {
    vi.mocked(listListedProfessionals).mockResolvedValue([]);
    vi.mocked(listAssetListings).mockResolvedValue([]);

    renderFind();

    expect(await screen.findByText("No one has listed a profile yet.")).toBeInTheDocument();
    expect(screen.getByText("Nothing is on offer yet.")).toBeInTheDocument();

    // Nothing on this page offers to publish, register or sign in: the reader
    // is already inside, and publishing happens in their workspace.
    expect(screen.queryByRole("button", { name: /publish|create account|sign in/i })).toBeNull();
  });

  it("shows a retry that refetches when the directory fails", async () => {
    vi.mocked(listListedProfessionals).mockRejectedValue(
      new Error("Failed to list listed professionals: permission denied"),
    );

    renderFind();

    const retry = await screen.findByRole("button", {
      name: "Retry loading the professional directory",
    });
    expect(screen.getByText(/permission denied/)).toBeInTheDocument();
    expect(listListedProfessionals).toHaveBeenCalledTimes(1);

    // The retry is the same request again, and this time the answer is drawn.
    vi.mocked(listListedProfessionals).mockResolvedValue([BASE_PROFESSIONAL]);
    fireEvent.click(retry);

    await waitFor(() => expect(listListedProfessionals).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("heading", { level: 3, name: "Naledi Mokoena" })).toBeInTheDocument();
  });

  it("badges each asset with its mode and states its price and terms", async () => {
    renderFind();

    const forHire = await screen.findByRole("article", {
      name: "Leica TS16 total station",
    });
    expect(within(forHire).getByText("Hire")).toBeInTheDocument();
    expect(within(forHire).getByText("Leica TS16")).toBeInTheDocument();
    expect(within(forHire).getByText("Instrument · Total station")).toBeInTheDocument();
    expect(within(forHire).getByText(pounds.format(320))).toBeInTheDocument();
    expect(
      within(forHire).getByText("Minimum two weeks, collection in Harare."),
    ).toBeInTheDocument();
    expect(within(forHire).getByText("2 photos")).toBeInTheDocument();

    const forSale = screen.getByRole("article", { name: "Trimble R12 receiver" });
    expect(within(forSale).getByText("Sale")).toBeInTheDocument();
    expect(within(forSale).getByText(pounds.format(1850))).toBeInTheDocument();
    expect(within(forSale).getByText("No photos")).toBeInTheDocument();
  });
});
