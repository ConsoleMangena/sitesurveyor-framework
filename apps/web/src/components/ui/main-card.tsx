import * as React from "react";

import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";

/**
 * The flat panel the Mantis shell builds every surface from, ported to
 * Tailwind.
 *
 * In the template this is `components/MainCard.jsx` — an elevation-0 card with
 * an optional header (title + subheader + a `secondary` slot on the right) and
 * a divider between header and body. Two behaviours are worth keeping because
 * pages come to rely on them:
 *
 * - `content={false}` hands the body over entirely, for a list that draws its
 *   own rows edge to edge (the notification and profile panels do this);
 * - `divider={false}` keeps the header but drops the rule under it, for a card
 *   whose body starts with something that is already a rule.
 *
 * The template's `border`/`boxShadow`/`elevation` knobs are gone: this app has
 * one card ground, so a variant that could add elevation or swap the shadow
 * would be unused surface. The geometry itself is not a prop — see the note on
 * the element below.
 */
// `title` and `content` are omitted from the DOM attributes first: both are
// already declared there (`title` as a string tooltip, `content` as the
// `<meta content>` string), and an intersection would narrow each one down to
// its DOM type — which turns the boolean `content` toggle into `never`.
type MainCardProps = Omit<
  React.HTMLAttributes<HTMLDivElement>,
  "title" | "content"
> & {
  /** Header title. Renders the header row when present. */
  title?: React.ReactNode;
  /** Muted line under the title. */
  subheader?: React.ReactNode;
  /** Right-hand header slot — a button, a count, a link. */
  secondary?: React.ReactNode;
  /** Body padding. Set false when the child draws its own edge-to-edge rows. */
  content?: boolean;
  /** The rule under the header. */
  divider?: boolean;
  /** Classes for the body, not the card. */
  contentClassName?: string;
};

function MainCard({
  title,
  subheader,
  secondary,
  content = true,
  divider = true,
  className,
  contentClassName,
  children,
  ...props
}: MainCardProps) {
  return (
    <div
      data-slot="main-card"
      className={cn(
        // The geometry — `borderRadius: 1`, customShadows.z1, and the
        // dark-mode hairline — lives in styles/account.css so the light and
        // dark rules sit together and no `dark:` utility can key off the OS
        // theme instead of the app's own `.dark` class.
        "relative bg-card text-card-foreground",
        className,
      )}
      {...props}
    >
      {title ? (
        <>
          <div className="flex items-start justify-between gap-3 p-5">
            <div className="min-w-0">
              <div className="text-sm font-semibold">{title}</div>
              {subheader ? (
                <div className="mt-0.5 text-xs text-muted-foreground">
                  {subheader}
                </div>
              ) : null}
            </div>
            {secondary ? (
              <div className="flex shrink-0 items-center self-center">
                {secondary}
              </div>
            ) : null}
          </div>
          {divider ? <Separator /> : null}
        </>
      ) : null}

      {content ? <div className={cn("p-5", contentClassName)}>{children}</div> : children}
    </div>
  );
}

export { MainCard };
