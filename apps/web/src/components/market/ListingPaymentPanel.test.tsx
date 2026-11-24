import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const maybeSingle = vi.hoisted(() => vi.fn());
const sendTokens = vi.hoisted(() => vi.fn());
const createMarketplaceOrder = vi.hoisted(() => vi.fn());
const attachPaymentSignature = vi.hoisted(() => vi.fn());
const cancelPendingOrder = vi.hoisted(() => vi.fn());
const resolveListingPayout = vi.hoisted(() => vi.fn());
const verifyMarketPayment = vi.hoisted(() => vi.fn());
const wallet = vi.hoisted(() => ({
  installed: true,
  isMobile: false,
  connected: true,
  address: "So11111111111111111111111111111111111111112",
  shortAddress: "So11…1112",
  connecting: false,
  connect: vi.fn(),
  openMobile: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock("../../lib/supabase/client.ts", () => ({
  supabase: {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle }) }),
    }),
  },
}));
vi.mock("../../features/phantom/hooks/usePhantomWallet.ts", () => ({
  usePhantomWallet: () => wallet,
}));
vi.mock("../../features/phantom/payments/phantomPay.ts", () => ({ sendTokens }));
vi.mock("../../lib/repositories/marketplaceOrders.ts", () => ({
  createMarketplaceOrder,
  attachPaymentSignature,
  cancelPendingOrder,
  resolveListingPayout,
  verifyMarketPayment,
}));
import { ListingPaymentPanel } from "./ListingPaymentPanel";

const listing = {
  id: "L1",
  name: "Trimble S9 Total Station",
  price: 250,
  currency: "USDC",
  listingType: "hire",
};

beforeEach(() => {
  vi.clearAllMocks();
  resolveListingPayout.mockResolvedValue({
    walletAddress: "So11111111111111111111111111111111111111112",
  });
  wallet.connect.mockResolvedValue(wallet.address);
  sendTokens.mockResolvedValue({ signature: "5sig", walletAddress: wallet.address });
  createMarketplaceOrder.mockResolvedValue({
    id: "order-123456789",
    amount: 250,
    currency: "USDC",
    metadata: {
      listing_currency: "USDC",
      listing_price: 250,
      token: "USDC",
      seller_wallet_address: "So11111111111111111111111111111111111111112",
      payer_wallet_address: wallet.address,
    },
  });
  attachPaymentSignature.mockResolvedValue(undefined);
  cancelPendingOrder.mockResolvedValue(undefined);
  verifyMarketPayment.mockResolvedValue({ verified: true, status: "completed" });
  wallet.installed = true;
});

