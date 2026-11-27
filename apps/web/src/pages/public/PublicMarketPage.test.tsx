import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MarketData } from "../../components/market/marketFeed.ts";
import PublicMarketPage from "./PublicMarketPage.tsx";

const mocks = vi.hoisted(() => ({
  user: null as { name: string; workspaceId: string } | null,
  fetchMarketData: vi.fn(),
  getSavedMarketSearch: vi.fn(),
  saveMarketSearch: vi.fn(),
  removeMarketSearch: vi.fn(),
  solanaOptions: [] as Array<{ enabled?: boolean } | undefined>,
}));

vi.mock("../../lib/auth/auth-store.ts", () => ({
  useAuthStore: (selector: (state: { user: typeof mocks.user }) => unknown) =>
    selector({ user: mocks.user }),
}));
vi.mock("../../lib/auth/session.ts", () => ({ signOut: vi.fn() }));
vi.mock("../../hooks/usePublicMeta.ts", () => ({ usePublicMeta: vi.fn() }));
vi.mock("../../components/shared/PublicHeader.tsx", () => ({
  PublicHeader: ({ actions, account }: { actions?: ReactNode; account?: ReactNode }) => (
    <header>{actions}{account}</header>
  ),
}));
vi.mock("../../components/account-menu.tsx", () => ({
  AccountMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AccountMenuAvatar: () => null,
  AccountMenuItem: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../../features/web3/components/Web3MarketTerminal.tsx", () => ({
  Web3MarketTerminal: () => <div data-testid="web3-terminal" />,
}));
vi.mock("../../features/web3/hooks/useSolanaMarketFeed.ts", () => ({
  useSolanaMarketFeed: (options?: { enabled?: boolean }) => {
    mocks.solanaOptions.push(options);
    return {
      snapshot: {
        price: 140,
        change24h: 1,
        marketCap: 1,
        volume24h: 1,
        tvl: 1,
        epoch: 1,
        slot: 1,
        blockHeight: 1,
        updatedAt: 1,
      },
      loading: false,
      error: null,
      refresh: vi.fn(),
    };
  },
}));
vi.mock("../../components/market/marketFeed.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../components/market/marketFeed.ts")>();
  return {
    ...actual,
    fetchMarketData: mocks.fetchMarketData,
  };
});
vi.mock("../../components/market/PublicMarketGlobe.tsx", () => ({
  default: ({ dots, matchKeys }: { dots: Array<{ name: string }> | null; matchKeys: Set<string> | null }) => (
    <div
      data-testid="market-globe"
      data-dots={JSON.stringify(dots?.map((dot) => dot.name) ?? [])}
      data-matches={JSON.stringify(matchKeys ? [...matchKeys] : null)}
    />
  ),
}));
vi.mock("../../components/market/MarketResultGrid.tsx", () => ({
  default: ({ items }: { items: Array<{ kind: string; id: string; title: string }> }) => (
    <ul>
      {items.map((item) => (
        <li key={`${item.kind}:${item.id}`}>
          <button type="button">{item.title}</button>
        </li>
      ))}
    </ul>
  ),
  MarketResultsSkeleton: () => <div role="status">Loading marketplace results…</div>,
}));
vi.mock("../../components/market/MarketDetailDialog.tsx", () => ({ MarketDetailDialog: () => null }));
vi.mock("../../components/market/MarketCartSheet.tsx", () => ({ MarketCartSheet: () => null }));
vi.mock("../../components/shared/NearbyPrompt.tsx", () => ({ NearbyPrompt: () => null }));
vi.mock("../../components/shared/PublicFooter.tsx", () => ({ PublicFooter: () => null }));
vi.mock("../../lib/geo/useDeviceLocation.ts", () => ({
  useDeviceLocation: () => ({
    location: null,
    status: "idle",
    error: null,
    fromCache: false,
    isStale: false,
    locate: vi.fn(),
    clear: vi.fn(),
  }),
}));
vi.mock("../../lib/repositories/marketPreferences.ts", () => ({
  getSavedMarketSearch: mocks.getSavedMarketSearch,
  saveMarketSearch: mocks.saveMarketSearch,
  removeMarketSearch: mocks.removeMarketSearch,
}));

