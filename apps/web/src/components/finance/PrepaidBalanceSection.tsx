import { notify } from "../../lib/desktop/notifications.ts";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Loader2, ShieldCheck, Wallet } from "lucide-react";
import { Badge } from "../ui/badge.tsx";
import { Button } from "../ui/button.tsx";
import { Card, CardContent } from "../ui/card.tsx";
import { Input } from "../ui/input.tsx";
import { Label } from "../ui/label.tsx";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../ui/table.tsx";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty.tsx";
import { ResponsiveTable } from "../ui/responsive-table.tsx";
import ErrorNotice from "../errors/ErrorNotice.tsx";
import FieldError from "../errors/FieldError.tsx";
import { DashboardSection } from "../dashboard/DashboardShell.tsx";
import {
  getPesepayWallet,
  initiateWalletDeposit,
  listPesepayTransactions,
  verifyWalletDeposit,
  type PesepayTransactionRow,
  type PesepayWalletRow,
} from "../../lib/repositories/pesepay.ts";

type CheckoutMessage = {
  tone: "success" | "pending" | "error";
  text: string;
} | null;

const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const usdFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

function noticeTone(tone: "success" | "pending" | "error") {
  if (tone === "success") return "success" as const;
  return tone === "error" ? "danger" as const : "info" as const;
}

function walletStatusLabel(status: string) {
  if (status === "completed") return "Completed";
  return status === "failed" ? "Failed" : "Pending";
}

function walletStatusBadge(status: string) {
  if (status === "completed") return "success" as const;
  return status === "failed" ? "destructive" as const : "warning" as const;
}

function transactionKindLabel(kind: string) {
  if (kind === "deposit") return "Deposit";
  return kind === "storage_purchase" ? "Storage" : "Invoice";
}

/**
 * PesePay prepaid balance: shows the workspace USD balance, the card deposit
 * form, returning-deposit verification and the balance transaction history.
 * Rendered on the workspace settings page for every user, platform admins
 * included, so "Add funds" from Billing always lands somewhere useful.
 */
