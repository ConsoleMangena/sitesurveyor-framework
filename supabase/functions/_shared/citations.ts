/**
 * Where an answer came from.
 *
 * The agent's tools return data, and the reply was written from that data — but
 * the reader could not see which rows, run or file an answer was built on. A
 * citation is the smallest thing worth showing under a reply: what it was, how
 * many, and where to go and look.
 *
 * Derivation lives outside the tools on purpose: a single pure function reads
 * the tool call and its result, so a new tool only needs a branch here, and the
 * whole thing is testable without a database or a model.
 */

export interface Citation {
  /** What kind of thing this points at. */
  kind: "table" | "record" | "survey" | "file" | "cad" | "quote" | "invoice";
  /** Human label under the answer: "12 invoices", "Survey run 8f3c…". */
  label: string;
  /** Workspace view the reader can open. */
  view?: string;
  table?: string;
  id?: string;
  count?: number;
}

/** Fields that name a record well enough to show in a source chip. */
const LABEL_FIELDS = [
  "name",
  "title",
  "full_name",
  "invoice_number",
  "quote_number",
  "code",
  "email",
  "kind",
  "status",
];

/** Which workspace view a table belongs to, for the deep link. */
const TABLE_VIEWS: Record<string, string> = {
  invoices: "invoices",
  payments: "invoices",
  quotes: "quotes",
  quote_items: "quotes",
  projects: "projects",
  project_activities: "projects",
  organizations: "contacts",
  contacts: "contacts",
  assets: "assets",
  job_assignments: "dispatch",
  jobs: "dispatch",
  survey_runs: "satellite",
  survey_deliverables: "files",
  folders: "files",
  attachments: "files",
  workspace_members: "team",
  professionals: "professionals",
  time_entries: "timeTracking",
  expense_entries: "reports",
  notifications: "notifications",
};

/** "12 invoices" reads better than "invoices (12)". */
function pluralise(table: string, count: number): string {
  const word = table.replace(/_/g, " ").replace(/s$/, "");
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function labelFor(row: Record<string, unknown>): string | null {
  for (const field of LABEL_FIELDS) {
    const value = row[field];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number") return String(value);
  }
  return null;
}

function asRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
    : [];
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

/**
 * The citations a tool call earned, or an empty array when the call produced
 * nothing a reader would want to see (schema inspection, a failed call, a
 * memory write).
 */
export function deriveCitations(
  toolName: string,
  args: Record<string, unknown>,
  resultText: string,
): Citation[] {
  const result = parse(resultText);
  const table = typeof args.table === "string" ? args.table : undefined;
  const view = table ? TABLE_VIEWS[table] : undefined;

  if (toolName === "query_site_data" && table) {
    const rows = asRows(result);
    if (rows.length === 0) return [];
    const citations: Citation[] = [
      { kind: "table", table, view, count: rows.length, label: pluralise(table, rows.length) },
    ];
    for (const row of rows.slice(0, 3)) {
      const id = typeof row.id === "string" ? row.id : null;
      const label = labelFor(row);
      if (!id || !label) continue;
      citations.push({ kind: "record", table, view, id, label });
    }
    return citations;
  }

  if (toolName === "count_site_data" && table) {
    const count = (result as { count?: unknown } | null)?.count;
    if (typeof count !== "number" || count === 0) return [];
    return [{ kind: "table", table, view, count, label: pluralise(table, count) }];
  }

  if (toolName === "explain_survey_run") {
    const run = (result as { run?: { id?: unknown; status?: unknown } } | null)?.run;
    if (!run || typeof run.id !== "string") return [];
    return [
      {
        kind: "survey",
        view: "satellite",
        id: run.id,
        label: `Survey run ${shortId(run.id)}${typeof run.status === "string" ? ` · ${run.status}` : ""}`,
      },
    ];
  }

  if (toolName === "list_deliverables") {
    const rows = asRows((result as { deliverables?: unknown } | null)?.deliverables);
    if (rows.length === 0) return [];
    return [
      {
        kind: "file",
        view: "files",
        count: rows.length,
        label: pluralise("deliverable", rows.length),
      },
    ];
  }

  if (toolName === "read_workspace_file") {
    const file = (result as { file?: { name?: unknown; id?: unknown } } | null)?.file;
    if (!file || typeof file.name !== "string") return [];
    return [
      {
        kind: "file",
        view: "files",
        id: typeof file.id === "string" ? file.id : undefined,
        label: file.name,
      },
    ];
  }

  if (toolName === "get_satellite_survey_status" || toolName === "get_satellite_survey_result") {
    const id = typeof args.run_id === "string" ? args.run_id : "";
    if (!id) return [];
    return [{ kind: "survey", view: "satellite", id, label: `Survey run ${shortId(id)}` }];
  }

  if (toolName === "quote_satellite_survey" || toolName === "launch_satellite_survey") {
    return [{ kind: "survey", view: "satellite", label: "Satellite survey credits" }];
  }

  if (toolName === "create_quote_from_line_items") {
    return [{ kind: "quote", view: "quotes", label: "Quote you just created" }];
  }

  if (toolName === "close_overdue_invoices") {
    return [{ kind: "invoice", view: "invoices", label: "Overdue invoices" }];
  }

  if (toolName === "count_cad_entities" || toolName === "list_cad_layers") {
    const projectId = typeof args.project_id === "string" ? args.project_id : undefined;
    return [{ kind: "cad", view: "projects", id: projectId, label: "Project drawing" }];
  }

  return [];
}

/** Merge citation lists, keeping the first occurrence of each thing. */
export function mergeCitations(
  existing: readonly Citation[],
  incoming: readonly Citation[],
): Citation[] {
  const seen = new Set(existing.map((c) => `${c.kind}:${c.table ?? ""}:${c.id ?? c.label}`));
  const merged = [...existing];
  for (const citation of incoming) {
    const key = `${citation.kind}:${citation.table ?? ""}:${citation.id ?? citation.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(citation);
  }
  return merged;
}
