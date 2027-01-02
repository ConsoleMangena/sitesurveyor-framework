import { BadgeCheck, Camera, Clock, Compass, MapPin, Package, Star, Users } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import ErrorNotice from "../../components/errors/ErrorNotice.tsx";
import { PublicPage } from "../../components/shared/PublicPage.tsx";
import { PublicSection } from "../../components/shared/PublicSection.tsx";
import { Badge } from "../../components/ui/badge.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import { useAsyncRefreshAction } from "../../hooks/useAsyncAction.ts";
import { useDebouncedValue } from "../../hooks/useDebouncedValue.ts";
import {
  listAssetListings,
  listListedProfessionals,
  type AssetFilters,
  type AssetListingKind,
  type AssetListingResult,
  type ListedProfessionalRow,
  type ProfessionalFilters,
} from "../../lib/repositories/findDirectory.ts";
import { portfolioMediaUrl } from "../../lib/repositories/portfolioMedia.ts";

/** Where a section is in its fetch: nothing yet, rows, or a failure to retry. */
type LoadPhase = "loading" | "ready" | "error";

interface SectionState<T> {
  phase: LoadPhase;
  rows: T[];
  error: string | null;
}

const PROFESSIONALS_LOADING: SectionState<ListedProfessionalRow> = {
  phase: "loading",
  rows: [],
  error: null,
};

const ASSETS_LOADING: SectionState<AssetListingResult> = {
  phase: "loading",
  rows: [],
  error: null,
};

/**
 * The values the filter selects can offer.
 *
 * The rows a filter returns are the rows that already passed it, so options
 * rebuilt from each result set would collapse to whatever the reader narrowed
 * to — choose "Geomatics", and "Surveying" disappears from the select with no
 * way back. The facets are therefore accumulated for as long as the page is
 * mounted: every successful fetch adds to them, nothing removes.
 */
interface DirectoryFacets {
  disciplines: string[];
  countries: string[];
  currencies: string[];
  categories: string[];
}

const NO_FACETS: DirectoryFacets = {
  disciplines: [],
  countries: [],
  currencies: [],
  categories: [],
};

/**
 * Add any value not already known, keeping the list sorted.
 *
 * Returns the array it was given when every value is known, so a fetch that
 * changes nothing cannot force a re-render through a new array identity.
 */
function mergeFacet(existing: string[], incoming: (string | null)[]): string[] {
  const known = new Set(existing);
  let added = false;

  for (const value of incoming) {
    const trimmed = (value ?? "").trim();
    if (!trimmed || known.has(trimmed)) continue;
    known.add(trimmed);
    added = true;
  }

  return added ? [...known].sort((left, right) => left.localeCompare(right)) : existing;
}

/** "USD, GBP and ZAR" — a sentence a reader can hear once and understand. */
function joinWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** "3 profiles", "1 profile": the counts the page announces as they change. */
function countLabel(count: number, noun: string): string {
  return `${count.toLocaleString("en-GB")} ${noun}${count === 1 ? "" : "s"}`;
}

/** The one sentence an error notice shows when the thrown value says nothing. */
function describeError(caught: unknown): string {
  if (caught instanceof Error && caught.message.trim()) return caught.message;
  return "The directory could not be reached. Try again in a moment.";
}

/**
 * `Intl` formatters are expensive to construct, and a card asks for the same
 * currency every time it renders, so each ISO code is built once.
 */
const moneyFormatters = new Map<string, Intl.NumberFormat>();

/**
 * A rate or a price, in its own currency.
 *
 * `en-GB` rather than the `en-US` the document printers use: this page's prose
 * is British English, and en-GB prefixes a currency whose symbol it does not
 * own with its country ("US$1,200.00"), so a USD quote and a GBP quote can
 * never be misread as the same figure. The currency is part of the formatted
 * string — a code the browser has no symbol for is printed as the code — so no
 * number on this page appears without the currency it is quoted in.
 */
