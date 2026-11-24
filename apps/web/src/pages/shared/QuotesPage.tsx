import { useState, useEffect, useCallback, useMemo } from "react";
import {
  Plus,
  Send,
  Save,
  Printer,
  Search,
  FileText,
  Building2,
  Pencil,
  Trash2,
  ClipboardList,
  ListChecks,
  ScrollText,
} from "lucide-react";

import PageLoader from "@/components/PageLoader.tsx";
import ErrorNotice from "@/components/errors/ErrorNotice.tsx";
import FieldError from "@/components/errors/FieldError.tsx";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import { consumeQuoteCreateRequest } from "../../lib/navigationIntents.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardAction } from "@/components/ui/card";
import { PageForm } from "@/components/templates/PageForm.tsx";
import { ComboboxField } from "@/components/templates/ComboboxField.tsx";
import { composerInput, composerPad } from "@/components/templates/composerStyles.ts";
import { SuccessDialog } from "@/components/SuccessDialog.tsx";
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
import { SendPreviewDialog } from "@/components/finance/SendPreviewDialog.tsx";
import { ConfirmDialog } from "@/components/templates/ConfirmDialog.tsx";
import { useDialogState } from "@/lib/hooks/useDialogState.ts";
import { formatDocCurrency, printDocument } from "@/lib/printDocument.ts";
import { useBusinessProfile, type BusinessProfile } from "@/lib/businessProfile.ts";
import { useDocumentDefaults } from "@/lib/documentDefaults.ts";
import { cn } from "@/lib/utils";

import {
  listQuotes,
  getQuoteWithItems,
  createQuote,
  updateQuote,
  saveQuoteItems,
  deleteQuote,
} from "../../lib/repositories/quotes.ts";
import { listOrganizations } from "../../lib/repositories/organizations.ts";
import { listProjects } from "../../lib/repositories/projects.ts";
import type { OrganizationRow } from "../../lib/repositories/organizations.ts";
import { mapQuoteRowToUi, type UiQuote } from "../../lib/mappers.ts";

interface LineItem {
  id: string;
  description: string;
  qty: number;
  unit: string;
  rate: number;
}

function statusVariant(status: string) {
  switch (status.toLowerCase()) {
    case "accepted":
      return "success";
    case "sent":
      return "default";
    case "declined":
      return "destructive";
    case "draft":
    default:
      return "secondary";
  }
}

function calculateTotal(items: LineItem[]) {
  return items.reduce((sum, item) => sum + (Number(item.qty) || 0) * (Number(item.rate) || 0), 0);
}

function formatCurrency(value: number, currency = "USD") {
  return formatDocCurrency(value, currency);
}

