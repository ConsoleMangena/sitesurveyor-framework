import { useState, type FormEvent } from "react";
import { Loader2, Tag } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DialogTemplate } from "@/components/templates/DialogTemplate.tsx";
import {
  upsertAssetListing,
  type AssetListingKind,
  type AssetListingRow,
} from "../../lib/repositories/findDirectory.ts";

/**
 * Currencies the offer form knows by name. A workspace that prices in anything
 * else still gets its own currency as the default — the list only saves typing
 * for the common ones.
 */
const CURRENCIES = ["USD", "ZAR", "EUR", "GBP"];

const LISTING_MODES: { value: AssetListingKind; label: string }[] = [
  { value: "hire", label: "For hire" },
  { value: "sale", label: "For sale" },
];

interface AssetListingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  assetId: string;
  assetName: string;
  /** The asset's existing listing when this updates one, null for a first offer. */
  listing: AssetListingRow | null;
  /** The workspace's own currency, or USD when it has none configured. */
  defaultCurrency: string;
  onSaved: (listing: AssetListingRow) => void;
}

/**
 * The offer form behind "Offer for hire or sale" on an asset.
 *
 * Every field starts from the asset's existing listing rather than from an
 * effect, so the caller mounts this with the listing it means to edit and the
 * form never shows one asset's price under another asset's name.
 */
export function AssetListingDialog({
  open,
  onOpenChange,
  workspaceId,
  assetId,
  assetName,
  listing,
  defaultCurrency,
  onSaved,
}: AssetListingDialogProps) {
  const [mode, setMode] = useState<AssetListingKind>(listing?.mode ?? "hire");
  const [price, setPrice] = useState(listing ? String(listing.price) : "");
  const [currency, setCurrency] = useState(listing?.currency ?? defaultCurrency);
  const [terms, setTerms] = useState(listing?.terms ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currencyOptions = CURRENCIES.includes(defaultCurrency)
    ? CURRENCIES
    : [defaultCurrency, ...CURRENCIES];

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const amount = Number.parseFloat(price);
    if (!Number.isFinite(amount) || amount < 0) {
      setError("Enter a price of 0 or more.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await upsertAssetListing({
        workspaceId,
        assetId,
        mode,
        price: amount,
        currency,
        terms: terms.trim() || null,
        isListed: true,
      });
      onSaved(saved);
      onOpenChange(false);
    } catch (err: unknown) {
      // The form stays open with the owner's figures in it, so a failed save
      // costs a retry rather than the whole offer.
      setError(err instanceof Error ? err.message : "Failed to save the listing.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogTemplate
      open={open}
      onOpenChange={onOpenChange}
      kicker="Find"
      icon={<Tag size={16} />}
      title={listing ? "Update the listing" : "Offer for hire or sale"}
      description={`${assetName} will be listed in Find, where any signed-in account can see it.`}
      size="md"
      footerNote="You can take the listing down from this page at any time."
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="asset-listing-form"
            className="gap-2"
            disabled={saving || !price.trim()}
          >
            {saving ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Tag size={14} />
            )}
            {listing ? "Update listing" : "Publish listing"}
          </Button>
        </>
      }
    >
      <form
        id="asset-listing-form"
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-4"
      >
        <div className="space-y-1.5">
          <Label>Offer the asset</Label>
          <div className="flex flex-wrap gap-2">
            {LISTING_MODES.map((option) => (
              <Button
                key={option.value}
                type="button"
                size="sm"
                variant={mode === option.value ? "default" : "outline"}
                aria-pressed={mode === option.value}
                onClick={() => setMode(option.value)}
                disabled={saving}
              >
                {option.label}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Hire sets a rate for use of the instrument; sale sets an asking price
            for the asset itself.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="listing-price">
              {mode === "hire" ? "Rate" : "Asking price"}{" "}
              <span className="text-destructive">*</span>
            </Label>
            <Input
              id="listing-price"
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              placeholder="0.00"
              disabled={saving}
              autoFocus
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="listing-currency">Currency</Label>
            <Select value={currency} onValueChange={setCurrency} disabled={saving}>
              <SelectTrigger id="listing-currency">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {currencyOptions.map((code) => (
                  <SelectItem key={code} value={code}>
                    {code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="listing-terms">Terms</Label>
          <Textarea
            id="listing-terms"
            rows={3}
            value={terms}
            onChange={(e) => setTerms(e.target.value)}
            placeholder="What the rate covers, minimum hire period, deposit, collection point, condition..."
            maxLength={600}
            disabled={saving}
          />
          <p className="text-xs text-muted-foreground">
            Optional — shown alongside the price in Find.
          </p>
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[13px] text-destructive"
          >
            {error}
          </p>
        )}
      </form>
    </DialogTemplate>
  );
}
