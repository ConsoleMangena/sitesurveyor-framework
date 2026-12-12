import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import PrepaidBalanceSection from "./PrepaidBalanceSection.tsx";
import {
  getPesepayWallet,
  initiateWalletDeposit,
  listPesepayTransactions,
  verifyWalletDeposit,
} from "../../lib/repositories/pesepay.ts";
import type { PesepayTransactionRow, PesepayWalletRow } from "../../lib/repositories/pesepay.ts";

// The section now lives on the Billing page's methods tab, so its behaviour is
// tested here rather than through the settings page it used to sit in.
vi.mock("../../lib/repositories/pesepay.ts", () => ({
  getPesepayWallet: vi.fn(),
  initiateWalletDeposit: vi.fn(),
  listPesepayTransactions: vi.fn(),
  verifyWalletDeposit: vi.fn(),
}));

const initialWallet: PesepayWalletRow = {
  id: "wallet-1",
  workspace_id: "workspace-1",
  user_id: "user-1",
  currency_code: "USD",
  balance: 20,
  created_at: "2026-10-31T09:00:00Z",
  updated_at: "2026-10-31T09:00:00Z",
};

const fundedWallet: PesepayWalletRow = { ...initialWallet, balance: 145 };

const depositTransaction: PesepayTransactionRow = {
  id: "deposit-1",
  wallet_id: "wallet-1",
  workspace_id: "workspace-1",
  user_id: "user-1",
  kind: "deposit",
  amount: 125,
  currency_code: "USD",
  status: "completed",
  description: "Prepaid balance deposit",
  pesepay_reference: "PESE-DEPOSIT",
  refund_reason: null,
  refunded_at: null,
  refunded_by: null,
  related_id: null,
  package_id: null,
  credit_amount: null,
  storage_mb: null,
  duration_days: null,
  estimated_infrastructure_cost: 0,
  estimated_payment_fee: 0,
  provider_status: "SUCCESS",
  created_at: "2026-10-31T10:00:00Z",
  completed_at: "2026-10-31T10:02:00Z",
};

function renderSection(entry = "/") {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <PrepaidBalanceSection workspaceId="workspace-1" />
    </MemoryRouter>,
  );
}

async function enabledButton(name: string | RegExp) {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

describe("PrepaidBalanceSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getPesepayWallet).mockResolvedValue(initialWallet);
    vi.mocked(listPesepayTransactions).mockResolvedValue([]);
    vi.mocked(verifyWalletDeposit).mockResolvedValue({ status: "pending" });
  });

  it("opens a deposit checkout for the entered amount", async () => {
    vi.mocked(initiateWalletDeposit).mockImplementation(() => new Promise(() => {}));
    renderSection();

    expect(await screen.findByText("$20.00")).toBeInTheDocument();

    const input = await screen.findByLabelText("Add money");
    await userEvent.clear(input);
    await userEvent.type(input, "125");
    await userEvent.click(await enabledButton("Add funds by card"));

    expect(initiateWalletDeposit).toHaveBeenCalledWith({ amount: 125, workspaceId: "workspace-1" });
    expect(screen.getByRole("button", { name: "Opening…" })).toBeDisabled();
  });

  it("confirms a returning deposit and shows it in the transaction history", async () => {
    vi.mocked(verifyWalletDeposit).mockResolvedValue({ status: "completed" });
    vi.mocked(getPesepayWallet).mockResolvedValue(fundedWallet);
    vi.mocked(listPesepayTransactions).mockResolvedValue([depositTransaction]);
    renderSection("/?pesepay=wallet-return&deposit=deposit-1");

    expect(
      await screen.findByText("Deposit confirmed. Your prepaid balance is ready to use."),
    ).toBeInTheDocument();
    expect(verifyWalletDeposit).toHaveBeenCalledWith({ depositId: "deposit-1", workspaceId: "workspace-1" });
    expect(screen.getByText("$145.00")).toBeInTheDocument();
    expect(screen.getByText("+ $125.00")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
  });

  it("lets a pending deposit be checked again", async () => {
    renderSection("/?pesepay=wallet-return&deposit=deposit-1");

    const checkButton = await enabledButton("Check deposit status");
    expect(
      screen.getByText(
        "This deposit has not been confirmed yet. If you completed payment, check again in a moment.",
      ),
    ).toBeInTheDocument();
    await userEvent.click(checkButton);

    await waitFor(() => expect(verifyWalletDeposit).toHaveBeenCalledTimes(2));
  });
});
