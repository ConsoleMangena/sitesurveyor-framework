import { useState, useEffect, useCallback } from "react";
import {
  Download,
  Plus,
  FileText,
  Check,
  CalendarDays,
  Printer,
  Building2,
  Pencil,
  Trash2,
  Save,
  X,
  Send,
  BellRing,
  Mail,
  ClipboardList,
  ListChecks,
  ScrollText,
  Loader2,
  Search,
  CheckCircle2,
} from "lucide-react";

import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardAction } from "@/components/ui/card";

import PageLoader from "@/components/PageLoader.tsx";
import ErrorNotice from "@/components/errors/ErrorNotice.tsx";
import FieldError from "@/components/errors/FieldError.tsx";
import { EntityFilesCard } from "@/components/files/EntityFilesCard";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/templates/ConfirmDialog.tsx";
import { useDialogState } from "@/lib/hooks/useDialogState.ts";
import { PageForm } from "@/components/templates/PageForm.tsx";
import { ComboboxField } from "@/components/templates/ComboboxField.tsx";
import { DialogTemplate } from "@/components/templates/DialogTemplate.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DashboardHeader, DashboardShell } from "@/components/dashboard/DashboardShell.tsx";
import { MetricStrip } from "@/components/dashboard/MetricStrip.tsx";
import { LineItemsEditor } from "@/components/finance/LineItemsEditor.tsx";
import { DocumentThemeSelector } from "@/components/finance/DocumentThemeSelector.tsx";
import { BusinessProfileDialog } from "@/components/finance/BusinessProfileDialog.tsx";
import { formatDocCurrency, printDocument } from "@/lib/printDocument.ts";
import { useBusinessProfile, type BusinessProfile } from "@/lib/businessProfile.ts";
import { useDocumentDefaults } from "@/lib/documentDefaults.ts";
import type { DocumentTheme } from "@/lib/printDocument.ts";

import {
  listInvoices,
  getInvoiceWithItems,
  createInvoice,
  updateInvoice,
  saveInvoiceItems,
  deleteInvoice,
  markInvoiceSent,
  recordInvoiceReminder,
} from "../../lib/repositories/invoices.ts";
import {
  isOverdueStatus,
  overdueDays,
  reminderMailto,
} from "../../lib/invoices/lifecycle.ts";
import { mailtoLink } from "../../lib/share/shareLinks.ts";
import { listOrganizations } from "../../lib/repositories/organizations.ts";
import { listProjects } from "../../lib/repositories/projects.ts";
import { mapInvoiceRowToUi, reverseStatus, type UiInvoice } from "../../lib/mappers.ts";
import type { OrganizationRow } from "../../lib/repositories/organizations.ts";
import { cn } from "@/lib/utils";

interface InvoiceLineItem {
  id: string;
  description: string;
  qty: number;
  unit: string;
  rate: number;
}

interface InvoiceDetailProps {
  workspaceId: string;
  invoice: UiInvoice;
  items: InvoiceLineItem[];
  savingItems: boolean;
  business: BusinessProfile;
  theme: DocumentTheme;
  terms: string;
  editing: boolean;
  editDraft: {
    invoice_number: string;
    organization_id: string;
    project_id: string;
    issue_date: string;
    due_date: string;
    status: "draft" | "sent" | "paid" | "overdue" | "cancelled";
  };
  savingDetails: boolean;
  detailsError: string | null;
  organizations: OrganizationRow[];
  projectOptions: { id: string; name: string }[];
  onChange: (id: string, field: keyof InvoiceLineItem, value: string | number) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onSaveItems: () => void;
  onMarkPaid: () => void;
  onDelete: () => void;
  onNotesChange: (value: string) => void;
  onSaveNotes: (notes: string) => Promise<void> | void;
  onTermsChange: (value: string) => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onEditDraftChange: (patch: Partial<InvoiceDetailProps["editDraft"]>) => void;
  onSaveDetails: () => void;
  onSend: () => void;
  /** Records a reminder and opens the mail client — offered on sent/overdue invoices. */
  onRemind: () => void;
  /** Opens the mail client with this invoice addressed to the client. */
  onEmail: () => void;
}