export default function PrepaidBalanceSection({ workspaceId }: { workspaceId: string }) {
  const [searchParams] = useSearchParams();
  const [wallet, setWallet] = useState<PesepayWalletRow | null>(null);
  const [walletTransactions, setWalletTransactions] = useState<PesepayTransactionRow[]>([]);
  const [walletLoaded, setWalletLoaded] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [walletBusy, setWalletBusy] = useState<"deposit" | "verify" | null>(null);
  const [walletMessage, setWalletMessage] = useState<CheckoutMessage>(null);
  const [depositAmount, setDepositAmount] = useState("25");
  const [depositAttempted, setDepositAttempted] = useState(false);
  const [activeDepositId, setActiveDepositId] = useState<string | null>(null);

  const returnedDepositId = searchParams.get("pesepay") === "wallet-return"
    ? searchParams.get("deposit")
    : null;

  const walletLoading = !walletLoaded;

  const loadWallet = useCallback(async () => {
    try {
      const [nextWallet, nextTransactions] = await Promise.all([
        getPesepayWallet(workspaceId),
        listPesepayTransactions(workspaceId),
      ]);
      setWallet(nextWallet);
      setWalletTransactions(nextTransactions);
      setWalletError(null);
    } catch (loadError) {
      setWalletError(loadError instanceof Error ? loadError.message : "Unable to load the prepaid balance.");
    } finally {
      setWalletLoaded(true);
    }
  }, [workspaceId]);

  useEffect(() => {
    void loadWallet();
  }, [loadWallet]);

  const checkDeposit = useCallback(async (depositId: string) => {
    setActiveDepositId(depositId);
    setWalletBusy("verify");
    setWalletMessage({ tone: "pending", text: "Checking your deposit…" });
    try {
      const result = await verifyWalletDeposit({ depositId, workspaceId });
      if (result.status === "completed") {
        setWalletMessage({
          tone: "success",
          text: "Deposit confirmed. Your prepaid balance is ready to use.",
        });
        void notify("Deposit confirmed", "Your SiteSurveyor prepaid balance is ready to use.");
      } else if (result.status === "failed") {
        setWalletMessage({
          tone: "error",
          text: "This deposit could not be confirmed. Start a new deposit, or contact support if you completed payment.",
        });
      } else {
        setWalletMessage({
          tone: "pending",
          text: "This deposit has not been confirmed yet. If you completed payment, check again in a moment.",
        });
      }
      await loadWallet();
    } catch (verificationError) {
      setWalletMessage({
        tone: "error",
        text: verificationError instanceof Error
          ? verificationError.message
          : "Unable to verify the deposit. Check again in a moment.",
      });
    } finally {
      setWalletBusy(null);
    }
  }, [workspaceId, loadWallet]);

  useEffect(() => {
    if (!returnedDepositId) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("pesepay");
    url.searchParams.delete("deposit");
    window.history.replaceState(window.history.state, "", url);
    void checkDeposit(returnedDepositId);
  }, [returnedDepositId, checkDeposit]);

  const depositFunds = async () => {
    setDepositAttempted(true);
    const amount = Number(depositAmount);
    if (!Number.isFinite(amount) || amount < 1 || amount > 10000) {
      return;
    }
    if (Math.abs(amount * 100 - Math.round(amount * 100)) > 0.0001) {
      return;
    }

    setWalletBusy("deposit");
    setWalletMessage(null);
    setActiveDepositId(null);
    try {
      const checkout = await initiateWalletDeposit({ amount, workspaceId });
      window.location.assign(checkout.redirectUrl);
    } catch (depositError) {
      setWalletMessage({
        tone: "error",
        text: depositError instanceof Error ? depositError.message : "Unable to open checkout. Try again.",
      });
      setWalletBusy(null);
    }
  };

  const depositAmountNumber = Number(depositAmount);
  const depositAmountError = !depositAttempted
    ? null
    : !Number.isFinite(depositAmountNumber) ||
        depositAmountNumber < 1 ||
        depositAmountNumber > 10000
      ? "Enter an amount between USD 1 and USD 10,000."
      : Math.abs(depositAmountNumber * 100 - Math.round(depositAmountNumber * 100)) > 0.0001
        ? "Use no more than two decimal places."
        : null;

  return (
    <DashboardSection title="Prepaid balance">
      <Card>
        <CardContent className="space-y-5">
          {walletLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 size={24} className="animate-spin text-muted-foreground" />
              <span className="ml-2 text-muted-foreground">Loading balance…</span>
            </div>
          ) : walletError ? (
            <ErrorNotice
              tone="danger"
              layout="banner"
              title="Unable to load your prepaid balance"
              action={<Button variant="outline" size="sm" onClick={() => void loadWallet()}>Try again</Button>}
            >
              {walletError}
            </ErrorNotice>
          ) : (
            <>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-primary/10">
                    <Wallet size={18} className="text-primary" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">Available for SiteSurveyor payments</p>
                    <p className="text-2xl font-semibold text-foreground">
                      {usdFormatter.format(Number(wallet?.balance ?? 0))}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Personal USD balance for this workspace
                    </p>
                  </div>
                </div>
                <form
                  className="w-full max-w-sm space-y-2 sm:w-auto sm:text-right"
                  noValidate
                  onSubmit={(event) => {
                    event.preventDefault();
                    void depositFunds();
                  }}
                >
                  <Label htmlFor="pesepay-deposit-amount">Add money</Label>
                  <div className="flex gap-2">
                    <Input
                      id="pesepay-deposit-amount"
                      type="number"
                      inputMode="decimal"
                      min="1"
                      max="10000"
                      step="0.01"
                      value={depositAmount}
                      onChange={(event) => setDepositAmount(event.target.value)}
                      disabled={walletBusy !== null}
                      aria-invalid={depositAmountError ? true : undefined}
                      aria-describedby={
                        depositAmountError
                          ? "pesepay-deposit-amount-error pesepay-deposit-help"
                          : "pesepay-deposit-help"
                      }
                    />
                    <Button type="submit" size="sm" className="shrink-0 gap-2" disabled={walletBusy !== null}>
                      {walletBusy === "deposit" && <Loader2 size={14} className="animate-spin" />}
                      {walletBusy === "deposit" ? "Opening…" : "Add funds by card"}
                    </Button>
                  </div>
                  {depositAmountError && (
                    <FieldError id="pesepay-deposit-amount-error" className="sm:justify-end">
                      {depositAmountError}
                    </FieldError>
                  )}
                </form>
              </div>

              <p id="pesepay-deposit-help" className="flex items-start gap-2 text-xs text-muted-foreground">
                <ShieldCheck size={14} className="mt-0.5 shrink-0 text-primary" />
                Deposits are final and can be used only for SiteSurveyor payments. They cannot be withdrawn or refunded.
              </p>

              {walletMessage && (
                <ErrorNotice
                  layout="banner"
                  tone={noticeTone(walletMessage.tone)}
                  title={walletMessage.tone === "success" ? "Deposit confirmed" : walletMessage.tone === "error" ? "Deposit status" : "Deposit pending"}
                  action={activeDepositId && walletMessage.tone !== "success" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={walletBusy === "verify"}
                      onClick={() => {
                        if (activeDepositId) void checkDeposit(activeDepositId);
                      }}
                    >
                      {walletBusy === "verify" ? "Checking…" : "Check deposit status"}
                    </Button>
                  ) : undefined}
                >
                  {walletMessage.text}
                </ErrorNotice>
              )}

              <div className="border-t border-border/70 pt-4">
                <h3 className="text-sm font-semibold text-foreground">Your transactions</h3>
                {walletTransactions.length === 0 ? (
                  <Empty className="gap-4 border border-dashed p-8">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <Wallet />
                      </EmptyMedia>
                      <EmptyTitle className="text-base">
                        No balance transactions yet
                      </EmptyTitle>
                      <EmptyDescription>
                        Deposits and payments made from your balance will appear here.
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <ResponsiveTable records>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Description</TableHead>
                          <TableHead>Date</TableHead>
                          <TableHead>Type</TableHead>
                          <TableHead>Amount</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Reference</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {walletTransactions.map((transaction) => (
                          <TableRow key={transaction.id}>
                            <TableCell data-label="Description">
                              {transaction.description}
                            </TableCell>
                            <TableCell data-label="Date">
                              <time dateTime={transaction.created_at}>
                                {dateFormatter.format(new Date(transaction.created_at))}
                              </time>
                            </TableCell>
                            <TableCell data-label="Type">
                              {transactionKindLabel(transaction.kind)}
                            </TableCell>
                            <TableCell
                              data-label="Amount"
                              className="font-mono tabular-nums"
                            >
                              {transaction.kind === "deposit" ? "+ " : "− "}
                              {usdFormatter.format(Number(transaction.amount))}
                            </TableCell>
                            <TableCell data-label="Status">
                              <Badge variant={walletStatusBadge(transaction.status)}>
                                {walletStatusLabel(transaction.status)}
                              </Badge>
                            </TableCell>
                            <TableCell data-label="Reference">
                              {transaction.pesepay_reference ? (
                                <span className="block max-w-48 truncate font-mono text-xs" title={transaction.pesepay_reference}>
                                  {transaction.pesepay_reference}
                                </span>
                              ) : "—"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </ResponsiveTable>
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </DashboardSection>
  );
}