function formatMoney(value: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  // A listing with no currency recorded is still a price; format the number
  // rather than throwing away the only figure the row has.
  if (!code) return value.toFixed(2);

  try {
    let formatter = moneyFormatters.get(code);
    if (!formatter) {
      formatter = new Intl.NumberFormat("en-GB", { style: "currency", currency: code });
      moneyFormatters.set(code, formatter);
    }
    return formatter.format(value);
  } catch {
    // An ISO code the runtime does not know throws RangeError on construction.
    return `${value.toFixed(2)} ${code}`;
  }
}

/** The travel radius, with the thousands separator a long haul needs. */
const distanceFormatter = new Intl.NumberFormat("en-GB");

/**
 * Two initials for a practitioner with no photograph.
 *
 * The storage layer turns `avatar_path` into a URL; when a profile has never
 * uploaded one there is nothing to resolve, and the card shows the person's
 * initials rather than reaching out to an avatar service for a stand-in.
 */
function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return "?";

  const first = words[0].charAt(0);
  const last = words.length > 1 ? words[words.length - 1].charAt(0) : "";
  return `${first}${last}`.toUpperCase();
}

/**
 * A native `select`, dressed to sit beside the shared `Input`.
 *
 * Radix's select is a listbox built from buttons: right for a choice of three
 * inside a dialog, wrong for a filter bank a reader tabs through and where the
 * platform's own picker is the familiar thing on a phone.
 */
const SELECT_CLASS =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** "Instrument" from the enum value the register stores. */
function humaniseKind(kind: string): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

/** The heading, the sentence under it and the count, in one rhythm per section. */
function SectionIntro({
  headingId,
  title,
  lead,
  status,
}: {
  headingId: string;
  title: string;
  lead: string;
  status: string;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
      <div className="max-w-[62ch]">
        <h2
          id={headingId}
          className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl"
        >
          {title}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{lead}</p>
      </div>
      {/*
        One live region per section: it holds the count once the fetch lands,
        and the loading line before that, so a reader on a screen reader is
        told "12 profiles" without having to walk the list to find out.
      */}
      <p
        role="status"
        className="text-sm font-medium text-muted-foreground tabular-nums"
      >
        {status}
      </p>
    </div>
  );
}

/** The shape of the results, drawn while they are on their way. */
function SkeletonCards() {
  return (
    <div
      className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
      aria-hidden="true"
    >
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className="flex flex-col gap-4 rounded-xl border border-border/60 bg-card p-5 shadow-sm"
        >
          <div className="flex items-center gap-3">
            <Skeleton className="size-12 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3.5 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-4/5" />
          <Skeleton className="mt-2 h-3 w-1/3" />
        </div>
      ))}
    </div>
  );
}

/**
 * The empty state for a section.
 *
 * `emptyTitle` is the copy for a directory nothing has been published to yet;
 * `filtered` swaps in the copy for a search that matched nothing, because
 * telling a reader "nothing is listed" while twelve entries exist and one
 * filter is the reason is worse than saying nothing at all.
 */
