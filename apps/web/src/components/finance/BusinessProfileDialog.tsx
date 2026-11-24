import { Building2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageForm } from "@/components/templates/PageForm.tsx";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { BusinessProfile, PaperSize } from "@/lib/businessProfile.ts";

const CURRENCIES = ["USD", "EUR", "GBP", "ZAR", "BWP", "ZMW", "KES", "NGN", "GHS", "INR", "AUD", "CAD"];

interface BusinessProfileDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  profile: BusinessProfile;
  onSave: (profile: BusinessProfile) => void;
}

export function BusinessProfileDialog({
  open,
  onOpenChange,
  profile,
  onSave,
}: BusinessProfileDialogProps) {
  const [draft, setDraft] = useState<BusinessProfile>(profile);

  if (!open) return null;

  const handleSubmit = () => {
    onSave(draft);
    onOpenChange(false);
  };

  return (
    <PageForm
      title={
        <span className="flex items-center gap-2">
          <Building2 size={18} />
          Business Profile
        </span>
      }
      description="These details appear on quotes, invoices and receipts."
      onBack={() => onOpenChange(false)}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSubmit}>Save Profile</Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="bp-name">Business name</Label>
          <Input
            id="bp-name"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder="e.g. Acme Surveying"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="bp-address">Address</Label>
          <Textarea
            id="bp-address"
            rows={2}
            value={draft.address}
            onChange={(e) => setDraft({ ...draft, address: e.target.value })}
            placeholder="Street, City, Country"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="bp-tax">Tax number</Label>
            <Input
              id="bp-tax"
              value={draft.taxNumber}
              onChange={(e) => setDraft({ ...draft, taxNumber: e.target.value })}
              placeholder="Tax/VAT number"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bp-phone">Phone</Label>
            <Input
              id="bp-phone"
              value={draft.phone}
              onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
              placeholder="+..."
            />
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="bp-email">Email</Label>
            <Input
              id="bp-email"
              type="email"
              value={draft.email}
              onChange={(e) => setDraft({ ...draft, email: e.target.value })}
              placeholder="billing@example.com"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bp-website">Website</Label>
            <Input
              id="bp-website"
              value={draft.website}
              onChange={(e) => setDraft({ ...draft, website: e.target.value })}
              placeholder="https://..."
            />
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="bp-currency">Currency</Label>
            <Select
              value={draft.currency}
              onValueChange={(v) => setDraft({ ...draft, currency: v })}
            >
              <SelectTrigger id="bp-currency">
                <SelectValue placeholder="Currency" />
              </SelectTrigger>
              <SelectContent>
                {CURRENCIES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bp-vat">VAT rate (%)</Label>
            <Input
              id="bp-vat"
              type="number"
              min={0}
              max={100}
              step="0.5"
              value={draft.vatRate}
              onChange={(e) =>
                setDraft({ ...draft, vatRate: Math.min(100, Math.max(0, Number(e.target.value) || 0)) })
              }
              placeholder="15"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bp-paper">Paper size</Label>
            <Select
              value={draft.paperSize}
              onValueChange={(v) => setDraft({ ...draft, paperSize: v as PaperSize })}
            >
              <SelectTrigger id="bp-paper">
                <SelectValue placeholder="Paper size" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="A4">A4</SelectItem>
                <SelectItem value="Letter">Letter</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label>Bank details (printed on invoices)</Label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              aria-label="Bank name"
              value={draft.bankName}
              onChange={(e) => setDraft({ ...draft, bankName: e.target.value })}
              placeholder="Bank name"
            />
            <Input
              aria-label="Account name"
              value={draft.bankAccountName}
              onChange={(e) => setDraft({ ...draft, bankAccountName: e.target.value })}
              placeholder="Account name"
            />
            <Input
              aria-label="Account number"
              value={draft.bankAccountNumber}
              onChange={(e) => setDraft({ ...draft, bankAccountNumber: e.target.value })}
              placeholder="Account number"
            />
            <Input
              aria-label="Branch code"
              value={draft.bankBranch}
              onChange={(e) => setDraft({ ...draft, bankBranch: e.target.value })}
              placeholder="Branch / SWIFT"
            />
          </div>
        </div>
      </div>
    </PageForm>
  );
}