describe("ListingPaymentPanel", () => {
  it("shows the seller wallet and the amount before anything is signed", async () => {
    render(<ListingPaymentPanel listing={listing} buyerWorkspaceId="ws-buyer" />);

    const code = await screen.findByText("So11111111111111111111111111111111111111112");
    expect(code).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Pay 250 USDC/ })).toBeEnabled();
    expect(screen.queryByRole("combobox", { name: "Token" })).not.toBeInTheDocument();
    expect(sendTokens).not.toHaveBeenCalled();
  });

  it("derives the payment token from a SOL listing", async () => {
    render(<ListingPaymentPanel listing={{ ...listing, currency: "SOL" }} buyerWorkspaceId="ws-buyer" />);

    const button = await screen.findByRole("button", { name: /Pay 250 SOL/ });
    expect(button).toBeEnabled();
    expect(screen.queryByRole("combobox", { name: "Token" })).not.toBeInTheDocument();
  });

  it("blocks unsupported listing currencies before creating an order", async () => {
    render(<ListingPaymentPanel listing={{ ...listing, currency: "USD" }} buyerWorkspaceId="ws-buyer" />);

    expect(screen.getByRole("button", { name: "Checkout unavailable" })).toBeDisabled();
    expect(screen.getByText(/not priced in SOL or USDC/)).toBeInTheDocument();
    expect(resolveListingPayout).not.toHaveBeenCalled();
    expect(createMarketplaceOrder).not.toHaveBeenCalled();
    expect(sendTokens).not.toHaveBeenCalled();
  });

  it("blocks payment when the seller has no wallet", async () => {
    resolveListingPayout.mockResolvedValue({ walletAddress: null });
    render(<ListingPaymentPanel listing={listing} buyerWorkspaceId="ws-buyer" />);

    await screen.findByText("The seller has not added a Solana wallet to this listing.");
    expect(screen.getByRole("button", { name: /Pay 250 USDC/ })).toBeDisabled();
  });

  it("blocks payment when Phantom is not installed", async () => {
    wallet.installed = false;
    render(<ListingPaymentPanel listing={listing} buyerWorkspaceId="ws-buyer" />);

    await screen.findByText(/Phantom wallet is not installed/);
    expect(screen.getByRole("button", { name: /Pay 250 USDC/ })).toBeDisabled();
  });

  it("rejects a malformed seller address instead of attempting a transfer", async () => {
    resolveListingPayout.mockResolvedValue({
      walletAddress: "definitely-not-a-key",
    });
    render(<ListingPaymentPanel listing={listing} buyerWorkspaceId="ws-buyer" />);

    const button = await screen.findByRole("button", { name: /Pay 250 USDC/ });
    fireEvent.click(button);

    await screen.findByText("The seller wallet address on this listing is invalid.");
    expect(sendTokens).not.toHaveBeenCalled();
  });

  it("records the order before signing, then attaches the signature and asks the server to confirm", async () => {
    const onPaid = vi.fn();
    render(<ListingPaymentPanel listing={listing} buyerWorkspaceId="ws-buyer" onPaid={onPaid} />);

    fireEvent.click(await screen.findByRole("button", { name: /Pay 250 USDC/ }));

    await screen.findByText("Payment confirmed on chain.");
    expect(wallet.connect).toHaveBeenCalledBefore(createMarketplaceOrder);
    expect(createMarketplaceOrder).toHaveBeenCalledWith({
      listingId: "L1",
      buyerWorkspaceId: "ws-buyer",
      currency: "USDC",
      payerWalletAddress: wallet.address,
    });
    // Seller, amount, status and destination are not supplied by the browser.
    expect(createMarketplaceOrder.mock.invocationCallOrder[0]).toBeLessThan(
      sendTokens.mock.invocationCallOrder[0],
    );
    expect(createMarketplaceOrder.mock.calls[0][0]).not.toHaveProperty("listing_workspace_id");
    expect(createMarketplaceOrder.mock.calls[0][0]).not.toHaveProperty("metadata");

    expect(sendTokens).toHaveBeenCalledWith({
      token: "USDC",
      recipient: "So11111111111111111111111111111111111111112",
      amount: 250,
    });
    expect(attachPaymentSignature).toHaveBeenCalledWith("order-123456789", "5sig");
    expect(verifyMarketPayment).toHaveBeenCalledWith("order-123456789");
    expect(onPaid).toHaveBeenCalledWith("order-123456789");
    expect(
      screen.getByRole("link", { name: "View transaction on Solana Explorer" }),
    ).toHaveAttribute("href", expect.stringContaining("/tx/5sig"));
  });

  it("cancels an order whose returned denomination or amount differs from the listing", async () => {
    createMarketplaceOrder.mockResolvedValue({
      id: "order-123456789",
      amount: 1,
      currency: "SOL",
      metadata: {
        seller_wallet_address: "So11111111111111111111111111111111111111112",
      },
    });
    render(<ListingPaymentPanel listing={listing} buyerWorkspaceId="ws-buyer" />);

    fireEvent.click(await screen.findByRole("button", { name: /Pay 250 USDC/ }));

    await screen.findByText(/no valid Solana payment intent/);
    expect(cancelPendingOrder).toHaveBeenCalledWith("order-123456789");
    expect(sendTokens).not.toHaveBeenCalled();
  });

  it("keeps the payment honest when the verifier has not confirmed it yet", async () => {
    const onPaid = vi.fn();
    verifyMarketPayment.mockResolvedValue({
      verified: false,
      reason: "The transaction is not confirmed yet. Try again shortly.",
    });
    render(<ListingPaymentPanel listing={listing} buyerWorkspaceId="ws-buyer" onPaid={onPaid} />);

    fireEvent.click(await screen.findByRole("button", { name: /Pay 250 USDC/ }));

    await screen.findByText("Payment sent. We are still confirming it on chain.");
    expect(
      screen.getByText("The transaction is not confirmed yet. Try again shortly."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Payment confirmed on chain.")).toBeNull();
    expect(onPaid).not.toHaveBeenCalled();
  });

  it("cancels the pending order when the wallet declines, and never sends", async () => {
    sendTokens.mockRejectedValue(new Error("User rejected the transaction."));
    render(<ListingPaymentPanel listing={listing} buyerWorkspaceId="ws-buyer" />);

    fireEvent.click(await screen.findByRole("button", { name: /Pay 250 USDC/ }));

    await waitFor(() =>
      expect(screen.getByText("User rejected the transaction.")).toBeInTheDocument(),
    );
    expect(cancelPendingOrder).toHaveBeenCalledWith("order-123456789");
    expect(attachPaymentSignature).not.toHaveBeenCalled();
    expect(verifyMarketPayment).not.toHaveBeenCalled();
  });

  it("sends nothing at all when the order cannot be recorded", async () => {
    createMarketplaceOrder.mockRejectedValue(new Error("Failed to record marketplace order: denied"));
    render(<ListingPaymentPanel listing={listing} buyerWorkspaceId="ws-buyer" />);

    fireEvent.click(await screen.findByRole("button", { name: /Pay 250 USDC/ }));

    await screen.findByText(/Failed to record marketplace order/);
    expect(sendTokens).not.toHaveBeenCalled();
  });
});