function DirectoryEmpty({
  filtered,
  icon,
  emptyTitle,
  emptyDescription,
  filteredTitle,
  onClearFilters,
}: {
  filtered: boolean;
  icon: ReactNode;
  emptyTitle: string;
  emptyDescription: string;
  filteredTitle: string;
  onClearFilters: () => void;
}) {
  return (
    <Empty className="mt-6 border border-dashed border-border bg-card/40">
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{filtered ? filteredTitle : emptyTitle}</EmptyTitle>
        <EmptyDescription>
          {filtered
            ? "Nothing here matches the filters above. Clearing them brings the whole list back."
            : emptyDescription}
        </EmptyDescription>
      </EmptyHeader>
      {filtered ? (
        <EmptyContent>
          <Button type="button" variant="outline" size="sm" onClick={onClearFilters}>
            Clear filters
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

/** One listed practitioner. */
function ProfessionalCard({ professional }: { professional: ListedProfessionalRow }) {
  const headingId = `find-professional-${professional.id}`;
  const avatarUrl = portfolioMediaUrl(professional.avatar_path);
  const bannerUrl = portfolioMediaUrl(professional.banner_path);

  // `location` is the free-text place every profile fills in; city and country
  // are the structured pair the place filter uses and may be empty.
  const place =
    [professional.city, professional.country]
      .filter((part) => (part ?? "").trim().length > 0)
      .join(", ") || professional.location;

  const skills = professional.skills ?? [];
  // Six chips is what fits above the rate without pushing it out of the card;
  // the remainder is counted rather than dropped in silence.
  const shownSkills = skills.slice(0, 6);
  const hiddenSkills = skills.length - shownSkills.length;
  const reviews = professional.reviews ?? 0;

  return (
    <article
      aria-labelledby={headingId}
      className="flex flex-col overflow-hidden rounded-xl border border-border/60 bg-card shadow-sm"
    >
      {bannerUrl ? (
        <img
          src={bannerUrl}
          alt=""
          className="h-20 w-full object-cover"
          loading="lazy"
        />
      ) : null}

      <div className="flex flex-1 flex-col gap-3 p-5">
        <div className="flex items-start gap-3">
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt=""
              className="size-12 shrink-0 rounded-full border border-border object-cover"
              loading="lazy"
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex size-12 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground"
            >
              {initialsOf(professional.name)}
            </span>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3
                id={headingId}
                className="truncate text-base font-semibold text-foreground"
              >
                {professional.name}
              </h3>
              {professional.is_verified ? (
                <Badge variant="success" className="gap-1">
                  <BadgeCheck className="size-3" aria-hidden="true" />
                  Verified
                </Badge>
              ) : null}
            </div>
            <p className="truncate text-sm text-muted-foreground">{professional.title}</p>
            <p className="truncate text-xs text-muted-foreground">
              {professional.discipline}
            </p>
          </div>
        </div>

        {professional.rating !== null && professional.rating > 0 ? (
          <p className="flex items-center gap-1.5 text-sm text-warning">
            <Star className="size-3.5" fill="currentColor" aria-hidden="true" />
            <span className="font-semibold tabular-nums">{professional.rating}</span>
            <span className="text-muted-foreground">
              {reviews} {reviews === 1 ? "review" : "reviews"}
            </span>
          </p>
        ) : null}

        <ul className="space-y-1 text-sm text-muted-foreground">
          <li className="flex items-center gap-1.5">
            <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {place}
              {professional.is_remote ? " · Remote" : ""}
            </span>
          </li>
          {professional.travel_radius_km !== null ? (
            <li className="flex items-center gap-1.5">
              <Compass className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                Travels up to {distanceFormatter.format(professional.travel_radius_km)} km
              </span>
            </li>
          ) : null}
          <li className="flex items-center gap-1.5">
            <Clock className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{professional.availability}</span>
          </li>
        </ul>

        {shownSkills.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5">
            {shownSkills.map((skill) => (
              <li key={skill}>
                <span className="inline-flex rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                  {skill}
                </span>
              </li>
            ))}
            {hiddenSkills > 0 ? (
              <li>
                <span className="inline-flex rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                  +{hiddenSkills}
                </span>
              </li>
            ) : null}
          </ul>
        ) : null}

        {/*
          The rate closes the card and starts a new line, because a figure
          glued to the last skill reads as another skill.
        */}
        <div className="mt-auto border-t border-border/60 pt-3">
          <p className="text-base font-semibold text-foreground">
            {formatMoney(professional.rate, professional.currency)}
            <span className="text-sm font-normal text-muted-foreground">
              {" "}
              / {professional.rate_per}
            </span>
          </p>
        </div>
      </div>
    </article>
  );
}

/** One asset on offer, from the definer view Find reads. */
function AssetListingCard({ result }: { result: AssetListingResult }) {
  const { listing, asset } = result;
  const headingId = `find-listing-${listing.id}`;
  const makeAndModel = [asset.make, asset.model]
    .filter((part) => (part ?? "").trim().length > 0)
    .join(" ");
  const kindAndCategory = [humaniseKind(asset.kind), asset.category]
    .filter((part) => (part ?? "").trim().length > 0)
    .join(" · ");
  const photoCount = asset.photos.length;

  return (
    <article
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-xl border border-border/60 bg-card p-5 shadow-sm"
    >
      <div className="flex items-start justify-between gap-2">
        {/*
          Hire and sale are the two things a listing can mean, so the badge says
          which one before the price is read rather than after it.
        */}
        <Badge variant={listing.mode === "hire" ? "success" : "secondary"}>
          {listing.mode === "hire" ? "Hire" : "Sale"}
        </Badge>
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <Camera className="size-3.5" aria-hidden="true" />
          {photoCount === 0
            ? "No photos"
            : `${photoCount} ${photoCount === 1 ? "photo" : "photos"}`}
        </p>
      </div>

      <div className="min-w-0">
        <h3 id={headingId} className="text-base font-semibold text-foreground">
          {asset.name}
        </h3>
        {makeAndModel ? (
          <p className="mt-0.5 text-sm text-muted-foreground">{makeAndModel}</p>
        ) : null}
        <p className="text-xs text-muted-foreground">{kindAndCategory}</p>
      </div>

      <p className="text-base font-semibold text-foreground">
        {formatMoney(listing.price, listing.currency)}
        <span className="text-sm font-normal text-muted-foreground">
          {" "}
          {listing.mode === "hire" ? "to hire" : "to buy"}
        </span>
      </p>

      {listing.terms ? (
        <p className="text-sm leading-relaxed text-muted-foreground">{listing.terms}</p>
      ) : null}

      {asset.serial_number ? (
        <p className="text-xs text-muted-foreground">Serial {asset.serial_number}</p>
      ) : null}
    </article>
  );
}

/**
 * Find, at /find: the directory a signed-in reader uses to reach a
 * practitioner or a piece of kit.
 *
 * The page replaces the static `sites/find` landing page, which promised a
 * live map, saved searches, distance-first results and a trading terminal.
 * None of that is here, so the copy states only what the two sections below
 * actually do — a directory is worth reading only while every claim on it is
 * one the reader can check by scrolling.
 *
 * The buttons the static page carried are deliberately absent: "View the
 * source" (the repository is not the product), "Publish your profile" and
 * "Create account" (the owner publishes from the workspace, not from here)
 * and a standalone "Sign in" (this route is already behind the session). What
 * is left is the directory itself.
 *
 * There is no workspace in this page. It reads the two directory functions
 * and nothing else, so the reader's own workspace cannot leak into a view that
 * is meant to be the whole trade.
 *
 * Each section owns its own fetch, its own failure and its own retry: the
 * professional list is a table and the asset list is a definer view, so one
 * being unavailable must not blank the other. A reader who cannot see
 * equipment should still be able to find a surveyor.
 */
export default function FindPage() {
  const [query, setQuery] = useState("");
  const [discipline, setDiscipline] = useState("");
  const [country, setCountry] = useState("");
  const [remoteOnly, setRemoteOnly] = useState(false);
  const [maxRateInput, setMaxRateInput] = useState("");

  const [assetQuery, setAssetQuery] = useState("");
  const [assetMode, setAssetMode] = useState<AssetListingKind | "">("");
  const [assetCategory, setAssetCategory] = useState("");

  const [facets, setFacets] = useState<DirectoryFacets>(NO_FACETS);
  const [professionals, setProfessionals] =
    useState<SectionState<ListedProfessionalRow>>(PROFESSIONALS_LOADING);
  const [assets, setAssets] = useState<SectionState<AssetListingResult>>(ASSETS_LOADING);

  // A keystroke is not a search. Waiting for the reader to stop typing turns
  // twelve letters into one query instead of twelve.
  const debouncedQuery = useDebouncedValue(query, 250);
  const debouncedAssetQuery = useDebouncedValue(assetQuery, 250);

  const maxRate = useMemo(() => {
    const trimmed = maxRateInput.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }, [maxRateInput]);

  const professionalFilters = useMemo<ProfessionalFilters>(
    () => ({
      query: debouncedQuery.trim() || undefined,
      discipline: discipline || null,
      country: country || null,
      remoteOnly,
      maxRate,
    }),
    [debouncedQuery, discipline, country, remoteOnly, maxRate],
  );

  const assetFilters = useMemo<AssetFilters>(
    () => ({
      query: debouncedAssetQuery.trim() || undefined,
      mode: assetMode || null,
      category: assetCategory || null,
    }),
    [debouncedAssetQuery, assetMode, assetCategory],
  );

  const loadProfessionals = async () => {
    // Nothing is on screen to clear on the first fetch, so the state is left
    // exactly as it is: setting an identical skeleton again would only make
    // React render the same thing twice.
    setProfessionals((current) =>
      current.phase === "loading" && current.rows.length === 0
        ? current
        : PROFESSIONALS_LOADING,
    );

    try {
      const rows = await listListedProfessionals(professionalFilters);
      setProfessionals({ phase: "ready", rows, error: null });
      setFacets((current) => ({
        ...current,
        disciplines: mergeFacet(
          current.disciplines,
          rows.map((row) => row.discipline),
        ),
        countries: mergeFacet(
          current.countries,
          rows.map((row) => row.country),
        ),
        currencies: mergeFacet(
          current.currencies,
          rows.map((row) => row.currency),
        ),
      }));
    } catch (caught) {
      setProfessionals({ phase: "error", rows: [], error: describeError(caught) });
    }
  };

  const loadAssets = async () => {
    setAssets((current) =>
      current.phase === "loading" && current.rows.length === 0 ? current : ASSETS_LOADING,
    );

    try {
      const rows = await listAssetListings(assetFilters);
      setAssets({ phase: "ready", rows, error: null });
      setFacets((current) => ({
        ...current,
        categories: mergeFacet(
          current.categories,
          rows.map((row) => row.asset.category),
        ),
      }));
    } catch (caught) {
      setAssets({ phase: "error", rows: [], error: describeError(caught) });
    }
  };

  // The filters are the dependencies: changing one refetches, and the retry
  // buttons bump the same counter, so both paths run the loader again.
  const { refresh: retryProfessionals } = useAsyncRefreshAction(loadProfessionals, [
    professionalFilters,
  ]);
  const { refresh: retryAssets } = useAsyncRefreshAction(loadAssets, [assetFilters]);

  const professionalFiltersActive =
    query.trim().length > 0 ||
    discipline !== "" ||
    country !== "" ||
    remoteOnly ||
    maxRate !== null;

  const assetFiltersActive =
    assetQuery.trim().length > 0 || assetMode !== "" || assetCategory !== "";

  const clearProfessionalFilters = () => {
    setQuery("");
    setDiscipline("");
    setCountry("");
    setRemoteOnly(false);
    setMaxRateInput("");
  };

  const clearAssetFilters = () => {
    setAssetQuery("");
    setAssetMode("");
    setAssetCategory("");
  };

  const professionalStatus =
    professionals.phase === "loading"
      ? "Loading profiles…"
      : professionals.phase === "error"
        ? "Unavailable"
        : countLabel(professionals.rows.length, "profile");

  const assetStatus =
    assets.phase === "loading"
      ? "Loading listings…"
      : assets.phase === "error"
        ? "Unavailable"
        : countLabel(assets.rows.length, "listing");

  return (
    <PublicPage section="Find">
      <PublicSection className="public-editorial-hero">
        <header className="max-w-[62ch]">
          <p className="text-micro font-semibold uppercase tracking-[0.16em] text-muted-foreground">
            The trade directory of the SiteSurveyor workspace
          </p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-balance text-foreground sm:text-4xl">
            Find a surveyor, a geomatician, or the tool that does the job
          </h1>
          <p className="mt-4 text-base leading-relaxed text-muted-foreground">
            Search the practitioners and the instruments behind the work — by specialisation,
            by place, and by who can take the job. Find is not a classifieds board: every entry
            is published by a real workspace, from the same record that runs its quotes, jobs
            and files.
          </p>
        </header>
      </PublicSection>

      <PublicSection id="find-professionals" aria-labelledby="find-professionals-heading">
        <SectionIntro
          headingId="find-professionals-heading"
          title="Surveyors and geomaticians"
          lead="Practitioners whose workspace has published them, with the discipline, place and rate they work at."
          status={professionalStatus}
        />

        <fieldset className="mt-6 rounded-xl border border-border/60 bg-card/40 p-4">
          <legend className="px-1 text-sm font-semibold text-foreground">
            Narrow the list
          </legend>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5">
              <label
                htmlFor="find-professional-query"
                className="block text-sm font-medium text-foreground"
              >
                Search practitioners
              </label>
              <Input
                id="find-professional-query"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Name, skill, city or country"
                autoComplete="off"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="find-professional-discipline"
                className="block text-sm font-medium text-foreground"
              >
                Discipline
              </label>
              {/*
                The options are the disciplines the directory actually holds,
                not a list this page keeps and drifts from.
              */}
              <select
                id="find-professional-discipline"
                className={SELECT_CLASS}
                value={discipline}
                onChange={(event) => setDiscipline(event.target.value)}
              >
                <option value="">All disciplines</option>
                {facets.disciplines.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="find-professional-country"
                className="block text-sm font-medium text-foreground"
              >
                Country
              </label>
              <select
                id="find-professional-country"
                className={SELECT_CLASS}
                value={country}
                onChange={(event) => setCountry(event.target.value)}
              >
                <option value="">All countries</option>
                {facets.countries.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="find-professional-max-rate"
                className="block text-sm font-medium text-foreground"
              >
                Maximum rate
              </label>
              <Input
                id="find-professional-max-rate"
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                value={maxRateInput}
                onChange={(event) => setMaxRateInput(event.target.value)}
                placeholder="Any rate"
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
            <div className="flex items-center gap-2">
              <input
                id="find-professional-remote"
                type="checkbox"
                className="size-4 accent-primary"
                checked={remoteOnly}
                onChange={(event) => setRemoteOnly(event.target.checked)}
              />
              <label
                htmlFor="find-professional-remote"
                className="text-sm font-medium text-foreground"
              >
                Remote only
              </label>
            </div>

            {professionalFiltersActive ? (
              <Button type="button" variant="ghost" size="sm" onClick={clearProfessionalFilters}>
                Clear filters
              </Button>
            ) : null}
          </div>

          {/*
            A rate is only a rate in its currency. The loader compares the
            ceiling with each quote as a bare number and converts nothing, which
            is the right call — a conversion here would invent a rate the
            directory never quoted — but it means a reader who assumes the
            ceiling travelled across currencies would be misled. So the page
            says what happens, and says it only when there is more than one
            currency to be confused about.
          */}
          {facets.currencies.length > 1 ? (
            <p className="mt-3 max-w-[70ch] text-xs leading-relaxed text-muted-foreground">
              Rates here are quoted in {joinWords(facets.currencies)}. A maximum is compared
              with each quote as a bare number in its own currency — nothing is converted — so
              it is only a ceiling in the currency you have in mind.
            </p>
          ) : null}
        </fieldset>

        {professionals.phase === "loading" ? (
          <SkeletonCards />
        ) : professionals.phase === "error" ? (
          <div className="mt-6">
            <ErrorNotice
              title="The professional directory could not be loaded"
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={retryProfessionals}
                  aria-label="Retry loading the professional directory"
                >
                  Retry
                </Button>
              }
            >
              {professionals.error}
            </ErrorNotice>
          </div>
        ) : professionals.rows.length === 0 ? (
          <DirectoryEmpty
            filtered={professionalFiltersActive}
            icon={<Users className="size-6" aria-hidden="true" />}
            emptyTitle="No one has listed a profile yet."
            emptyDescription="A workspace publishes its practitioners from the record it runs the work on. The first one to do so appears here."
            filteredTitle="No one matches these filters."
            onClearFilters={clearProfessionalFilters}
          />
        ) : (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {professionals.rows.map((professional) => (
              <ProfessionalCard key={professional.id} professional={professional} />
            ))}
          </div>
        )}
      </PublicSection>

      <PublicSection id="find-assets" aria-labelledby="find-assets-heading">
        <SectionIntro
          headingId="find-assets-heading"
          title="Equipment for hire or sale"
          lead="Instruments and equipment a workspace has put on offer, with the price and the terms it set."
          status={assetStatus}
        />

        <fieldset className="mt-6 rounded-xl border border-border/60 bg-card/40 p-4">
          <legend className="px-1 text-sm font-semibold text-foreground">
            Narrow the list
          </legend>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1.5">
              <label
                htmlFor="find-asset-query"
                className="block text-sm font-medium text-foreground"
              >
                Search equipment
              </label>
              <Input
                id="find-asset-query"
                type="search"
                value={assetQuery}
                onChange={(event) => setAssetQuery(event.target.value)}
                placeholder="Name, make or model"
                autoComplete="off"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="find-asset-mode" className="block text-sm font-medium text-foreground">
                Mode
              </label>
              <select
                id="find-asset-mode"
                className={SELECT_CLASS}
                value={assetMode}
                onChange={(event) => {
                  // Two modes exist and the empty value means either; anything
                  // else cannot arrive from these options.
                  const next = event.target.value;
                  setAssetMode(next === "hire" || next === "sale" ? next : "");
                }}
              >
                <option value="">Hire or sale</option>
                <option value="hire">For hire</option>
                <option value="sale">For sale</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="find-asset-category"
                className="block text-sm font-medium text-foreground"
              >
                Category
              </label>
              <select
                id="find-asset-category"
                className={SELECT_CLASS}
                value={assetCategory}
                onChange={(event) => setAssetCategory(event.target.value)}
              >
                <option value="">All categories</option>
                {facets.categories.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {assetFiltersActive ? (
            <div className="mt-4">
              <Button type="button" variant="ghost" size="sm" onClick={clearAssetFilters}>
                Clear filters
              </Button>
            </div>
          ) : null}
        </fieldset>

        {assets.phase === "loading" ? (
          <SkeletonCards />
        ) : assets.phase === "error" ? (
          <div className="mt-6">
            <ErrorNotice
              title="The asset listings could not be loaded"
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={retryAssets}
                  aria-label="Retry loading the asset listings"
                >
                  Retry
                </Button>
              }
            >
              {assets.error}
            </ErrorNotice>
          </div>
        ) : assets.rows.length === 0 ? (
          <DirectoryEmpty
            filtered={assetFiltersActive}
            icon={<Package className="size-6" aria-hidden="true" />}
            emptyTitle="Nothing is on offer yet."
            emptyDescription="Equipment appears here once a workspace lists an asset for hire or for sale from Asset Management."
            filteredTitle="Nothing on offer matches these filters."
            onClearFilters={clearAssetFilters}
          />
        ) : (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {assets.rows.map((result) => (
              <AssetListingCard key={result.listing.id} result={result} />
            ))}
          </div>
        )}
      </PublicSection>
    </PublicPage>
  );
}
