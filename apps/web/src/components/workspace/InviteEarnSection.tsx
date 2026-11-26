import { useCallback, useState } from "react";
import { Check, Copy, Gift } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import { getMyReferralCode, listMyReferrals } from "../../lib/repositories/profiles.ts";

/**
 * "Invite & earn": the user's referral link (?ref=<code> on /signup) and what
 * it has earned. The bonus itself is paid server-side when the referred
 * signup's profile lands (migration 20261209000000_referrals.sql).
 */
export default function InviteEarnSection() {
  const [code, setCode] = useState<string | null>(null);
  const [referrals, setReferrals] = useState<{ bonus_credits: number; credited_at: string | null }[]>([]);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const [myCode, rows] = await Promise.all([getMyReferralCode(), listMyReferrals()]);
    setCode(myCode);
    setReferrals(rows);
  }, []);

  useAsyncAction(load, [load]);

  const link = code ? `${window.location.origin}/signup?ref=${encodeURIComponent(code)}` : "";

  const credited = referrals.filter((r) => r.credited_at !== null);
  const creditsEarned = credited.reduce((sum, r) => sum + r.bonus_credits, 0);

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy — select the link and copy it manually.");
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Gift className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">Invite a colleague, earn credits</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Share your link — when someone signs up with it, you both get{" "}
            <strong className="text-foreground">50 credits</strong> (surveys &amp; AI) in your
            workspaces.
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          readOnly
          value={link}
          aria-label="Your referral link"
          className="font-mono text-xs"
          onFocus={(event) => event.target.select()}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 gap-1.5"
          onClick={() => void copy()}
          disabled={!link}
        >
          {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
          {copied ? "Copied" : "Copy link"}
        </Button>
      </div>

      <p className="text-xs tabular-nums text-muted-foreground">
        {credited.length} signup{credited.length === 1 ? "" : "s"} via your code ·{" "}
        <span className="font-medium text-success">{creditsEarned.toLocaleString()} credits earned</span>
      </p>
    </div>
  );
}