function formatDate(isoDate: string) {
  return new Date(isoDate).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

interface QuoteDetailProps {
  quote: UiQuote;
  items: LineItem[];
  profile: BusinessProfile;
  savingNotes: boolean;
  notes: string;
  terms: string;
  editing: boolean;
  editDraft: {
    quote_number: string;
    organization_id: string;
    project_id: string;
    issue_date: string;
    expires_on: string;
  };
  savingDetails: boolean;
  organizations: OrganizationRow[];
  projectOptions: { id: string; name: string }[];
  onChange: (id: string, field: keyof LineItem, value: string | number) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onNotesChange: (value: string) => void;
  onSaveNotes: () => void;
  onTermsChange: (value: string) => void;
  onCancelEdit: () => void;
  onEditDraftChange: (patch: Partial<QuoteDetailProps["editDraft"]>) => void;
  onSaveDetails: () => void;
}

function QuoteDetail({
  quote,
  items,
  profile,
  savingNotes,
  notes,
  terms,
  editing,
  editDraft,
  savingDetails,
  organizations,
  projectOptions,
  onChange,
  onAdd,
  onRemove,
  onNotesChange,
  onSaveNotes,
  onTermsChange,
  onCancelEdit,
  onEditDraftChange,
  onSaveDetails,
}: QuoteDetailProps) {
  const subtotal = calculateTotal(items);
  const vat = subtotal * ((profile.vatRate ?? 15) / 100);
  const total = subtotal + vat;
  const notesChanged = notes !== (quote.notes ?? "");
  const isDraft = quote.status === "Draft";

  return (
    <div className="mx-auto w-full max-w-6xl">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-6">
          {/* ── Quote Details ────────────────────────────── */}
          <Card className="shadow-none border-border/60">
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-none bg-primary/10 text-primary">
                  <ClipboardList size={15} />
                </div>
                <div>
                  <CardTitle className="text-base">Quote details</CardTitle>
                  <CardDescription>
                    {editing && isDraft
                      ? "Changes apply to this draft only."
                      : "Number, client and validity."}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {editing && isDraft ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="edit-quote-number">Quote number</Label>
                      <Input
                        id="edit-quote-number"
                        value={editDraft.quote_number}
                        onChange={(e) => onEditDraftChange({ quote_number: e.target.value })}
                        className={composerInput}
                      />
                    </div>
                    <ComboboxField
                      label="Client"
                      value={editDraft.organization_id}
                      onChange={(v) => onEditDraftChange({ organization_id: v })}
                      options={organizations.map((org) => ({
                        value: org.id,
                        label: org.name,
                      }))}
                      placeholder="Select client"
                      emptyText="No clients found."
                      optional
                      optionalLabel="No client"
                    />
                    <ComboboxField
                      label="Project"
                      value={editDraft.project_id}
                      onChange={(v) => onEditDraftChange({ project_id: v })}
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
                      <Label htmlFor="edit-quote-issue">Issue date</Label>
                      <Input
                        id="edit-quote-issue"
                        type="date"
                        value={editDraft.issue_date}
                        onChange={(e) => onEditDraftChange({ issue_date: e.target.value })}
                        className={composerInput}
                      />
                    </div>
                    <div className="space-y-1.5 sm:col-span-2">
                      <Label htmlFor="edit-quote-expires">Expires on</Label>
                      <Input
                        id="edit-quote-expires"
                        type="date"
                        value={editDraft.expires_on}
                        onChange={(e) => onEditDraftChange({ expires_on: e.target.value })}
                        className={composerInput}
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" size="sm" onClick={onCancelEdit} disabled={savingDetails}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      onClick={onSaveDetails}
                      disabled={savingDetails || !editDraft.quote_number.trim()}
                      className="gap-1.5"
                    >
                      {savingDetails ? "Saving..." : <Save size={14} />}
                      Save Details
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Bill To
                    </p>
                    <p className="mt-1 truncate text-sm font-medium text-foreground" title={quote.client}>
                      {quote.client}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Project
                    </p>
                    <p className="mt-1 truncate text-sm font-medium text-foreground" title={quote.project || "—"}>
                      {quote.project || "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Date Issued
                    </p>
                    <p className="mt-1 text-sm font-medium text-foreground">
                      {formatDate(quote.date)}
                    </p>
                    {quote.expiresOn && (
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        Expires {formatDate(quote.expiresOn)}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* ── Line Items ───────────────────────────────── */}
          <Card className="shadow-none border-border/60">
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-none bg-primary/10 text-primary">
                  <ListChecks size={15} />
                </div>
                <div>
                  <CardTitle className="text-base">Line items</CardTitle>
                  <CardDescription>
                    Services and products included in this quote.
                  </CardDescription>
                </div>
              </div>
              <CardAction>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onAdd}
                  className="h-8 gap-1"
                >
                  <Plus size={14} />
                  Add item
                </Button>
              </CardAction>
            </CardHeader>
            <CardContent>
              <LineItemsEditor
                items={items}
                onChange={onChange}
                onAdd={onAdd}
                onRemove={onRemove}
                showTotals={false}
                bare
              />
            </CardContent>
          </Card>

          {/* ── Additional Info ──────────────────────────── */}
          <Card className="shadow-none border-border/60">
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-none bg-primary/10 text-primary">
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
                  <div className="flex items-center justify-between">
                    <Label htmlFor="quote-notes" className="text-xs font-medium">
                      Notes
                    </Label>
                    {notesChanged && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={onSaveNotes}
                        disabled={savingNotes}
                        className="h-6 text-[11px]"
                      >
                        {savingNotes ? "Saving..." : "Save"}
                      </Button>
                    )}
                  </div>
                  <div className={composerPad}>
                    <Textarea
                      id="quote-notes"
                      rows={3}
                      value={notes}
                      onChange={(e) => onNotesChange(e.target.value)}
                      placeholder="Add any notes visible to the client..."
                      className="min-h-0 resize-y border-0 bg-transparent p-1 text-sm shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
                    />
                  </div>
                  {notesChanged && (
                    <p className="px-1 text-[10px] text-muted-foreground/60">
                      Notes are saved for this draft when you click Save.
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="quote-terms" className="text-xs font-medium">
                    Terms & Conditions
                  </Label>
                  <div className={composerPad}>
                    <Textarea
                      id="quote-terms"
                      rows={3}
                      value={terms}
                      onChange={(e) => onTermsChange(e.target.value)}
                      placeholder="Payment terms, validity, etc."
                      className="min-h-0 resize-y border-0 bg-transparent p-1 text-sm shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
                    />
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* ── Summary ───────────────────────────────────── */}
        <aside className="h-fit space-y-6 lg:sticky lg:top-0">
          <Card className="gap-4 shadow-none border-border/60">
            <CardHeader>
              <CardTitle className="text-base">Estimate total</CardTitle>
              <CardDescription>Includes 15% VAT.</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="space-y-2 text-sm">
                <div className="flex items-center justify-between">
                  <dt className="text-muted-foreground">Subtotal</dt>
                  <dd className="font-medium tabular-nums">{formatCurrency(subtotal, profile.currency || "USD")}</dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-muted-foreground">VAT (15%)</dt>
                  <dd className="font-medium tabular-nums">{formatCurrency(vat, profile.currency || "USD")}</dd>
                </div>
              </dl>
              <Separator className="my-3" />
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-medium">Total</span>
                <span className="text-2xl font-semibold tabular-nums">
                  {formatCurrency(total, profile.currency || "USD")}
                </span>
              </div>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

export default function QuotesPage({ workspaceId }: { workspaceId: string }) {
  const [quotes, setQuotes] = useState<UiQuote[]>([]);
  const [activeQuote, setActiveQuote] = useState<UiQuote | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [localItems, setLocalItems] = useState<LineItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<"all" | "Draft" | "Sent" | "Accepted" | "Declined">("all");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"issued-desc" | "issued-asc" | "amount-desc">("issued-desc");

  const [organizations, setOrganizations] = useState<OrganizationRow[]>([]);
  const [projectOptions, setProjectOptions] = useState<{ id: string; name: string }[]>([]);

  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(() =>
    consumeQuoteCreateRequest()
  );
  const [createError, setCreateError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [draft, setDraft] = useState({
    quote_number: "",
    organization_id: "",
    project_id: "",
    issue_date: new Date().toISOString().slice(0, 10),
    expires_on: new Date(new Date().getTime() + 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10),
  });
  const [draftItems, setDraftItems] = useState<LineItem[]>([
    { id: "new-1", description: "", qty: 1, unit: "Hours", rate: 0 },
  ]);
  const [draftNotes, setDraftNotes] = useState("");

  const { profile, setProfile } = useBusinessProfile();
  const { defaults, setTheme, setTerms } = useDocumentDefaults();
  const [businessDialogOpen, setBusinessDialogOpen] = useState(false);
  const [sendPreviewOpen, setSendPreviewOpen] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [editDraft, setEditDraft] = useState({
    quote_number: "",
    organization_id: "",
    project_id: "",
    issue_date: "",
    expires_on: "",
  });
  const [savingDetails, setSavingDetails] = useState(false);
  const deleteState = useDialogState();
  const [quoteToDelete, setQuoteToDelete] = useState<UiQuote | null>(null);

  const fetchQuotes = useCallback(async () => {
    try {
      setError(null);
      const rows = await listQuotes(workspaceId);
      const mapped: UiQuote[] = [];
      for (const row of rows) {
        const detail = await getQuoteWithItems(row.id);
        mapped.push(mapQuoteRowToUi(row, detail?.items ?? []));
      }
      setQuotes(mapped);
      if (mapped.length > 0 && !activeQuote) {
        setActiveQuote(mapped[0]);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load quotes");
    } finally {
      setLoading(false);
    }
  }, [workspaceId, activeQuote]);

  useAsyncAction(fetchQuotes, [fetchQuotes]);

  const loadFormOptions = useCallback(async () => {
    const [orgs, projs] = await Promise.all([
      listOrganizations(workspaceId),
      listProjects(workspaceId),
    ]);
    setOrganizations(orgs);
    setProjectOptions(projs.map((p) => ({ id: p.id, name: p.name })));
  }, [workspaceId]);

  useAsyncAction(loadFormOptions, [loadFormOptions]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      setLocalItems(activeQuote ? JSON.parse(JSON.stringify(activeQuote.items)) : []);
      setDraftNotes(activeQuote?.notes ?? "");
      setEditingDetails(false);
    }, 0);
    return () => window.clearTimeout(id);
  }, [activeQuote]);

  const updateItem = (id: string, field: keyof LineItem, value: string | number) => {
    setLocalItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: value } : item)),
    );
  };

  const handleAddLineItem = () => {
    setLocalItems([
      ...localItems,
      { id: Date.now().toString(), description: "", qty: 1, unit: "Hours", rate: 0 },
    ]);
  };

  const handleRemoveLineItem = (id: string) => {
    setLocalItems((prev) => prev.filter((item) => item.id !== id));
  };

  const updateDraftItem = (id: string, field: keyof LineItem, value: string | number) => {
    setDraftItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: value } : item)),
    );
  };

  const handleSaveItems = async () => {
    if (!activeQuote) return;
    setSaving(true);
    try {
      const cleaned = localItems
        .filter((item) => item.description.trim().length > 0)
        .map((item) => ({
          description: item.description.trim(),
          qty: Number(item.qty) || 0,
          rate: Number(item.rate) || 0,
          unit: item.unit || null,
        }));
      await saveQuoteItems(workspaceId, activeQuote.dbId, cleaned);
      await fetchQuotes();
      setSuccessMessage("Quote items saved successfully.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save items");
    } finally {
      setSaving(false);
    }
  };

  const openSendPreview = () => {
    if (!activeQuote) return;
    setSendPreviewOpen(true);
  };

  const handleSendToClient = async (_message: string) => {
    if (!activeQuote) return;
    try {
      await updateQuote(activeQuote.dbId, { status: "sent" });
      setSendPreviewOpen(false);
      await fetchQuotes();
      setSuccessMessage("Quote marked as sent.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to update status");
    }
  };

  const openCreateForm = () => {
    setCreateError(null);
    const today = new Date().toISOString().slice(0, 10);
    const plus30 = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    setDraft({
      quote_number: "",
      organization_id: "",
      project_id: "",
      issue_date: today,
      expires_on: plus30,
    });
    setDraftItems([
      { id: `new-${Date.now()}`, description: "", qty: 1, unit: "Hours", rate: 0 },
    ]);
    setDraftNotes("");
    setIsCreateOpen(true);
  };

  const submitCreateQuote = async () => {
    if (!draft.quote_number.trim()) {
      setCreateError("Quote number is required.");
      return;
    }
    const cleanedItems = draftItems
      .filter((item) => item.description.trim().length > 0)
      .map((item) => ({
        description: item.description.trim(),
        qty: Number(item.qty) || 0,
        rate: Number(item.rate) || 0,
        unit: item.unit || null,
      }));
    if (cleanedItems.length === 0) {
      setCreateError("Add at least one line item.");
      return;
    }

    try {
      await createQuote(
        workspaceId,
        {
          quote_number: draft.quote_number.trim(),
          organization_id: draft.organization_id || null,
          project_id: draft.project_id || null,
          issue_date: draft.issue_date,
          expires_on: draft.expires_on || null,
          status: "draft",
          notes: draftNotes || null,
        },
        cleanedItems,
      );
      setIsCreateOpen(false);
      setActiveQuote(null);
      await fetchQuotes();
      setSuccessMessage("Quote created successfully.");
    } catch (err: unknown) {
      setCreateError(err instanceof Error ? err.message : "Failed to create quote");
    }
  };

  const filteredQuotes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return quotes.filter((quote) => {
      if (filter !== "all" && quote.status !== filter) return false;
      if (!q) return true;
      return (
        quote.id.toLowerCase().includes(q) ||
        quote.client.toLowerCase().includes(q) ||
        quote.project.toLowerCase().includes(q)
      );
    });
  }, [quotes, filter, search]);

  const sortedQuotes = useMemo(() => {
    const list = [...filteredQuotes];
    if (sortBy === "amount-desc") {
      return list.sort((a, b) => calculateTotal(b.items) - calculateTotal(a.items));
    }
    if (sortBy === "issued-asc") {
      return list.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    }
    return list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [filteredQuotes, sortBy]);

  const quoteStats = useMemo(() => {
    const draftCount = quotes.filter((q) => q.status === "Draft").length;
    const accepted = quotes.filter((q) => q.status === "Accepted");
    const acceptedTotal = accepted.reduce((sum, q) => sum + calculateTotal(q.items), 0);
    const average = quotes.length
      ? quotes.reduce((sum, q) => sum + calculateTotal(q.items), 0) / quotes.length
      : 0;
    return {
      total: quotes.length,
      draft: draftCount,
      acceptedTotal,
      acceptedCount: accepted.length,
      average,
    };
  }, [quotes]);

  const handleExportPdf = () => {
    if (!activeQuote) return;
    printDocument({
      type: "quote",
      id: activeQuote.id,
      status: activeQuote.status,
      client: activeQuote.client,
      project: activeQuote.project,
      date: activeQuote.date,
      expiryDate: activeQuote.expiresOn,
      items: activeQuote.items.map((item) => ({
        description: item.description,
        qty: item.qty,
        unit: item.unit,
        rate: item.rate,
      })),
      business: profile,
      notes: activeQuote.notes,
      terms: defaults.terms,
      theme: defaults.theme,
    });
  };

  const handleSaveNotes = async () => {
    if (!activeQuote) return;
    setSavingNotes(true);
    try {
      await updateQuote(activeQuote.dbId, { notes: draftNotes });
      await fetchQuotes();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save notes");
    } finally {
      setSavingNotes(false);
    }
  };

  const handleStartEditDetails = () => {
    if (!activeQuote) return;
    setEditDraft({
      quote_number: activeQuote.id,
      organization_id: activeQuote.clientId ?? "",
      project_id: activeQuote.projectId ?? "",
      issue_date: activeQuote.date,
      expires_on: activeQuote.expiresOn ?? "",
    });
    setEditingDetails(true);
  };

  const handleCancelEditDetails = () => {
    setEditingDetails(false);
    setEditDraft({
      quote_number: "",
      organization_id: "",
      project_id: "",
      issue_date: "",
      expires_on: "",
    });
  };

  const handleEditDraftChange = (
    patch: Partial<typeof editDraft>,
  ) => {
    setEditDraft((prev) => ({ ...prev, ...patch }));
  };

  const handleSaveDetails = async () => {
    if (!activeQuote) return;
    const number = editDraft.quote_number.trim();
    if (!number) {
      setError("Quote number is required.");
      return;
    }
    setSavingDetails(true);
    try {
      await updateQuote(activeQuote.dbId, {
        quote_number: number,
        organization_id: editDraft.organization_id || null,
        project_id: editDraft.project_id || null,
        issue_date: editDraft.issue_date,
        expires_on: editDraft.expires_on || null,
      });
      setEditingDetails(false);
      await fetchQuotes();
      setSuccessMessage("Quote details updated.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to update quote details");
    } finally {
      setSavingDetails(false);
    }
  };

  const confirmDeleteQuote = (quote: UiQuote) => {
    setQuoteToDelete(quote);
    deleteState.setOpen(true);
  };

  const handleDeleteQuote = async () => {
    if (!quoteToDelete) return;
    try {
      await deleteQuote(quoteToDelete.dbId);
      if (activeQuote?.dbId === quoteToDelete.dbId) {
        setActiveQuote(null);
      }
      setQuoteToDelete(null);
      deleteState.setOpen(false);
      await fetchQuotes();
      setSuccessMessage("Quote deleted successfully.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to delete quote");
      deleteState.setOpen(false);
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
    const quoteSubtotal = calculateTotal(draftItems);
    const quoteVat = quoteSubtotal * 0.15;
    const quoteTotal = quoteSubtotal + quoteVat;

    const addQuoteItem = () =>
      setDraftItems((prev) => [
        ...prev,
        { id: `new-${Date.now()}`, description: "", qty: 1, unit: "Hours", rate: 0 },
      ]);

    const removeQuoteItem = (id: string) =>
      setDraftItems((prev) => (prev.length === 1 ? prev : prev.filter((i) => i.id !== id)));

    return (
      <PageForm
        title="Create Quote"
        description="Prepare a new estimate for a client."
        onBack={() => setIsCreateOpen(false)}
        footer={
          <div className="flex w-full items-center gap-4">
            <div className="min-w-0 flex-1">
              {createError ? <FieldError>{createError}</FieldError> : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="outline" onClick={() => setIsCreateOpen(false)}>
                Cancel
              </Button>
              <Button onClick={submitCreateQuote} className="gap-1.5">
                Create Quote
              </Button>
            </div>
          </div>
        }
      >
        <div className="mx-auto w-full max-w-6xl">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="min-w-0 space-y-6">
              {/* ── Quote Details ────────────────────────────── */}
              <Card>
                <CardHeader>
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-none bg-primary/10 text-primary">
                      <ClipboardList size={15} />
                    </div>
                    <div>
                      <CardTitle className="text-base">Quote details</CardTitle>
                      <CardDescription>
                        Number, client and validity.
                      </CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="quote-number">Quote number</Label>
                      <Input
                        id="quote-number"
                        placeholder="e.g. EST-2026-053"
                        value={draft.quote_number}
                        onChange={(e) => setDraft({ ...draft, quote_number: e.target.value })}
                      />
                    </div>
                    <ComboboxField
                      label="Client"
                      value={draft.organization_id}
                      onChange={(v) => setDraft({ ...draft, organization_id: v })}
                      options={organizations.map((org) => ({
                        value: org.id,
                        label: org.name,
                      }))}
                      placeholder="Select client"
                      emptyText="No clients found."
                    />
                    <ComboboxField
                      label="Project"
                      value={draft.project_id}
                      onChange={(v) => setDraft({ ...draft, project_id: v })}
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
                      <Label htmlFor="quote-issue">Issue date</Label>
                      <Input
                        id="quote-issue"
                        type="date"
                        value={draft.issue_date}
                        onChange={(e) => setDraft({ ...draft, issue_date: e.target.value })}
                      />
                    </div>
                    <div className="space-y-1.5 sm:col-span-2">
                      <Label htmlFor="quote-expires">Expires on</Label>
                      <Input
                        id="quote-expires"
                        type="date"
                        placeholder="Expires on"
                        value={draft.expires_on}
                        onChange={(e) => setDraft({ ...draft, expires_on: e.target.value })}
                      />
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* ── Line Items ───────────────────────────────── */}
              <Card>
                <CardHeader>
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-none bg-primary/10 text-primary">
                      <ListChecks size={15} />
                    </div>
                    <div>
                      <CardTitle className="text-base">Line items</CardTitle>
                      <CardDescription>
                        Services and products included in this quote.
                      </CardDescription>
                    </div>
                  </div>
                  <CardAction>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={addQuoteItem}
                      className="h-8 gap-1"
                    >
                      <Plus size={14} />
                      Add item
                    </Button>
                  </CardAction>
                </CardHeader>
                <CardContent>
                  <LineItemsEditor
                    items={draftItems}
                    onChange={updateDraftItem}
                    onAdd={addQuoteItem}
                    onRemove={removeQuoteItem}
                    bare
                  />
                </CardContent>
              </Card>

              {/* ── Additional Info ──────────────────────────── */}
              <Card>
                <CardHeader>
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-none bg-primary/10 text-primary">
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
                      <Label htmlFor="create-notes">Notes</Label>
                      <Textarea
                        id="create-notes"
                        rows={3}
                        value={draftNotes}
                        onChange={(e) => setDraftNotes(e.target.value)}
                        placeholder="Notes visible to the client"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="create-terms">Terms & Conditions</Label>
                      <Textarea
                        id="create-terms"
                        rows={3}
                        value={defaults.terms}
                        onChange={(e) => setTerms(e.target.value)}
                        placeholder="Payment terms, validity, etc."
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
                  <CardTitle className="text-base">Estimate total</CardTitle>
                  <CardDescription>Includes 15% VAT.</CardDescription>
                </CardHeader>
                <CardContent>
                  <dl className="space-y-2 text-sm">
                    <div className="flex items-center justify-between">
                      <dt className="text-muted-foreground">Subtotal</dt>
                      <dd className="font-medium tabular-nums">
                        {formatCurrency(quoteSubtotal, profile.currency || "USD")}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-muted-foreground">VAT (15%)</dt>
                      <dd className="font-medium tabular-nums">
                        {formatCurrency(quoteVat, profile.currency || "USD")}
                      </dd>
                    </div>
                  </dl>
                  <Separator className="my-3" />
                  <div className="flex items-baseline justify-between">
                    <span className="text-sm font-medium">Total</span>
                    <span className="text-2xl font-semibold tabular-nums">
                      {formatCurrency(quoteTotal, profile.currency || "USD")}
                    </span>
                  </div>
                  <div className="mt-4 border-t pt-4">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      Prepared by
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
        </div>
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

  if (detailOpen && activeQuote) {
    const isDraft = activeQuote.status === "Draft";
    return (
      <PageForm
        title={
          <span className="inline-flex items-center gap-2">
            Quote {activeQuote.id}
            <Badge variant={statusVariant(activeQuote.status)} className="capitalize">
              {activeQuote.status}
            </Badge>
          </span>
        }
        description={
          <>
            Issued {formatDate(activeQuote.date)}
            {activeQuote.expiresOn && <> · Expires {formatDate(activeQuote.expiresOn)}</>}
          </>
        }
        onBack={() => setDetailOpen(false)}
        footer={
          <div className="flex w-full items-center gap-2">
            <div className="min-w-0 flex-1">
              {error ? <FieldError>{error}</FieldError> : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {isDraft && !editingDetails && (
                <Button variant="outline" onClick={handleStartEditDetails} className="gap-1.5">
                  <Pencil size={14} />
                  Edit
                </Button>
              )}
              <Button variant="outline" onClick={handleSaveItems} disabled={saving} className="gap-1.5">
                {saving ? "Saving..." : <Save size={14} />}
                Save
              </Button>
              <Button variant="outline" onClick={handleExportPdf} className="gap-1.5">
                <Printer size={14} />
                Print
              </Button>
              {isDraft && (
                <Button onClick={openSendPreview} className="gap-1.5">
                  <Send size={14} />
                  Send
                </Button>
              )}
              {isDraft && (
                <Button
                  variant="outline"
                  onClick={() => confirmDeleteQuote(activeQuote)}
                  className="gap-1.5 text-destructive hover:text-destructive"
                  aria-label="Delete quote"
                >
                  <Trash2 size={14} />
                  Delete
                </Button>
              )}
            </div>
          </div>
        }
      >
        <QuoteDetail
          quote={activeQuote}
          items={localItems}
          profile={profile}
          savingNotes={savingNotes}
          notes={draftNotes}
          terms={defaults.terms}
          editing={editingDetails}
          editDraft={editDraft}
          savingDetails={savingDetails}
          organizations={organizations}
          projectOptions={projectOptions}
          onChange={updateItem}
          onAdd={handleAddLineItem}
          onRemove={handleRemoveLineItem}
          onNotesChange={setDraftNotes}
          onSaveNotes={handleSaveNotes}
          onTermsChange={setTerms}
          onCancelEdit={handleCancelEditDetails}
          onEditDraftChange={handleEditDraftChange}
          onSaveDetails={handleSaveDetails}
        />
      </PageForm>
    );
  }

  return (
    <DashboardShell className="w-full max-w-full">
      <DashboardHeader
        className="print:hidden"
        title="Quotes"
        subtitle="Manage estimates, compute surveying fees, and issue proposals"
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
            <Button onClick={openCreateForm} className="gap-2">
              <Plus size={16} />
              Create Quote
            </Button>
          </div>
        }
      />

      {error ? (
        <ErrorNotice tone="danger">
          {error}
        </ErrorNotice>
      ) : null}

      <MetricStrip
        className="print:hidden"
        metrics={[
          {
            label: "Total Quotes",
            value: quoteStats.total.toString(),
            tone: "purple",
            icon: <FileText size={18} />,
          },
          {
            label: "Drafts",
            value: quoteStats.draft.toString(),
            tone: "warning",
            icon: <FileText size={18} />,
          },
          {
            label: "Accepted Value",
            value: formatCurrency(quoteStats.acceptedTotal, profile.currency || "USD"),
            subtext: `${quoteStats.acceptedCount} ${
              quoteStats.acceptedCount === 1 ? "quote" : "quotes"
            }`,
            tone: "success",
            icon: <FileText size={18} />,
          },
          {
            label: "Average Quote",
            value: formatCurrency(quoteStats.average, profile.currency || "USD"),
            tone: "info",
            icon: <FileText size={18} />,
          },
        ]}
      />

      <div className="flex flex-wrap items-center gap-2">
        {(["all", "Draft", "Sent", "Accepted", "Declined"] as const).map((f) => (
          <Button
            key={f}
            variant={filter === f ? "default" : "outline"}
            size="sm"
            onClick={() => setFilter(f)}
          >
            {f === "all" ? "All Quotes" : f}
          </Button>
        ))}
        <div className="relative w-full sm:flex-1 sm:min-w-0 max-w-md">
          <Search
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            placeholder="Search quote, client, project..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <Select value={sortBy} onValueChange={(v) => setSortBy(v as typeof sortBy)}>
          <SelectTrigger className="w-full sm:w-[150px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="issued-desc">Newest first</SelectItem>
            <SelectItem value="issued-asc">Oldest first</SelectItem>
            <SelectItem value="amount-desc">Highest total</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="min-h-0 overflow-visible rounded-lg border border-border/60 bg-card pb-[env(safe-area-inset-bottom,0px)] sm:min-h-[min(600px,calc(100dvh-22rem))] sm:max-h-[min(600px,calc(100dvh-22rem))] sm:overflow-y-auto">
        <div className="flex flex-col overflow-visible sm:h-full sm:overflow-y-auto">
          {sortedQuotes.map((quote) => {
            const total = calculateTotal(quote.items);
            return (
              <button
                key={quote.dbId}
                type="button"
                onClick={() => {
                  setActiveQuote(quote);
                  setDetailOpen(true);
                }}
                className={cn(
                  "w-full text-left px-4 py-3 border-b last:border-b-0 transition-colors hover:bg-muted/50",
                  activeQuote?.dbId === quote.dbId && "bg-muted",
                )}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-sm font-semibold truncate" title={quote.id}>{quote.id}</span>
                  <Badge variant={statusVariant(quote.status)}>{quote.status}</Badge>
                </div>
                <div className="text-xs text-muted-foreground truncate" title={quote.client}>{quote.client}</div>
                <div className="text-xs text-muted-foreground truncate" title={quote.project}>{quote.project}</div>
                <div className="flex items-center justify-between mt-2 text-xs">
                  <span className="text-muted-foreground">{formatDate(quote.date)}</span>
                  <span className="font-semibold">{formatCurrency(total, profile.currency || "USD")}</span>
                </div>
              </button>
            );
          })}
          {sortedQuotes.length === 0 && (
            <div className="p-8 text-center text-sm text-muted-foreground">
              <p className="font-medium text-foreground">
                {quotes.length === 0 ? "No quotes yet" : "No quotes match"}
              </p>
              <p>
                {quotes.length === 0
                  ? "Create your first quote to start tracking estimates."
                  : "Try adjusting your filters or search."}
              </p>
              {quotes.length === 0 && (
                <Button onClick={openCreateForm} className="mt-4">
                  Create Quote
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      <BusinessProfileDialog
        open={businessDialogOpen}
        onOpenChange={setBusinessDialogOpen}
        profile={profile}
        onSave={setProfile}
      />

      {activeQuote && (
        <SendPreviewDialog
          open={sendPreviewOpen}
          onOpenChange={setSendPreviewOpen}
          documentId={activeQuote.id}
          clientName={activeQuote.client}
          documentType="quote"
          onSend={handleSendToClient}
        />
      )}

      <ConfirmDialog
        open={deleteState.open}
        onOpenChange={deleteState.setOpen}
        title="Delete quote"
        description="This action cannot be undone."
        confirmText="Delete"
        destructive
        onConfirm={() => void handleDeleteQuote()}
      />

      <SuccessDialog
        open={!!successMessage}
        onOpenChange={() => setSuccessMessage(null)}
        message={successMessage ?? ""}
      />
    </DashboardShell>
  );
}