const marketData = {
  listings: [
    {
      id: "gnss",
      name: "GNSS Receiver",
      price: 4200,
      currency: "USD",
      location: "Nairobi, Kenya",
      country: "Kenya",
      created_at: "2026-11-20T00:00:00.000Z",
      photos: [],
      saves: 3,
      seller: "Survey Supplies",
      description: "RTK receiver",
      category: "instrument",
      type: "GNSS",
      condition: "New",
      listing_type: "sale",
      is_remote: false,
      negotiable: false,
      latitude: -1.29,
      longitude: 36.82,
      is_verified: true,
    },
    {
      id: "level",
      name: "Automatic Level",
      price: 900,
      currency: "USD",
      location: "Harare, Zimbabwe",
      country: "Zimbabwe",
      created_at: "2026-11-19T00:00:00.000Z",
      photos: [],
      saves: 1,
      seller: "Field Tools",
      description: "Precision level",
      category: "instrument",
      type: "Level",
      condition: "New",
      listing_type: "sale",
      is_remote: false,
      negotiable: false,
      latitude: -17.82,
      longitude: 31.05,
      is_verified: false,
    },
  ],
  professionals: [],
  jobs: [],
  firms: [],
  events: [],
} as unknown as MarketData;

type TestObserver = {
  callback: IntersectionObserverCallback;
  node: Element | null;
  observe: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
};

const observers: TestObserver[] = [];

class TestIntersectionObserver {
  callback: IntersectionObserverCallback;
  node: Element | null = null;
  observe = vi.fn((node: Element) => { this.node = node; });
  unobserve = vi.fn();
  disconnect = vi.fn();
  takeRecords = vi.fn(() => []);

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    observers.push(this);
  }
}

function reveal(observer: TestObserver) {
  act(() => {
    observer.callback(
      [{ isIntersecting: true, target: observer.node } as IntersectionObserverEntry],
      observer as unknown as IntersectionObserver,
    );
  });
}

function renderMarket() {
  return render(
    <MemoryRouter>
      <PublicMarketPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  observers.length = 0;
  mocks.user = null;
  mocks.solanaOptions.length = 0;
  mocks.fetchMarketData.mockReset().mockResolvedValue(marketData);
  mocks.getSavedMarketSearch.mockReset().mockResolvedValue(null);
  mocks.saveMarketSearch.mockReset();
  mocks.removeMarketSearch.mockReset();
  window.localStorage.clear();
  vi.stubGlobal("IntersectionObserver", TestIntersectionObserver);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PublicMarketPage", () => {
  it("keeps results before the map on mobile and retains the desktop split", async () => {
    renderMarket();
    await screen.findByText("GNSS Receiver");

    const results = screen.getByTestId("market-results");
    const map = screen.getByTestId("market-map");
    expect(results.compareDocumentPosition(map) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(map.className).not.toContain("order-first");
    expect(map.parentElement?.className).toContain("xl:grid-cols-[minmax(0,1fr)_340px]");
  });

  it("uses one submitted search and keeps registry and map filters synchronized", async () => {
    mocks.user = { name: "Amina", workspaceId: "workspace-1" };
    renderMarket();
    await screen.findByText("GNSS Receiver");
    await waitFor(() => expect(mocks.getSavedMarketSearch).toHaveBeenCalledTimes(1));

    expect(screen.getAllByRole("searchbox")).toHaveLength(1);
    expect(screen.queryByTestId("market-globe")).toBeNull();
    // The web3 terminal sits at the top of the page and is never folded, so the
    // Solana feed is enabled from the first render.
    expect(mocks.solanaOptions.at(-1)).toEqual({ enabled: true });

    reveal(observers[0]);
    reveal(observers[1]);
    await screen.findByTestId("market-globe");
    expect(mocks.solanaOptions.at(-1)).toEqual({ enabled: true });

    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "Search the marketplace" }), "GNSS");
    expect(screen.getByText("2 results")).toBeInTheDocument();
    expect(mocks.getSavedMarketSearch).toHaveBeenCalledTimes(1);
    expect(mocks.fetchMarketData).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mocks.getSavedMarketSearch).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/1 result/)).toBeInTheDocument();
    expect(screen.queryByText("Automatic Level")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-globe")).toHaveAttribute("data-dots", JSON.stringify(["GNSS Receiver"]));
    expect(screen.getByTestId("market-globe")).toHaveAttribute("data-matches", JSON.stringify(["listing:gnss"]));
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
    expect(mocks.fetchMarketData).toHaveBeenCalledTimes(1);
  });

  it("replaces backend details with safe recovery copy and retries", async () => {
    mocks.fetchMarketData.mockRejectedValueOnce({
      code: "PGRST205",
      message: "Could not find the public_market_listings table in the schema cache",
    });
    renderMarket();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The marketplace is temporarily unavailable. Please try again in a moment.");
    expect(alert).not.toHaveTextContent(/schema cache|migration|supabase db push|public_market/i);

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("GNSS Receiver");
    expect(mocks.fetchMarketData).toHaveBeenCalledTimes(2);
  });
});
