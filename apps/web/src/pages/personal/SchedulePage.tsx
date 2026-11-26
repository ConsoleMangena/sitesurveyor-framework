import { useMemo, useState, useCallback } from "react";
import {
  Plus,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  MapPin,
  Calendar as CalendarIcon,
  CalendarPlus,
  Search,
  X,
  FileText,
} from "lucide-react";

import PageLoader from "@/components/PageLoader.tsx";
import ErrorNotice from "@/components/errors/ErrorNotice.tsx";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import {
  downloadTextFile,
  durationMinutesOf,
  icsDateFromParts,
  toIcsEvent,
} from "../../lib/share/shareLinks.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { PageForm } from "@/components/templates/PageForm.tsx";
import { SuccessDialog } from "@/components/SuccessDialog.tsx";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DashboardHeader, DashboardShell } from "@/components/dashboard/DashboardShell.tsx";
import { DashboardCard } from "@/components/dashboard/DashboardCard.tsx";
import { KpiCard, KpiGrid } from "@/components/dashboard/KpiCard.tsx";
import { TodaysSchedule } from "@/components/dashboard/TodaysSchedule.tsx";
import { cn } from "@/lib/utils";
import { EVENT_TYPE_LABELS as TYPE_LABELS } from "@/lib/jobEventTypes.ts";

import {
  listJobEvents,
  createJobEvent,
  updateJobEvent,
  deleteJobEvent,
} from "../../lib/repositories/jobEvents.ts";
import type { JobEventRow } from "../../lib/repositories/jobEvents.ts";

const WEEK_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTH_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type TypeFilter = "all" | "boundary" | "topo" | "construction" | "pegging" | "other";
type ViewMode = "week" | "month";

const startOfWeekMonday = (d: Date) => {
  const copy = new Date(d);
  const day = copy.getDay();
  const diff = (day + 6) % 7;
  copy.setHours(0, 0, 0, 0);
  copy.setDate(copy.getDate() - diff);
  return copy;
};

const toIsoDate = (d: Date) => d.toISOString().slice(0, 10);

const addDays = (d: Date, days: number) => {
  const copy = new Date(d);
  copy.setDate(copy.getDate() + days);
  return copy;
};

const formatDate = (isoDate: string) =>
  new Date(isoDate).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

const typeVariant: Record<string, "default" | "secondary" | "destructive" | "outline" | "warning" | "success" | "purple"> = {
  boundary: "purple",
  topo: "default",
  construction: "warning",
  pegging: "success",
  other: "secondary",
};

const typeBgClass: Record<string, string> = {
  boundary: "bg-violet-500/15 text-violet-700 dark:text-violet-400 border-violet-500/30",
  topo: "bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30",
  construction: "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30",
  pegging: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
  other: "bg-slate-500/15 text-slate-700 dark:text-slate-400 border-slate-500/30",
};

const typeDotClass: Record<string, string> = {
  boundary: "bg-violet-500",
  topo: "bg-blue-500",
  construction: "bg-amber-500",
  pegging: "bg-emerald-500",
  other: "bg-slate-400",
};

