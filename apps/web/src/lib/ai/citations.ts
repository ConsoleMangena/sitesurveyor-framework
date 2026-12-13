/**
 * A source under an AI answer: the table, record, survey or file the reply was
 * built from. The shape mirrors `supabase/functions/_shared/citations.ts`, which
 * decides what the agent read; the page only has to draw it and link to it.
 */
export interface Citation {
  kind: "table" | "record" | "survey" | "file" | "cad" | "quote" | "invoice";
  label: string;
  view?: string;
  table?: string;
  id?: string;
  count?: number;
}

/** "12 invoices" for a count, the name for a single record. */
export function citationLabel(citation: Citation): string {
  return citation.label;
}