function InvoiceDetail({
  workspaceId,
  invoice,
  items,
  savingItems,
  business,
  theme,
  terms,
  editing,
  editDraft,
  savingDetails,
  detailsError,
  organizations,
  projectOptions,
  onChange,
  onAdd,
  onRemove,
  onSaveItems,
  onMarkPaid,
  onDelete,
  onNotesChange,
  onSaveNotes,
  onTermsChange,
  onStartEdit,
  onCancelEdit,
  onEditDraftChange,
  onSaveDetails,
  onSend,
  onRemind,
  onEmail,
}: InvoiceDetailProps) {
  const [draftNotes, setDraftNotes] = useState(invoice.notes);
  const [savingNotes, setSavingNotes] = useState(false);
  const notesChanged = draftNotes !== invoice.notes;

  const handleSaveNotes = async () => {
    setSavingNotes(true);
    try {
      await onSaveNotes(draftNotes);
    } finally {
      setSavingNotes(false);
    }
  };
  const calcTotal = (rows: InvoiceLineItem[]) =>
    rows.reduce((s, item) => s + (Number(item.qty) || 0) * (Number(item.rate) || 0), 0);
  const formatCurrency = (value: number) => formatDocCurrency(value, business.currency || "USD");
  const formatDate = (isoDate: string | null | undefined) => {
    if (!isoDate) return "—";
    return new Date(isoDate).toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  };

  const handlePrint = () => {
    printDocument({
      type: "invoice",
      id: invoice.id,
      status: invoice.status,
      client: invoice.client,
      project: invoice.project,
      date: invoice.date,
      dueDate: invoice.dueDate ?? undefined,
      items: items.map((item) => ({
        description: item.description,
        qty: item.qty,
        unit: item.unit,
        rate: item.rate,
      })),
      business,
      notes: invoice.notes,
      terms,
      theme,
    });
  };

  const subtotal = calcTotal(items);
  const vat = subtotal * ((business.vatRate ?? 15) / 100);
  const total = subtotal + vat;
  const isDraft = invoice.status === "Draft";
  const isPaid = invoice.status === "Paid";

  return (
    <div className="space-y-0">
      <div className="relative overflow-hidden border-b bg-gradient-to-br from-primary/[0.07] via-background to-background px-5 py-4 sm:px-6 sm:py-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                <FileText className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-lg font-semibold tracking-tight text-foreground sm:text-xl">
                    {invoice.id}
                  </h2>
                  <Badge variant={statusVariant(invoice.status)} className="capitalize">
                    {invoice.status}
                  </Badge>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Issued {formatDate(invoice.date)}
                  {invoice.dueDate && <> · Due {formatDate(invoice.dueDate)}</>}
                </p>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 print:hidden">
            {isDraft && !editing && (
              <Button
                variant="outline"
                size="sm"
                onClick={onStartEdit}
                className="h-8 gap-1.5"
              >
                <Pencil size={13} />
                Edit
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={onSaveItems}
              disabled={savingItems}
              className="h-8 gap-1.5"
            >
              {savingItems ? "Saving..." : <Save size={13} />}
              Save
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handlePrint}
              className="h-8 gap-1.5"
            >
              <Printer size={13} />
              Print
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={onEmail}
              className="h-8 gap-1.5"
              title="Email this invoice to the client"
            >
              <Mail size={13} />
              Email
            </Button>
            {isDraft && !isPaid && (
              <Button
                size="sm"
                onClick={onSend}
                className="h-8 gap-1.5"
              >
                <Send size={13} />
                Send
              </Button>
            )}
            {!isDraft && !isPaid && (
              <Button
                variant="outline"
                size="sm"
                onClick={onRemind}
                className="h-8 gap-1.5"
                title="Record a payment reminder and open your mail client addressed to the client"
              >
                <BellRing size={13} />
                Remind
              </Button>
            )}
            {!isPaid && (
              <Button
                size="sm"
                onClick={onMarkPaid}
                className="h-8 gap-1.5"
              >
                <Check size={13} />
                Mark Paid
              </Button>
            )}
            {isDraft && (
              <Button
                variant="outline"
                size="sm"
                onClick={onDelete}
                className="h-8 gap-1.5 text-destructive hover:text-destructive"
                aria-label="Delete invoice"
              >
                <Trash2 size={13} />
              </Button>
            )}
          </div>
        </div>
      </div>

      <div className="space-y-5 px-5 py-5 sm:px-6 sm:py-6">
        {editing && isDraft ? (
          <div className="rounded-xl border bg-card p-4 shadow-sm space-y-4 sm:p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Edit invoice details</h3>
                <p className="text-xs text-muted-foreground">
                  Changes apply to this draft only. Send or mark paid to lock it.
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={onCancelEdit}
                aria-label="Cancel editing"
                className="h-8 w-8 shrink-0"
              >
                <X size={14} />
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="edit-inv-number">
                  Invoice number <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="edit-inv-number"
                  value={editDraft.invoice_number}
                  onChange={(e) => onEditDraftChange({ invoice_number: e.target.value })}
                  aria-invalid={!editDraft.invoice_number.trim()}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-inv-client">Client</Label>
                <Select
                  value={editDraft.organization_id}
                  onValueChange={(v) => onEditDraftChange({ organization_id: v })}
                >
                  <SelectTrigger id="edit-inv-client">
                    <SelectValue placeholder="Select Client" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="">Select Client</SelectItem>
                    {organizations.map((org) => (
                      <SelectItem key={org.id} value={org.id}>
                        {org.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-inv-project">Project</Label>
                <Select
                  value={editDraft.project_id}
                  onValueChange={(v) => onEditDraftChange({ project_id: v })}
                >
                  <SelectTrigger id="edit-inv-project">
                    <SelectValue placeholder="Select Project (optional)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="">No project</SelectItem>
                    {projectOptions.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-inv-status">Status</Label>
                <Select
                  value={editDraft.status}
                  onValueChange={(v) =>
                    onEditDraftChange({ status: v as InvoiceDetailProps["editDraft"]["status"] })
                  }
                >
                  <SelectTrigger id="edit-inv-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="draft">Draft</SelectItem>
                    <SelectItem value="sent">Sent</SelectItem>
                    <SelectItem value="paid">Paid</SelectItem>
                    <SelectItem value="overdue">Overdue</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-inv-issue">Issue date</Label>
                <Input
                  id="edit-inv-issue"
                  type="date"
                  value={editDraft.issue_date}
                  onChange={(e) => onEditDraftChange({ issue_date: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-inv-due">Due date</Label>
                <Input
                  id="edit-inv-due"
                  type="date"
                  value={editDraft.due_date}
                  onChange={(e) => onEditDraftChange({ due_date: e.target.value })}
                />
              </div>
            </div>
            {detailsError ? <FieldError>{detailsError}</FieldError> : null}
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={onCancelEdit}
                disabled={savingDetails}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={onSaveDetails}
                disabled={savingDetails || !editDraft.invoice_number.trim()}
                className="gap-1.5"
              >
                {savingDetails ? "Saving..." : <Save size={14} />}
                Save Details
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-3">
            <div className="rounded-lg border bg-card px-3 py-2.5 shadow-sm">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Bill To
              </span>
              <p className="mt-1 truncate text-sm font-medium text-foreground" title={invoice.client}>
                {invoice.client}
              </p>
            </div>
            <div className="rounded-lg border bg-card px-3 py-2.5 shadow-sm">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Project
              </span>
              <p className="mt-1 truncate text-sm font-medium text-foreground" title={invoice.project || "—"}>
                {invoice.project || "—"}
              </p>
            </div>
            <div className="rounded-lg border bg-card px-3 py-2.5 shadow-sm">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Date Issued
              </span>
              <p className="mt-1 text-sm font-medium text-foreground">
                {formatDate(invoice.date)}
              </p>
              {invoice.dueDate && (
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Due {formatDate(invoice.dueDate)}
                </p>
              )}
            </div>
          </div>
        )}

        <LineItemsEditor
          items={items}
          onChange={onChange}
          onAdd={onAdd}
          onRemove={onRemove}
          showTotals={false}
        />

        <div className="print:hidden">
          <EntityFilesCard
            workspaceId={workspaceId}
            entityTable="invoices"
            entityId={invoice.dbId}
            title="Invoice Files"
            description="PDFs, receipts and supporting documents for this invoice."
            accept=".pdf,.jpg,.jpeg,.png,.gif,.webp,.csv,.txt,.xlsx,.xls"
          />
        </div>

        <div className="space-y-4 print:hidden">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="inv-notes" className="text-xs font-medium">
                  Notes
                </Label>
                {notesChanged && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleSaveNotes}
                    disabled={savingNotes}
                    className="h-6 text-[11px]"
                  >
                    {savingNotes ? "Saving..." : "Save"}
                  </Button>
                )}
              </div>
              <Textarea
                id="inv-notes"
                rows={2}
                value={draftNotes}
                onChange={(e) => {
                  setDraftNotes(e.target.value);
                  onNotesChange(e.target.value);
                }}
                placeholder="Add any notes visible to the client..."
                className="resize-y"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="inv-terms" className="text-xs font-medium">
                Terms & Conditions
              </Label>
              <Textarea
                id="inv-terms"
                rows={2}
                value={terms}
                onChange={(e) => onTermsChange(e.target.value)}
                placeholder="Payment terms, late fees, etc."
                className="resize-y"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <div className="w-full max-w-sm rounded-xl border bg-gradient-to-br from-primary/[0.06] via-muted/40 to-muted/20 px-4 py-3.5 shadow-sm sm:px-5 sm:py-4">
              <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Summary
              </h3>
              <dl className="mt-2 space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Subtotal</dt>
                  <dd className="font-medium tabular-nums">{formatCurrency(subtotal)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">VAT (15%)</dt>
                  <dd className="font-medium tabular-nums">{formatCurrency(vat)}</dd>
                </div>
              </dl>
              <Separator className="my-2.5" />
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-medium text-foreground">Amount Due</span>
                <span className="text-xl font-semibold tabular-nums text-foreground sm:text-2xl">
                  {formatCurrency(total)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

interface InvoiceDraft {
  invoice_number: string;
  organization_id: string;
  project_id: string;
  issue_date: string;
  due_date: string;
  status: "draft" | "sent" | "paid" | "overdue" | "cancelled";
  items: InvoiceLineItem[];
}

type InvoiceFieldErrors = Partial<
  Record<"invoice_number" | "issue_date" | "due_date" | "items", string>
>;

function validateInvoiceDraft(draft: InvoiceDraft): InvoiceFieldErrors {
  const errors: InvoiceFieldErrors = {};
  if (!draft.invoice_number.trim()) {
    errors.invoice_number = "Enter an invoice number.";
  }
  if (!draft.issue_date) {
    errors.issue_date = "Pick an issue date.";
  }
  if (draft.due_date && draft.issue_date && draft.due_date < draft.issue_date) {
    errors.due_date = "The due date must be on or after the issue date.";
  }
  if (!draft.items.some((item) => item.description.trim().length > 0)) {
    errors.items = "Add at least one line item description.";
  }
  return errors;
}

interface InvoicesPageProps {
  workspaceId: string;
}

function defaultInvoiceDates(): { issueDate: string; dueDate: string } {
  const now = Date.now();
  return {
    issueDate: new Date(now).toISOString().slice(0, 10),
    dueDate: new Date(now + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  };
}

function statusVariant(status: string) {
  switch (status.toLowerCase()) {
    case "paid":
      return "success";
    case "sent":
      return "default";
    case "overdue":
    case "cancelled":
      return "destructive";
    case "draft":
    default:
      return "secondary";
  }
}

export default function InvoicesPage({ workspaceId }: InvoicesPageProps) {
  const [invoices, setInvoices] = useState<UiInvoice[]>([]);
  const [filter, setFilter] = useState<"all" | "Draft" | "Sent" | "Paid" | "Overdue" | "Cancelled">(
    "all",
  );
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<
    "issued-desc" | "issued-asc" | "due-asc" | "amount-desc"
  >("issued-desc");
  const [activeInvoice, setActiveInvoice] = useState<UiInvoice | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [localItems, setLocalItems] = useState<InvoiceLineItem[]>([]);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [submittingInvoice, setSubmittingInvoice] = useState(false);
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null);
  const deleteState = useDialogState();
  const [invoiceToDelete, setInvoiceToDelete] = useState<UiInvoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [savingItems, setSavingItems] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [editDraft, setEditDraft] = useState<InvoiceDraft["status"] extends string
    ? {
        invoice_number: string;
        organization_id: string;
        project_id: string;
        issue_date: string;
        due_date: string;
        status: InvoiceDraft["status"];
      }
    : never>({
    invoice_number: "",
    organization_id: "",
    project_id: "",
    issue_date: "",
    due_date: "",
    status: "draft",
  });
  const [savingDetails, setSavingDetails] = useState(false);

  const [organizations, setOrganizations] = useState<OrganizationRow[]>([]);
  const [projectOptions, setProjectOptions] = useState<{ id: string; name: string }[]>([]);

  const [draftInvoice, setDraftInvoice] = useState<InvoiceDraft>(() => {
    const { issueDate, dueDate } = defaultInvoiceDates();
    return {
      invoice_number: "",
      organization_id: "",
      project_id: "",
      issue_date: issueDate,
      due_date: dueDate,
      status: "draft",
      items: [{ id: "new-1", description: "", qty: 1, unit: "Lump Sum", rate: 0 }],
    };
  });
  const [formNotes, setFormNotes] = useState("");

  const { profile, setProfile } = useBusinessProfile();
  const { defaults, setTheme, setTerms } = useDocumentDefaults();
  const [businessDialogOpen, setBusinessDialogOpen] = useState(false);

  const fetchInvoices = useCallback(async () => {
    try {
      setError(null);
      const rows = await listInvoices(workspaceId);
      const mapped: UiInvoice[] = [];
      for (const row of rows) {
        const detail = await getInvoiceWithItems(row.id);
        mapped.push(mapInvoiceRowToUi(row, detail?.items ?? []));
      }
      setInvoices(mapped);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load invoices");
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useAsyncAction(fetchInvoices, [fetchInvoices]);

  const loadFormOptions = useCallback(async () => {
    const [orgs, projs] = await Promise.all([
      listOrganizations(workspaceId),
      listProjects(workspaceId),
    ]);
    setOrganizations(orgs);
    setProjectOptions(projs.map((p) => ({ id: p.id, name: p.name })));
  }, [workspaceId]);

  useAsyncAction(loadFormOptions, [loadFormOptions]);

  const calcTotal = (items: InvoiceLineItem[]) =>
    items.reduce((s, item) => s + (Number(item.qty) || 0) * (Number(item.rate) || 0), 0);

  const formatCurrency = (value: number) => formatDocCurrency(value, profile.currency || "USD");

  const formatDate = (isoDate: string | null | undefined) => {
    if (!isoDate) return "—";
    return new Date(isoDate).toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  };

  const escapeCsv = (value: string | number | null | undefined) => {
    const str = String(value ?? "");
    if (/[",\n]/.test(str)) return `"${str.replaceAll('"', '""')}"`;
    return str;
  };

  const downloadInvoicesCsv = () => {
    const rows = sortedInvoices;
    if (rows.length === 0) return;
    const header = [
      "invoice_number",
      "client",
      "project",
      "status",
      "issued",
      "due",
      "subtotal",
      "vat",
      "total",
    ];
    const csvRows = rows.map((inv) => {
      const subtotal = calcTotal(inv.items);
      const vat = subtotal * ((profile.vatRate ?? 15) / 100);
      const total = subtotal + vat;
      return [
        inv.id,
        inv.client,
        inv.project,
        inv.status,
        inv.date,
        inv.dueDate ?? "",
        subtotal.toFixed(2),
        vat.toFixed(2),
        total.toFixed(2),
      ]
        .map(escapeCsv)
        .join(",");
    });
    const csv = [header.join(","), ...csvRows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `invoices-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const filteredByStatus =
    filter === "all" ? invoices : invoices.filter((i) => i.status === filter);
  const searchQuery = search.trim().toLowerCase();
  const filtered = filteredByStatus.filter(
    (inv) =>
      !searchQuery ||
      inv.id.toLowerCase().includes(searchQuery) ||
      inv.client.toLowerCase().includes(searchQuery) ||
      inv.project.toLowerCase().includes(searchQuery),
  );

  const sortedInvoices = [...filtered].sort((a, b) => {
    if (sortBy === "due-asc") {
      const aDue = a.dueDate ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
      const bDue = b.dueDate ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
      return aDue - bDue;
    }
    if (sortBy === "amount-desc") return calcTotal(b.items) - calcTotal(a.items);
    if (sortBy === "issued-asc")
      return new Date(a.date).getTime() - new Date(b.date).getTime();
    return new Date(b.date).getTime() - new Date(a.date).getTime();
  });

  const totals = {
    outstanding: invoices
      .filter((i) => i.status === "Sent" || i.status === "Overdue")
      .reduce((s, i) => s + calcTotal(i.items), 0),
    outstandingCount: invoices.filter(
      (i) => i.status === "Sent" || i.status === "Overdue",
    ).length,
    overdue: invoices
      .filter((i) => i.status === "Overdue")
      .reduce((s, i) => s + calcTotal(i.items), 0),
    overdueCount: invoices.filter((i) => i.status === "Overdue").length,
    collected: invoices
      .filter((i) => i.status === "Paid")
      .reduce((s, i) => s + calcTotal(i.items), 0),
    collectedCount: invoices.filter((i) => i.status === "Paid").length,
  };

  // Auto-dismiss the success banner after a few seconds.
  useEffect(() => {
    if (!successMessage) return;
    const id = window.setTimeout(() => setSuccessMessage(null), 5000);
    return () => window.clearTimeout(id);
  }, [successMessage]);

  // Sync local state to the active invoice.
  useEffect(() => {
    const id = window.setTimeout(() => {
      setLocalItems(activeInvoice ? JSON.parse(JSON.stringify(activeInvoice.items)) : []);
      setEditingDetails(false);
      if (activeInvoice) setDetailOpen(true);
    }, 0);
    return () => window.clearTimeout(id);
  }, [activeInvoice]);

  const updateItem = (
    id: string,
    field: keyof InvoiceLineItem,
    value: string | number,
  ) => {
    setLocalItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: value } : item)),
    );
  };

  const handleAddLineItem = () => {
    setLocalItems((prev) => [
      ...prev,
      { id: `local-${Date.now()}`, description: "", qty: 1, unit: "Hours", rate: 0 },
    ]);
  };

  const handleRemoveLineItem = (id: string) => {
    setLocalItems((prev) => prev.filter((item) => item.id !== id));
  };

  const handleSaveItems = async () => {
    if (!activeInvoice) return;
    setSavingItems(true);
    try {
      const cleaned = localItems
        .filter((item) => item.description.trim().length > 0)
        .map((item) => ({
          description: item.description.trim(),
          qty: Number(item.qty) || 0,
          rate: Number(item.rate) || 0,
          unit: item.unit || null,
        }));
      await saveInvoiceItems(workspaceId, activeInvoice.dbId, cleaned);
      await fetchInvoices();
      setSuccessMessage("Invoice items saved.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save items");
    } finally {
      setSavingItems(false);
    }
  };

  const markInvoicePaid = async () => {
    if (!activeInvoice) return;
    try {
      await updateInvoice(activeInvoice.dbId, {
        status: "paid",
        paid_at: new Date().toISOString(),
      });
      await fetchInvoices();
      setSuccessMessage("Invoice marked as paid.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to mark as paid");
    }
  };

  const sendInvoice = async () => {
    if (!activeInvoice) return;
    if (activeInvoice.status !== "Draft") return;
    try {
      await markInvoiceSent(activeInvoice.dbId);
      await fetchInvoices();
      setSuccessMessage("Invoice marked as sent.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to update status");
    }
  };

  /** Record a reminder on the invoice and open the mail client addressed to the client. */
  const remindInvoice = async (inv: UiInvoice) => {
    try {
      await recordInvoiceReminder(inv.dbId);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to record the reminder");
      return;
    }
    const total = calcTotal(inv.items);
    const contact = organizations.find((o) => o.id === inv.clientId);
    const contactEmail = (contact as { email?: string | null } | undefined)?.email ?? null;
    const href = reminderMailto(
      {
        invoiceNumber: inv.id,
        client: inv.client,
        total,
        currency: profile.currency || "USD",
        dueDate: inv.dueDate,
        daysOverdue: overdueDays(inv.dueDate),
      },
      contactEmail,
    );
    window.location.href = href;
    await fetchInvoices();
    setSuccessMessage(`Reminder recorded for ${inv.id}.`);
  };

  /** Opens the mail client with the invoice addressed to the client. */
  const emailInvoice = () => {
    if (!activeInvoice) return;
    const total = calcTotal(activeInvoice.items);
    const contact = organizations.find((o) => o.id === activeInvoice.clientId);
    const contactEmail = (contact as { email?: string | null } | undefined)?.email ?? null;
    const href = mailtoLink(
      contactEmail,
      `Invoice ${activeInvoice.id} from ${profile.name || "your SiteSurveyor workspace"}`,
      [
        `Hello ${activeInvoice.client},`,
        ``,
        `Please find invoice ${activeInvoice.id} for ${profile.currency || "USD"} ${total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} attached/below.`,
        activeInvoice.dueDate ? `Due date: ${formatDate(activeInvoice.dueDate)}.` : "",
        ``,
        `Sign in to your SiteSurveyor workspace to view and pay it.`,
        ``,
        `Kind regards,`,
        profile.name || "SiteSurveyor workspace",
      ].filter((l) => l !== "").join("\n"),
    );
    window.location.href = href;
  };

  const remindAllOverdue = async () => {
    const overdue = invoices.filter((i) => isOverdueStatus(i.status));
    for (const inv of overdue) {
      // Record each reminder; the mail client opens one message per invoice.
      await remindInvoice(inv);
    }
  };

  const handleSaveNotes = async (notes: string) => {
    if (!activeInvoice) return;
    try {
      await updateInvoice(activeInvoice.dbId, { notes });
      await fetchInvoices();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save notes");
    }
  };

  const handleStartEditDetails = () => {
    if (!activeInvoice) return;
    setDetailsError(null);
    setEditDraft({
      invoice_number: activeInvoice.id,
      organization_id: activeInvoice.clientId ?? "",
      project_id: activeInvoice.projectId ?? "",
      issue_date: activeInvoice.date,
      due_date: activeInvoice.dueDate ?? "",
      status:
        (reverseStatus(activeInvoice.status) as InvoiceDraft["status"]) ?? "draft",
    });
    setEditingDetails(true);
  };

  const handleCancelEditDetails = () => {
    setEditingDetails(false);
    setDetailsError(null);
    setEditDraft({
      invoice_number: "",
      organization_id: "",
      project_id: "",
      issue_date: "",
      due_date: "",
      status: "draft",
    });
  };

  const handleEditDraftChange = (
    patch: Partial<typeof editDraft>,
  ) => {
    setEditDraft((prev) => ({ ...prev, ...patch }));
  };

  const handleSaveDetails = async () => {
    if (!activeInvoice) return;
    const number = editDraft.invoice_number.trim();
    if (!number) {
      setDetailsError("Invoice number is required.");
      return;
    }
    if (editDraft.due_date && editDraft.issue_date && editDraft.due_date < editDraft.issue_date) {
      setDetailsError("The due date must be on or after the issue date.");
      return;
    }
    setDetailsError(null);
    setSavingDetails(true);
    try {
      await updateInvoice(activeInvoice.dbId, {
        invoice_number: number,
        organization_id: editDraft.organization_id || null,
        project_id: editDraft.project_id || null,
        issue_date: editDraft.issue_date,
        due_date: editDraft.due_date || null,
        status: editDraft.status,
      });
      setEditingDetails(false);
      await fetchInvoices();
      setSuccessMessage("Invoice details updated.");
    } catch (err: unknown) {
      setDetailsError(err instanceof Error ? err.message : "Failed to update invoice details");
    } finally {
      setSavingDetails(false);
    }
  };

  const openCreateForm = () => {
    setCreateError(null);
    setAttemptedSubmit(false);
    setEditingInvoiceId(null);
    const { issueDate, dueDate } = defaultInvoiceDates();
    setDraftInvoice({
      invoice_number: "",
      organization_id: "",
      project_id: "",
      issue_date: issueDate,
      due_date: dueDate,
      status: "draft",
      items: [
        { id: `new-${Date.now()}`, description: "", qty: 1, unit: "Lump Sum", rate: 0 },
      ],
    });
    setFormNotes("");
    setIsCreateOpen(true);
  };

  const isEditing = editingInvoiceId !== null;

  const updateDraftItem = (
    id: string,
    field: keyof InvoiceLineItem,
    value: string | number,
  ) => {
    setDraftInvoice((prev) => ({
      ...prev,
      items: prev.items.map((item) =>
        item.id === id ? { ...item, [field]: value } : item,
      ),
    }));
  };

  const addDraftItem = () => {
    setDraftInvoice((prev) => ({
      ...prev,
      items: [
        ...prev.items,
        { id: `new-${Date.now()}`, description: "", qty: 1, unit: "Hours", rate: 0 },
      ],
    }));
  };

  const removeDraftItem = (id: string) => {
    setDraftInvoice((prev) => ({
      ...prev,
      items: prev.items.length === 1 ? prev.items : prev.items.filter((item) => item.id !== id),
    }));
  };

  const confirmDeleteInvoice = (invoice: UiInvoice) => {
    setInvoiceToDelete(invoice);
    deleteState.setOpen(true);
  };

  const handleDeleteInvoice = async () => {
    if (!invoiceToDelete) return;
    try {
      await deleteInvoice(invoiceToDelete.dbId);
      if (activeInvoice?.dbId === invoiceToDelete.dbId) {
        setActiveInvoice(null);
      }
      setInvoiceToDelete(null);
      deleteState.setOpen(false);
      await fetchInvoices();
      setSuccessMessage("Invoice deleted successfully.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to delete invoice");
      deleteState.setOpen(false);
    }
  };

  const submitCreateInvoice = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setAttemptedSubmit(true);
    if (Object.keys(validateInvoiceDraft(draftInvoice)).length > 0) return;

    const cleanedItems = draftInvoice.items
      .map((item) => ({ ...item, description: item.description.trim() }))
      .filter((item) => item.description.length > 0);

    setSubmittingInvoice(true);
    try {
      if (isEditing && editingInvoiceId) {
        await updateInvoice(editingInvoiceId, {
          invoice_number: draftInvoice.invoice_number.trim(),
          organization_id: draftInvoice.organization_id || null,
          project_id: draftInvoice.project_id || null,
          issue_date: draftInvoice.issue_date,
          due_date: draftInvoice.due_date || null,
          status: draftInvoice.status,
          notes: formNotes || null,
        });
        await saveInvoiceItems(
          workspaceId,
          editingInvoiceId,
          cleanedItems.map((item) => ({
            description: item.description,
            qty: Number(item.qty) || 0,
            rate: Number(item.rate) || 0,
            unit: item.unit || null,
          })),
        );
      } else {
        await createInvoice(
          workspaceId,
          {
            invoice_number: draftInvoice.invoice_number.trim(),
            organization_id: draftInvoice.organization_id || null,
            project_id: draftInvoice.project_id || null,
            issue_date: draftInvoice.issue_date,
            due_date: draftInvoice.due_date || null,
            status: draftInvoice.status,
            notes: formNotes || null,
          },
          cleanedItems.map((item) => ({
            description: item.description,
            qty: Number(item.qty) || 0,
            rate: Number(item.rate) || 0,
            unit: item.unit || null,
          })),
        );
      }
      setIsCreateOpen(false);
      setEditingInvoiceId(null);
      setActiveInvoice(null);
      await fetchInvoices();
      setSuccessMessage(
        isEditing ? "Invoice updated successfully." : "Invoice created successfully.",
      );
    } catch (err: unknown) {
      setCreateError(err instanceof Error ? err.message : "Failed to save invoice");
    } finally {
      setSubmittingInvoice(false);
    }
  };

  if (loading) {
    return (
      <div className="w-full max-w-full p-6">
        <PageLoader />
      </div>
    );
  }

  if (isCreateOpen) {
    const invoiceSubtotal = calcTotal(draftInvoice.items);
    const invoiceVat = invoiceSubtotal * 0.15;
    const invoiceTotal = invoiceSubtotal + invoiceVat;
    const fieldErrors = attemptedSubmit ? validateInvoiceDraft(draftInvoice) : {};

    return (
      <PageForm
        title={isEditing ? "Edit Invoice" : "Create Invoice"}
        description={
          isEditing
            ? "Update the invoice details and line items."
            : "Issue a new invoice to a client."
        }
        onBack={() => {
          setIsCreateOpen(false);
          setEditingInvoiceId(null);
        }}
        footer={
          <div className="flex w-full items-center gap-4">
            <div className="min-w-0 flex-1">
              {createError ? <FieldError>{createError}</FieldError> : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                variant="outline"
                disabled={submittingInvoice}
                onClick={() => {
                  setIsCreateOpen(false);
                  setEditingInvoiceId(null);
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                form="invoice-create-form"
                disabled={submittingInvoice}
                className="gap-1.5"
              >
                {submittingInvoice && <Loader2 size={14} className="animate-spin" />}
                {submittingInvoice
                  ? "Saving..."
                  : isEditing
                    ? "Save Changes"
                    : "Create Invoice"}
              </Button>
            </div>
          </div>
        }
      >
        <form
          id="invoice-create-form"
          onSubmit={(e) => void submitCreateInvoice(e)}
          className="mx-auto w-full max-w-6xl"
          noValidate
        >
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="min-w-0 space-y-6">
              {/* ── Invoice Details ──────────────────────────── */}
              <Card>
                <CardHeader>
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                      <ClipboardList size={15} />
                    </div>
                    <div>
                      <CardTitle className="text-base">Invoice details</CardTitle>
                      <CardDescription>
                        Number, client, scheduling and status.
                      </CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="inv-number">
                        Invoice number <span className="text-destructive">*</span>
                      </Label>
                      <Input
                        id="inv-number"
                        placeholder="e.g. INV-2026-020"
                        value={draftInvoice.invoice_number}
                        onChange={(e) =>
                          setDraftInvoice((prev) => ({
                            ...prev,
                            invoice_number: e.target.value,
                          }))
                        }
                        aria-invalid={!!fieldErrors.invoice_number}
                        aria-describedby={fieldErrors.invoice_number ? "inv-number-error" : undefined}
                        disabled={submittingInvoice}
                        autoFocus
                      />
                      {fieldErrors.invoice_number ? (
                        <FieldError id="inv-number-error">{fieldErrors.invoice_number}</FieldError>
                      ) : null}
                    </div>
                    <ComboboxField
                      label="Client"
                      value={draftInvoice.organization_id}
                      onChange={(v) =>
                        setDraftInvoice((prev) => ({ ...prev, organization_id: v }))
                      }
                      options={organizations.map((org) => ({
                        value: org.id,
                        label: org.name,
                      }))}
                      placeholder="Select client"
                      emptyText="No clients found."
                    />
                    <ComboboxField
                      label="Project"
                      value={draftInvoice.project_id}
                      onChange={(v) =>
                        setDraftInvoice((prev) => ({ ...prev, project_id: v }))
                      }
                      options={projectOptions.map((p) => ({
                        value: p.id,
                        label: p.name,
                      }))}
                      placeholder="Select project"
                      emptyText="No projects found."
                      optional
                      optionalLabel="No project"
                    />
                    <div className="space-y-1.5">
                      <Label htmlFor="inv-issue">
                        Issue date <span className="text-destructive">*</span>
                      </Label>
                      <Input
                        id="inv-issue"
                        type="date"
                        value={draftInvoice.issue_date}
                        onChange={(e) =>
                          setDraftInvoice((prev) => ({ ...prev, issue_date: e.target.value }))
                        }
                        aria-invalid={!!fieldErrors.issue_date}
                        aria-describedby={fieldErrors.issue_date ? "inv-issue-error" : undefined}
                        disabled={submittingInvoice}
                      />
                      {fieldErrors.issue_date ? (
                        <FieldError id="inv-issue-error">{fieldErrors.issue_date}</FieldError>
                      ) : null}
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="inv-due">Due date</Label>
                      <Input
                        id="inv-due"
                        type="date"
                        value={draftInvoice.due_date}
                        onChange={(e) =>
                          setDraftInvoice((prev) => ({ ...prev, due_date: e.target.value }))
                        }
                        aria-invalid={!!fieldErrors.due_date}
                        aria-describedby={fieldErrors.due_date ? "inv-due-error" : undefined}
                        disabled={submittingInvoice}
                      />
                      {fieldErrors.due_date ? (
                        <FieldError id="inv-due-error">{fieldErrors.due_date}</FieldError>
                      ) : null}
                    </div>
                    <div className="space-y-1.5">
                      <Label>Status</Label>
                      <Select
                        value={draftInvoice.status}
                        onValueChange={(v) =>
                          setDraftInvoice((prev) => ({
                            ...prev,
                            status: v as InvoiceDraft["status"],
                          }))
                        }
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="draft">Draft</SelectItem>
                          <SelectItem value="sent">Sent</SelectItem>
                          <SelectItem value="paid">Paid</SelectItem>
                          <SelectItem value="overdue">Overdue</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* ── Line Items ───────────────────────────────── */}
              <Card>
                <CardHeader>
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                      <ListChecks size={15} />
                    </div>
                    <div>
                      <CardTitle className="text-base">Line items</CardTitle>
                      <CardDescription>
                        Services and products included in this invoice.
                      </CardDescription>
                    </div>
                  </div>
                  <CardAction>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={addDraftItem}
                      className="h-8 gap-1"
                    >
                      <Plus size={14} />
                      Add item
                    </Button>
                  </CardAction>
                </CardHeader>
                <CardContent>
                  <LineItemsEditor
                    items={draftInvoice.items}
                    onChange={updateDraftItem}
                    onAdd={addDraftItem}
                    onRemove={removeDraftItem}
                    bare
                  />
                  {fieldErrors.items ? (
                    <FieldError className="mt-2">{fieldErrors.items}</FieldError>
                  ) : null}
                </CardContent>
              </Card>

              {/* ── Additional Info ──────────────────────────── */}
              <Card>
                <CardHeader>
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                      <ScrollText size={15} />
                    </div>
                    <div>
                      <CardTitle className="text-base">Additional information</CardTitle>
                      <CardDescription>
                        Notes and terms visible to the client.
                      </CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="create-inv-notes">Notes</Label>
                      <Textarea
                        id="create-inv-notes"
                        rows={3}
                        value={formNotes}
                        onChange={(e) => setFormNotes(e.target.value)}
                        placeholder="Notes visible to the client"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="create-inv-terms">Terms & Conditions</Label>
                      <Textarea
                        id="create-inv-terms"
                        rows={3}
                        value={defaults.terms}
                        onChange={(e) => setTerms(e.target.value)}
                        placeholder="Payment terms, late fees, etc."
                      />
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* ── Summary ───────────────────────────────────── */}
            <aside className="h-fit space-y-6 lg:sticky lg:top-0">
              <Card className="gap-4">
                <CardHeader>
                  <CardTitle className="text-base">Amount due</CardTitle>
                  <CardDescription>Includes 15% VAT.</CardDescription>
                </CardHeader>
                <CardContent>
                  <dl className="space-y-2 text-sm">
                    <div className="flex items-center justify-between">
                      <dt className="text-muted-foreground">Subtotal</dt>
                      <dd className="font-medium tabular-nums">
                        {formatCurrency(invoiceSubtotal)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-muted-foreground">VAT (15%)</dt>
                      <dd className="font-medium tabular-nums">
                        {formatCurrency(invoiceVat)}
                      </dd>
                    </div>
                  </dl>
                  <Separator className="my-3" />
                  <div className="flex items-baseline justify-between">
                    <span className="text-sm font-medium">Total</span>
                    <span className="text-2xl font-semibold tabular-nums">
                      {formatCurrency(invoiceTotal)}
                    </span>
                  </div>
                  <div className="mt-4 border-t pt-4">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      Billed from
                    </p>
                    <p
                      className="mt-0.5 truncate text-sm font-medium"
                      title={profile.name}
                    >
                      {profile.name || "Your business profile"}
                    </p>
                    <p
                      className="truncate text-xs text-muted-foreground"
                      title={profile.email}
                    >
                      {profile.email || "Set your details under Business settings"}
                    </p>
                  </div>
                </CardContent>
              </Card>
            </aside>
          </div>
        </form>
      </PageForm>
    );
  }

  if (businessDialogOpen) {
    return (
      <BusinessProfileDialog
        open={businessDialogOpen}
        onOpenChange={setBusinessDialogOpen}
        profile={profile}
        onSave={setProfile}
      />
    );
  }

  return (
    <DashboardShell className="w-full max-w-full">
      <DashboardHeader
        className="print:hidden"
        title="Invoices"
        subtitle="Track payments, issue bills, and manage revenue"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <DocumentThemeSelector
              value={defaults.theme}
              onChange={setTheme}
              className="w-full sm:w-[130px]"
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => setBusinessDialogOpen(true)}
              className="gap-1.5"
            >
              <Building2 size={14} />
              Business
            </Button>
            <Button
              variant="outline"
              onClick={downloadInvoicesCsv}
              disabled={sortedInvoices.length === 0}
              className="gap-2"
            >
              <Download size={16} />
              Export CSV
            </Button>
            <Button onClick={openCreateForm} className="gap-2">
              <Plus size={16} />
              Create Invoice
            </Button>
          </div>
        }
      />

      {error ? (
        <ErrorNotice tone="danger">
          {error}
        </ErrorNotice>
      ) : null}

      {successMessage ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-lg border border-success/50 bg-success/10 px-4 py-3 text-sm text-success"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 size={16} className="shrink-0" />
            {successMessage}
          </span>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            aria-label="Dismiss"
            className="shrink-0 rounded-md p-1 hover:bg-success/20"
          >
            <X size={14} />
          </button>
        </div>
      ) : null}

      <MetricStrip
        className="print:hidden"
        metrics={[
          {
            label: "Outstanding",
            value: formatCurrency(totals.outstanding),
            subtext: `${totals.outstandingCount} ${
              totals.outstandingCount === 1 ? "invoice" : "invoices"
            }`,
            tone: "warning",
            icon: <FileText size={18} />,
          },
          {
            label: "Overdue",
            value: formatCurrency(totals.overdue),
            subtext: `${totals.overdueCount} ${
              totals.overdueCount === 1 ? "invoice" : "invoices"
            }`,
            tone: "danger",
            icon: <CalendarDays size={18} />,
          },
          {
            label: "Collected",
            value: formatCurrency(totals.collected),
            subtext: `${totals.collectedCount} ${
              totals.collectedCount === 1 ? "invoice" : "invoices"
            }`,
            tone: "success",
            icon: <Check size={18} />,
          },
        ]}
      />

      {totals.overdueCount > 0 ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm print:hidden"
        >
          <span className="text-foreground">
            <strong className="tabular-nums">{totals.overdueCount}</strong> overdue invoice
            {totals.overdueCount === 1 ? "" : "s"} worth{" "}
            <strong className="tabular-nums">{formatCurrency(totals.overdue)}</strong> — send payment
            reminders.
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 gap-1.5"
            onClick={() => void remindAllOverdue()}
          >
            <BellRing size={13} aria-hidden="true" />
            Remind all overdue
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <div
          role="navigation"
          aria-label="Filter invoices by status"
          className="flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-full border border-border bg-muted p-1 sm:flex-wrap sm:overflow-visible"
        >
          {(["all", "Draft", "Sent", "Paid", "Overdue", "Cancelled"] as const).map((f) => {
            const count = f === "all" ? invoices.length : invoices.filter((i) => i.status === f).length;
            return (
              <Button
                key={f}
                variant="ghost"
                size="sm"
                aria-current={filter === f ? "true" : undefined}
                onClick={() => setFilter(f)}
                className={cn(
                  "shrink-0 rounded-full",
                  filter === f
                    ? "bg-background text-foreground shadow-sm hover:bg-background"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {f === "all" ? "All Invoices" : f}
                <span className="ml-1 text-xs text-muted-foreground/80">{count}</span>
              </Button>
            );
          })}
        </div>
        <div className="relative w-full sm:flex-1 sm:min-w-0 max-w-md">
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            placeholder="Search invoice, client, project..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
            aria-label="Search invoices"
          />
        </div>
        <Select value={sortBy} onValueChange={(v) => setSortBy(v as typeof sortBy)}>
          <SelectTrigger className="w-full sm:w-[160px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="issued-desc">Newest issued</SelectItem>
            <SelectItem value="issued-asc">Oldest issued</SelectItem>
            <SelectItem value="due-asc">Due soonest</SelectItem>
            <SelectItem value="amount-desc">Highest amount</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="min-h-0 overflow-visible rounded-lg border border-border/60 bg-card pb-[env(safe-area-inset-bottom,0px)] sm:min-h-[min(600px,calc(100dvh-22rem))] sm:max-h-[min(600px,calc(100dvh-22rem))] sm:overflow-y-auto">
        <div className="flex flex-col overflow-visible sm:h-full sm:overflow-y-auto">
          {sortedInvoices.map((inv) => {
            const sum = calcTotal(inv.items);
            return (
              <button
                key={inv.dbId}
                type="button"
                aria-pressed={activeInvoice?.dbId === inv.dbId}
                onClick={() => setActiveInvoice(inv)}
                className={cn(
                  "w-full text-left px-4 py-3 border-b last:border-b-0 transition-colors hover:bg-muted/50",
                  activeInvoice?.dbId === inv.dbId && "bg-muted",
                )}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-sm font-semibold truncate" title={inv.id}>{inv.id}</span>
                  <Badge variant={statusVariant(inv.status)}>{inv.status}</Badge>
                </div>
                <div className="text-xs text-muted-foreground truncate" title={inv.client}>{inv.client}</div>
                <div className="text-xs text-muted-foreground truncate" title={inv.project}>{inv.project}</div>
                <div className="flex items-center justify-between mt-2 text-xs">
                  <span className="text-muted-foreground">{formatDate(inv.date)}</span>
                  <span
                    className={cn(
                      "font-semibold",
                      inv.status === "Paid" && "text-success",
                      inv.status === "Overdue" && "text-destructive",
                    )}
                  >
                    {formatCurrency(sum)}
                  </span>
                </div>
              </button>
            );
          })}
          {sortedInvoices.length === 0 && (
            <Empty className="py-12">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <FileText size={20} />
                </EmptyMedia>
                <EmptyTitle>
                  {invoices.length === 0 ? "No invoices yet" : "No invoices match"}
                </EmptyTitle>
                <EmptyDescription>
                  {invoices.length === 0
                    ? "Create your first invoice to start tracking revenue."
                    : "Try adjusting your filters or search."}
                </EmptyDescription>
              </EmptyHeader>
              {invoices.length === 0 && (
                <EmptyContent>
                  <Button onClick={openCreateForm} className="gap-2">
                    <Plus size={16} />
                    Create Invoice
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          )}
        </div>
      </div>

      <DialogTemplate
        open={detailOpen}
        onOpenChange={setDetailOpen}
        title={
          <div className="flex items-center gap-2">
            <span>Invoice {activeInvoice?.id}</span>
            {activeInvoice && (
              <Badge
                variant={
                  activeInvoice.status === "Paid"
                    ? "default"
                    : activeInvoice.status === "Overdue"
                      ? "destructive"
                      : activeInvoice.status === "Sent"
                        ? "secondary"
                        : "outline"
                }
              >
                {activeInvoice.status}
              </Badge>
            )}
          </div>
        }
        size="full"
        className="max-w-3xl"
        contentClassName="p-0"
      >
        {activeInvoice && (
          <InvoiceDetail
            key={activeInvoice.dbId}
            workspaceId={workspaceId}
            invoice={activeInvoice}
            items={localItems}
            savingItems={savingItems}
            business={profile}
            theme={defaults.theme}
            terms={defaults.terms}
            editing={editingDetails}
            editDraft={editDraft}
            savingDetails={savingDetails}
            detailsError={detailsError}
            organizations={organizations}
            projectOptions={projectOptions}
            onChange={updateItem}
            onAdd={handleAddLineItem}
            onRemove={handleRemoveLineItem}
            onSaveItems={handleSaveItems}
            onMarkPaid={markInvoicePaid}
            onRemind={() => void remindInvoice(activeInvoice)}
            onEmail={emailInvoice}
            onDelete={() => confirmDeleteInvoice(activeInvoice)}
            onNotesChange={() => {
              /* Notes are owned by InvoiceDetail's local state. */
            }}
            onSaveNotes={handleSaveNotes}
            onTermsChange={setTerms}
            onStartEdit={handleStartEditDetails}
            onCancelEdit={handleCancelEditDetails}
            onEditDraftChange={handleEditDraftChange}
            onSaveDetails={handleSaveDetails}
            onSend={sendInvoice}
          />
        )}
      </DialogTemplate>

      <ConfirmDialog
        open={deleteState.open}
        onOpenChange={deleteState.setOpen}
        title="Delete invoice"
        description="This action cannot be undone."
        confirmText="Delete"
        destructive
        onConfirm={() => void handleDeleteInvoice()}
      />

      <BusinessProfileDialog
        open={businessDialogOpen}
        onOpenChange={setBusinessDialogOpen}
        profile={profile}
        onSave={setProfile}
      />

    </DashboardShell>
  );
}
