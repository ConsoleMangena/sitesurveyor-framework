import { LEGAL_REVIEW_STATUS } from "../../lib/legal/documents.ts";

/**
 * The "draft for review" band both legal documents carry.
 *
 * It is one component so that removing it later is one line in each page
 * rather than an edit to two copies of the same block. It disappears on its
 * own when `LEGAL_REVIEW_STATUS` stops being "draft", so publishing a reviewed
 * document is a change to the content module rather than to the pages.
 *
 * Deliberately calm: a ruled panel in the muted surface, not a destructive
 * alert. A draft is a status, not an error, and nothing here should read as
 * one. The status is in the text, never in the colour alone.
 */
export function LegalDraftNotice() {
  if (LEGAL_REVIEW_STATUS !== "draft") return null;

  return (
    <aside
      aria-label="Document status"
      className="rounded-lg border border-border bg-muted/40 px-4 py-3"
    >
      <p className="text-sm font-semibold text-foreground">Draft for review</p>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
        This document is a draft. It has not been reviewed or approved, and it
        is not yet a binding agreement. Items marked{" "}
        <span className="font-mono text-xs text-foreground">[TO CONFIRM]</span>{" "}
        are still to be decided.
      </p>
    </aside>
  );
}