function formatDuration(start: string | null, end: string | null): string {
  if (!start || !end) return "";
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  const diffMin = (eh * 60 + em) - (sh * 60 + sm);
  if (diffMin <= 0) return "";
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

interface SchedulePageProps {
  workspaceId: string;
}

function EventDetail({
  event,
  onEdit,
  onDelete,
  onExportIcs,
}: {
  event: JobEventRow;
  onEdit: (event: JobEventRow) => void;
  onDelete: () => void;
  onExportIcs: (event: JobEventRow) => void;
}) {
  return (
    <div className="space-y-4 p-6">
      <Badge variant={typeVariant[event.event_type] ?? "secondary"}>
        {TYPE_LABELS[event.event_type] ?? event.event_type}
      </Badge>
      <div>
        <h3 className="text-lg font-semibold">{event.title}</h3>
        <p className="text-sm text-muted-foreground">{event.location ?? ""}</p>
      </div>
      <div className="space-y-2 text-sm">
        <div className="flex justify-between">
          <span className="text-muted-foreground">Date</span>
          <span>{formatDate(event.event_date)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted-foreground">Time</span>
          <span>
            {event.start_time ?? "—"}
            {event.end_time ? ` – ${event.end_time}` : ""}
            {formatDuration(event.start_time, event.end_time)
              ? ` (${formatDuration(event.start_time, event.end_time)})`
              : ""}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted-foreground">Location</span>
          <span className="text-right max-w-[60%] truncate" title={event.location ?? undefined}>
            {event.location ?? "—"}
          </span>
        </div>
      </div>
      <div>
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Notes
        </span>
        <p className="text-sm text-muted-foreground mt-1">{event.notes ?? "No notes."}</p>
      </div>
      <div className="flex flex-wrap gap-2 pt-2">
        <Button variant="outline" size="sm" onClick={() => onEdit(event)}>
          Edit
        </Button>
        <Button variant="outline" size="sm" onClick={onDelete}>
          Delete
        </Button>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => onExportIcs(event)}>
          <CalendarPlus size={14} aria-hidden="true" />
          Add to calendar
        </Button>
      </div>
    </div>
  );
}

export default function SchedulePage({ workspaceId }: SchedulePageProps) {
  const today = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);
  const todayStr = toIsoDate(today);

  const [events, setEvents] = useState<JobEventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [weekOffset, setWeekOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<"create" | "edit">("create");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("week");
  const [monthDate, setMonthDate] = useState(() => new Date(today));
  const [draft, setDraft] = useState({
    id: "",
    title: "",
    location: "",
    event_date: todayStr,
    start_time: "08:00",
    end_time: "",
    event_type: "other",
    notes: "",
  });

  const fetchEvents = useCallback(async () => {
    try {
      setError(null);
      const data = await listJobEvents(workspaceId);
      setEvents(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load events");
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useAsyncAction(fetchEvents, [fetchEvents]);

  const weekStart = useMemo(
    () => addDays(startOfWeekMonday(today), weekOffset * 7),
    [today, weekOffset],
  );
  const weekDates = useMemo(
    () => Array.from({ length: 7 }, (_, i) => toIsoDate(addDays(weekStart, i))),
    [weekStart],
  );

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events.filter((e) => {
      if (typeFilter !== "all" && e.event_type !== typeFilter) return false;
      if (!q) return true;
      return [e.title, e.location ?? "", e.notes ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [events, search, typeFilter]);

  const scheduleStats = useMemo(() => {
    const upcoming = events.filter((e) => e.event_date >= todayStr).length;
    const weekEnd = toIsoDate(addDays(startOfWeekMonday(today), 7));
    const thisWeek = events.filter(
      (e) => e.event_date >= toIsoDate(startOfWeekMonday(today)) && e.event_date < weekEnd,
    ).length;
    return { upcoming, thisWeek, total: events.length, filtered: filteredEvents.length };
  }, [events, todayStr, today, filteredEvents]);

  const selectedEvent = selectedEventId ? (events.find((e) => e.id === selectedEventId) ?? null) : null;

  const openCreate = (defaultDate?: string) => {
    setModalMode("create");
    setFormError(null);
    setDraft({
      id: "",
      title: "",
      location: "",
      event_date: defaultDate ?? todayStr,
      start_time: "08:00",
      end_time: "",
      event_type: "other",
      notes: "",
    });
    setIsModalOpen(true);
  };

  /** Downloads one schedule event as an .ics the crew can add to any calendar app. */
  const exportEventIcs = (event: JobEventRow) => {
    const start = icsDateFromParts(event.event_date, event.start_time) ?? new Date();
    const slug = event.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "event";
    downloadTextFile(
      `${slug}-${event.event_date}.ics`,
      toIcsEvent({
        uid: `${event.id}@sitesurveyor`,
        title: event.title,
        description: event.notes ?? undefined,
        location: event.location ?? undefined,
        start,
        durationMinutes: durationMinutesOf(event.start_time, event.end_time),
      }),
      "text/calendar;charset=utf-8;",
    );
  };

  const openEdit = (ev: JobEventRow) => {
    setModalMode("edit");
    setFormError(null);
    setDraft({
      id: ev.id,
      title: ev.title,
      location: ev.location ?? "",
      event_date: ev.event_date,
      start_time: ev.start_time ?? "08:00",
      end_time: ev.end_time ?? "",
      event_type: ev.event_type,
      notes: ev.notes ?? "",
    });
    setIsModalOpen(true);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft.title.trim()) {
      setFormError("Title is required.");
      return;
    }
    if (!draft.event_date || !draft.start_time) {
      setFormError("Date and time are required.");
      return;
    }
    setFormError(null);
    setSubmitting(true);

    try {
      if (modalMode === "edit" && draft.id) {
        await updateJobEvent(draft.id, {
          title: draft.title.trim(),
          location: draft.location.trim() || null,
          event_date: draft.event_date,
          start_time: draft.start_time,
          end_time: draft.end_time || null,
          event_type: draft.event_type,
          notes: draft.notes.trim() || null,
        });
        setSelectedEventId(draft.id);
      } else {
        const created = await createJobEvent(workspaceId, {
          title: draft.title.trim(),
          location: draft.location.trim() || null,
          event_date: draft.event_date,
          start_time: draft.start_time,
          end_time: draft.end_time || null,
          event_type: draft.event_type,
          notes: draft.notes.trim() || null,
        });
        setSelectedEventId(created.id);
      }
      setIsModalOpen(false);
      await fetchEvents();
      setSuccessMessage(modalMode === "edit" ? "Event updated successfully." : "Event created successfully.");
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : "Failed to save event");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedEvent) return;
    if (!window.confirm("Delete this event?")) return;
    try {
      await deleteJobEvent(selectedEvent.id);
      setSelectedEventId(null);
      await fetchEvents();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to delete event");
    }
  };

  // Month calendar helpers
  const monthYear = monthDate.getFullYear();
  const monthNum = monthDate.getMonth();
  const firstOfMonth = new Date(monthYear, monthNum, 1);
  const lastOfMonth = new Date(monthYear, monthNum + 1, 0);
  const startDay = (firstOfMonth.getDay() + 6) % 7;
  const totalDays = lastOfMonth.getDate();

  const monthCells = (() => {
    const cells: { date: string; dayNum: number; outside: boolean }[] = [];
    const prevMonthLast = new Date(monthYear, monthNum, 0).getDate();
    for (let i = startDay - 1; i >= 0; i--) {
      const d = new Date(monthYear, monthNum - 1, prevMonthLast - i);
      cells.push({ date: toIsoDate(d), dayNum: prevMonthLast - i, outside: true });
    }
    for (let d = 1; d <= totalDays; d++) {
      const date = new Date(monthYear, monthNum, d);
      cells.push({ date: toIsoDate(date), dayNum: d, outside: false });
    }
    const remaining = 42 - cells.length;
    for (let i = 1; i <= remaining; i++) {
      const d = new Date(monthYear, monthNum + 1, i);
      cells.push({ date: toIsoDate(d), dayNum: i, outside: true });
    }
    return cells;
  })();

  if (loading) {
    return (
      <div className="w-full max-w-full p-6">
        <PageLoader />
      </div>
    );
  }

  if (isModalOpen) {
    return (
      <PageForm
        title={modalMode === "edit" ? "Edit Event" : "New Event"}
        description="Plan a site visit or appointment."
        onBack={() => setIsModalOpen(false)}
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setIsModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="schedule-event-form" disabled={submitting}>
              {submitting ? "Saving..." : "Save"}
            </Button>
          </>
        }
      >
        <form
          id="schedule-event-form"
          onSubmit={handleSubmit}
          className="mx-auto w-full max-w-6xl"
        >
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="min-w-0 space-y-6">
              {formError && (
                <Alert variant="destructive">
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              )}

              <Card>
                <CardHeader>
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-none bg-primary/10 text-primary">
                      <MapPin size={15} />
                    </div>
                    <div>
                      <CardTitle className="text-base">Basic details</CardTitle>
                      <CardDescription>Title and location.</CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="event-title">
                        Title <span className="text-destructive">*</span>
                      </Label>
                      <Input
                        id="event-title"
                        placeholder="Event title"
                        value={draft.title}
                        onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="event-location">Location</Label>
                      <div className="relative">
                        <MapPin size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          id="event-location"
                          placeholder="Site or address"
                          value={draft.location}
                          onChange={(e) => setDraft((prev) => ({ ...prev, location: e.target.value }))}
                          className="pl-9"
                        />
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-none bg-primary/10 text-primary">
                      <Clock size={15} />
                    </div>
                    <div>
                      <CardTitle className="text-base">Schedule</CardTitle>
                      <CardDescription>Type, date, and time.</CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="event-type">Type</Label>
                      <Select
                        value={draft.event_type}
                        onValueChange={(val) => setDraft((prev) => ({ ...prev, event_type: val }))}
                      >
                        <SelectTrigger id="event-type">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="boundary">{TYPE_LABELS.boundary}</SelectItem>
                          <SelectItem value="topo">{TYPE_LABELS.topo}</SelectItem>
                          <SelectItem value="construction">{TYPE_LABELS.construction}</SelectItem>
                          <SelectItem value="pegging">{TYPE_LABELS.pegging}</SelectItem>
                          <SelectItem value="other">{TYPE_LABELS.other}</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="event-date">
                        Date <span className="text-destructive">*</span>
                      </Label>
                      <Input
                        id="event-date"
                        type="date"
                        value={draft.event_date}
                        onChange={(e) => setDraft((prev) => ({ ...prev, event_date: e.target.value }))}
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="event-start">
                        Start <span className="text-destructive">*</span>
                      </Label>
                      <Input
                        id="event-start"
                        type="time"
                        value={draft.start_time}
                        onChange={(e) => setDraft((prev) => ({ ...prev, start_time: e.target.value }))}
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="event-end">End</Label>
                      <Input
                        id="event-end"
                        type="time"
                        placeholder="End time"
                        value={draft.end_time}
                        onChange={(e) => setDraft((prev) => ({ ...prev, end_time: e.target.value }))}
                      />
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-none bg-primary/10 text-primary">
                      <FileText size={15} />
                    </div>
                    <div>
                      <CardTitle className="text-base">Notes</CardTitle>
                      <CardDescription>Optional details or descriptions.</CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-1.5">
                    <Label htmlFor="event-notes">Notes</Label>
                    <Textarea
                      id="event-notes"
                      rows={3}
                      placeholder="Add any extra details..."
                      value={draft.notes}
                      onChange={(e) => setDraft((prev) => ({ ...prev, notes: e.target.value }))}
                    />
                  </div>
                </CardContent>
              </Card>
            </div>

            <aside className="h-fit space-y-6 lg:sticky lg:top-0">
              <Card className="gap-4">
                <CardHeader>
                  <CardTitle className="text-base">Event summary</CardTitle>
                  <CardDescription>Summary at a glance.</CardDescription>
                </CardHeader>
                <CardContent>
                  <dl className="space-y-2 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-muted-foreground">Type</dt>
                      <dd className="truncate font-medium">
                        {TYPE_LABELS[draft.event_type] ?? draft.event_type}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-muted-foreground">Date</dt>
                      <dd className="truncate font-medium">
                        {draft.event_date ? formatDate(draft.event_date) : "—"}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-muted-foreground">Start</dt>
                      <dd className="truncate font-medium">{draft.start_time || "—"}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-muted-foreground">End</dt>
                      <dd className="truncate font-medium">
                        {draft.end_time || "—"}
                        {formatDuration(draft.start_time, draft.end_time)
                          ? ` (${formatDuration(draft.start_time, draft.end_time)})`
                          : ""}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-muted-foreground">Location</dt>
                      <dd className="truncate font-medium">{draft.location || "—"}</dd>
                    </div>
                  </dl>
                </CardContent>
              </Card>
            </aside>
          </div>
        </form>
      </PageForm>
    );
  }

  return (
    <DashboardShell className="w-full max-w-full">
      <DashboardHeader
        title="My Schedule"
        subtitle="Weekly site visits, lodgements, and appointments"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Tabs value={viewMode} onValueChange={(v) => setViewMode(v as ViewMode)}>
              <TabsList className="flex-wrap h-auto">
                <TabsTrigger value="week">Week</TabsTrigger>
                <TabsTrigger value="month">Month</TabsTrigger>
              </TabsList>
            </Tabs>
            <Button onClick={() => openCreate()} className="gap-2">
              <Plus size={16} />
              New Event
            </Button>
          </div>
        }
      />

      {error ? (
        <ErrorNotice tone="danger">
          {error}
        </ErrorNotice>
      ) : null}

      <KpiGrid>
        <KpiCard
          title="Total events"
          value={scheduleStats.total.toString()}
          subtext="all time"
          icon={<CalendarIcon className="size-4" />}
        />
        <KpiCard
          title="This week"
          value={scheduleStats.thisWeek.toString()}
          tone="primary"
          icon={<CalendarDays className="size-4" />}
        />
        <KpiCard
          title="Upcoming"
          value={scheduleStats.upcoming.toString()}
          subtext="from today"
          tone="info"
          icon={<Clock className="size-4" />}
        />
        <KpiCard
          title="Shown"
          value={scheduleStats.filtered.toString()}
          subtext="matching filters"
          icon={<Search className="size-4" />}
        />
      </KpiGrid>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 rounded-none border">
          <Button variant="ghost" size="icon" onClick={() => setWeekOffset((v) => v - 1)} disabled={viewMode !== "week"}>
            <ChevronLeft size={18} />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => (viewMode === "week" ? setWeekOffset(0) : setMonthDate(new Date(today)))}>
            Today
          </Button>
          <Button variant="ghost" size="icon" onClick={() => setWeekOffset((v) => v + 1)} disabled={viewMode !== "week"}>
            <ChevronRight size={18} />
          </Button>
          <span className="px-2 text-sm text-muted-foreground min-w-[140px]">
            {viewMode === "week"
              ? `Week of ${new Date(weekDates[0]).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}`
              : monthDate.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-52">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search schedule..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-8 pr-7 h-9"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-1 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>
          <div className="inline-flex flex-wrap gap-1">
            {(["all", "boundary", "topo", "construction", "pegging", "other"] as const).map((t) => (
              <Button
                key={t}
                variant={typeFilter === t ? "default" : "outline"}
                size="sm"
                onClick={() => setTypeFilter(t)}
              >
                {t === "all" ? "All" : TYPE_LABELS[t]}
              </Button>
            ))}
          </div>
          <Badge variant="outline">{filteredEvents.length} event{filteredEvents.length === 1 ? "" : "s"}</Badge>
        </div>
      </div>

      {viewMode === "week" ? (
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-4 lg:h-[600px]">
          <Card className="border-border/60 overflow-hidden flex flex-col">
            <CardContent className="p-0 flex-1 overflow-auto">
              <div className="grid grid-cols-1 md:grid-cols-7 md:h-full divide-y md:divide-y-0 md:divide-x">
                {weekDates.map((date, i) => {
                  const dayEvents = filteredEvents
                    .filter((e) => e.event_date === date)
                    .sort((a, b) => (a.start_time ?? "").localeCompare(b.start_time ?? ""));
                  const isTodayDate = date === todayStr;
                  const dayNum = new Date(date).getDate();
                  return (
                    <div
                      key={date}
                      className={cn(
                        "flex flex-col md:h-full md:min-h-[320px] p-3 gap-2",
                        isTodayDate && "bg-muted/40",
                      )}
                    >
                      <div className="flex items-center justify-between py-1 md:block md:text-center md:py-2">
                        <div className="text-xs text-muted-foreground uppercase tracking-wide">{WEEK_DAYS[i]}</div>
                        <div
                          className={cn(
                            "text-lg font-semibold leading-none md:mt-0.5",
                            isTodayDate && "text-primary",
                          )}
                        >
                          {dayNum}
                        </div>
                      </div>
                      <div className="flex-1 space-y-1.5">
                        {dayEvents.map((ev) => (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={() => {
                              setSelectedEventId(ev.id);
                              setMobileDetailOpen(true);
                            }}
                            className={cn(
                              "w-full text-left rounded-none border px-2 py-2 md:py-1.5 text-xs transition-all hover:shadow-sm",
                              typeBgClass[ev.event_type] ?? typeBgClass.other,
                              selectedEventId === ev.id && "ring-2 ring-primary ring-offset-1",
                            )}
                            title={`${TYPE_LABELS[ev.event_type] ?? ev.event_type} · ${ev.start_time ?? ""}${ev.end_time ? `–${ev.end_time}` : ""} · ${ev.location ?? "No location"}`}
                          >
                            <div className="font-semibold truncate">{ev.start_time ?? ""}</div>
                            <div className="truncate">{ev.title}</div>
                          </button>
                        ))}
                        {dayEvents.length === 0 && (
                          <div className="text-xs text-muted-foreground text-center py-4">No events</div>
                        )}
                        <Button variant="ghost" size="sm" className="w-full h-8 md:h-7 text-xs" onClick={() => openCreate(date)}>
                          + Add
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          <div className="hidden lg:flex lg:flex-col gap-4 overflow-auto">
            <TodaysSchedule events={events} maxItems={5} />

            <DashboardCard
              title="Event Details"
              icon={<CalendarIcon size={16} />}
              contentClassName="p-0"
            >
              {selectedEvent ? (
                <EventDetail
                  event={selectedEvent}
                  onEdit={openEdit}
                  onDelete={handleDelete}
                  onExportIcs={exportEventIcs}
                />
              ) : (
                <div className="flex flex-col items-center justify-center text-muted-foreground gap-3 text-center p-6 min-h-[200px]">
                  <CalendarIcon size={40} />
                  <h3 className="text-base font-semibold text-foreground">
                    {filteredEvents.length === 0 ? "No events match" : "Select an Event"}
                  </h3>
                  <p className="text-sm">
                    {filteredEvents.length === 0
                      ? "Try changing filters or add a new event."
                      : "Click on any scheduled event to see details."}
                  </p>
                  {filteredEvents.length === 0 && (
                    <Button size="sm" onClick={() => openCreate()}>New Event</Button>
                  )}
                </div>
              )}
            </DashboardCard>

            <DashboardCard title="Upcoming" icon={<Clock size={16} />}>
              {(() => {
                const future = events
                  .filter((e) => e.event_date >= todayStr)
                  .sort((a, b) =>
                    a.event_date.localeCompare(b.event_date) ||
                    (a.start_time ?? "").localeCompare(b.start_time ?? ""),
                  )
                  .slice(0, 5);
                return future.length === 0 ? (
                  <div className="py-6 text-center text-sm text-muted-foreground">
                    No upcoming events.
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {future.map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => {
                          setSelectedEventId(ev.id);
                          setMobileDetailOpen(true);
                        }}
                        className="flex items-start gap-3 rounded-none border border-border/60 bg-card p-2.5 text-left transition-colors hover:bg-muted/60"
                      >
                        <div className="flex w-12 shrink-0 flex-col items-center justify-center rounded-none bg-muted py-1.5">
                          <span className="text-[10px] font-semibold uppercase text-muted-foreground">
                            {new Date(ev.event_date).toLocaleDateString("en-US", { month: "short" })}
                          </span>
                          <span className="text-base font-bold leading-none text-foreground">
                            {new Date(ev.event_date).getDate()}
                          </span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-foreground">{ev.title}</p>
                          <p className="text-xs text-muted-foreground">
                            {ev.start_time ? `${ev.start_time.slice(0, 5)}` : "All day"}
                            {ev.location ? ` · ${ev.location}` : ""}
                          </p>
                        </div>
                        <Badge
                          variant="outline"
                          className={cn(
                            "shrink-0 text-[10px] uppercase",
                            typeBgClass[ev.event_type] ?? typeBgClass.other,
                          )}
                        >
                          {TYPE_LABELS[ev.event_type] ?? ev.event_type}
                        </Badge>
                      </button>
                    ))}
                  </div>
                );
              })()}
            </DashboardCard>
          </div>

        <Sheet open={mobileDetailOpen} onOpenChange={setMobileDetailOpen}>
          <SheetContent side="bottom" className="h-[92vh] p-0 flex flex-col">
            <SheetHeader className="border-b p-4 text-left">
              <SheetTitle>Event Details</SheetTitle>
            </SheetHeader>
            <div className="flex-1 overflow-y-auto">
              {selectedEvent ? (
                <EventDetail
                  event={selectedEvent}
                  onExportIcs={exportEventIcs}
                  onEdit={(ev) => {
                    setMobileDetailOpen(false);
                    openEdit(ev);
                  }}
                  onDelete={() => {
                    setMobileDetailOpen(false);
                    handleDelete();
                  }}
                />
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-muted-foreground gap-3 p-8">
                  <CalendarIcon size={40} />
                  <h3 className="text-base font-semibold text-foreground">No event selected</h3>
                </div>
              )}
            </div>
          </SheetContent>
        </Sheet>
        </div>
      ) : (
        <Card className="border-border/60 overflow-hidden">
          <CardContent className="p-0">
            <div>
              <div className="grid grid-cols-7 border-b text-center text-xs font-semibold text-muted-foreground">
                {MONTH_DAYS.map((d) => (
                  <div key={d} className="py-2">
                    <span className="sm:hidden">{d[0]}</span>
                    <span className="hidden sm:inline">{d}</span>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 auto-rows-fr">
              {monthCells.map((cell) => {
                const dayEvents = filteredEvents
                  .filter((e) => e.event_date === cell.date)
                  .sort((a, b) => (a.start_time ?? "").localeCompare(b.start_time ?? ""));
                const isTodayDate = cell.date === todayStr;
                const visible = dayEvents.slice(0, 2);
                const remaining = dayEvents.length - 2;
                return (
                  <div
                    key={cell.date}
                    className={cn(
                      "min-h-[56px] sm:min-h-[80px] p-1 sm:p-1.5 border-b border-r flex flex-col gap-1 cursor-pointer hover:bg-muted/30 transition-colors",
                      cell.outside && "bg-muted/20 text-muted-foreground",
                      isTodayDate && "bg-primary/5",
                    )}
                    onClick={() => !cell.outside && openCreate(cell.date)}
                  >
                    <div
                      className={cn(
                        "text-xs font-medium w-6 h-6 flex items-center justify-center rounded-none",
                        isTodayDate && "bg-primary text-primary-foreground",
                      )}
                    >
                      {cell.dayNum}
                    </div>
                    <div className="hidden sm:flex flex-1 space-y-1 flex-col gap-1">
                      {visible.map((ev) => (
                        <button
                          key={ev.id}
                          className={cn(
                            "w-full text-left text-[10px] truncate rounded px-1.5 py-0.5 border",
                            typeBgClass[ev.event_type] ?? typeBgClass.other,
                          )}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedEventId(ev.id);
                            setMobileDetailOpen(true);
                          }}
                          title={`${TYPE_LABELS[ev.event_type] ?? ev.event_type} · ${ev.start_time ?? ""}${ev.end_time ? `–${ev.end_time}` : ""} · ${ev.location ?? "No location"}`}
                        >
                          {ev.start_time ? `${ev.start_time} ` : ""}
                          {ev.title}
                        </button>
                      ))}
                      {remaining > 0 && (
                        <span className="text-[10px] text-muted-foreground pl-1">+{remaining} more</span>
                      )}
                    </div>
                    {dayEvents.length > 0 && (
                      <div className="flex sm:hidden items-center gap-1 mt-auto">
                        {visible.map((ev) => (
                          <button
                            key={ev.id}
                            aria-label={`${ev.start_time ?? ""} ${ev.title}`}
                            className={cn(
                              "size-2.5 shrink-0 rounded-none border border-white/60",
                              typeDotClass[ev.event_type] ?? typeDotClass.other,
                            )}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedEventId(ev.id);
                              setMobileDetailOpen(true);
                            }}
                          />
                        ))}
                        {remaining > 0 && (
                          <span className="text-[9px] leading-none text-muted-foreground">+{remaining}</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </CardContent>
      </Card>
    )}

      <SuccessDialog
        open={!!successMessage}
        onOpenChange={() => setSuccessMessage(null)}
        message={successMessage ?? ""}
      />
    </DashboardShell>
  );
}
