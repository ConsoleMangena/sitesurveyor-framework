/**
 * Write a public page's head tags into the document.
 *
 * A search engine runs the app and reads what the page writes here, but a chat
 * client or a social network never runs the app at all — it reads the bytes
 * the server sent. So the head has to be right in both places: this hook
 * handles the first, and the static head in `index.html` (with the same
 * records written into it at build time) handles the second.
 *
 * The canonical URL is written per route, which is what stops the same page
 * from being indexed under its address with a tracking query attached.
 */

import { useEffect, useMemo } from "react";

import { getPublicWebOrigin } from "../lib/platform.ts";
import { absoluteUrl, type PageMeta } from "../lib/seo/meta.ts";
import { DEFAULT_SHARE_IMAGE } from "../lib/seo/routes.ts";

/** Marks the tags this hook owns, so a later route can take them over cleanly. */
const MANAGED_ATTRIBUTE = "data-seo-managed";

/**
 * One meta tag a page writes for itself, beyond the records every page has.
 *
 * The citation tags a scholarly index reads are the reason this exists: the
 * Highwire `citation_*` names and the Dublin Core `dc.*` pair describe one
 * paper rather than one site, so they belong to the page that publishes it and
 * are taken down again with it.
 */
export interface ExtraMetaTag {
  name: string;
  content: string;
}

/**
 * A page's metadata, plus the tags only that page knows how to write.
 *
 * `PageMeta` itself stays in `lib/seo/meta.ts`, beside the builders that
 * produce the structured data it carries; `extraTags` is added here because
 * this hook is the only thing that writes it.
 */
export interface PageMetaOptions extends PageMeta {
  /** Tags written as `<meta name="..." content="..." />`, and removed on leave. */
  extraTags?: ExtraMetaTag[];
}

function upsertMeta(
  attribute: "name" | "property",
  key: string,
  content: string,
): void {
  let element = document.head.querySelector<HTMLMetaElement>(
    `meta[${attribute}="${key}"]`,
  );
  if (!element) {
    element = document.createElement("meta");
    element.setAttribute(attribute, key);
    element.setAttribute(MANAGED_ATTRIBUTE, "true");
    document.head.appendChild(element);
  }
  element.setAttribute("content", content);
}

function upsertCanonical(href: string): void {
  let link = document.head.querySelector<HTMLLinkElement>(
    'link[rel="canonical"]',
  );
  if (!link) {
    link = document.createElement("link");
    link.setAttribute("rel", "canonical");
    link.setAttribute(MANAGED_ATTRIBUTE, "true");
    document.head.appendChild(link);
  }
  link.setAttribute("href", href);
}

function removeManagedTags(): void {
  document
    .querySelectorAll(`[${MANAGED_ATTRIBUTE}]`)
    .forEach((element) => element.remove());
}

/**
 * Put a shared head element back the way this page found it.
 *
 * The value is the attribute as it was read, and `null` means it was absent —
 * which has to be restored as absent rather than as an empty string, or the
 * next reader is handed a record this page never meant to publish.
 */
function restoreAttribute(
  element: Element,
  name: string,
  value: string | null,
): void {
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

/**
 * Publish a page's metadata: title, description, canonical address, the
 * social share card, any structured data and any tags the page supplies.
 */
export function usePageMeta(meta: PageMetaOptions): void {
  const {
    title,
    description,
    path,
    image = DEFAULT_SHARE_IMAGE,
    type = "website",
    jsonLd,
    noindex = false,
    extraTags,
  } = meta;

  // The structured data is serialised here so the effect below depends on the
  // text rather than on the object: a caller that builds its JSON-LD inline
  // would otherwise re-run the effect on every render. Each record goes into
  // its own script block, which is what the structured data parsers expect.
  const jsonLdJson = useMemo(() => {
    if (!jsonLd) return [] as string[];
    const blocks = Array.isArray(jsonLd) ? jsonLd : [jsonLd];
    return blocks.map((block) => JSON.stringify(block));
  }, [jsonLd]);

  // The page's own tags get the same treatment, for the same reason: a caller
  // that builds the array inline (from the site origin, say) hands over a new
  // array identity on every render.
  const extraTagsJson = useMemo(
    () => JSON.stringify(extraTags ?? []),
    [extraTags],
  );

  useEffect(() => {
    const origin = getPublicWebOrigin();
    const url = absoluteUrl(origin, path);
    const imageUrl = absoluteUrl(origin, image);

    const previousTitle = document.title;
    document.title = title;

    // The robots record and the canonical address are shared: `index.html`
    // writes them at build time, and `useNoIndexAppRoutes` rewrites them for a
    // signed-in path. Both are read before this page overwrites them, because
    // the cleanup below only removes the tags this hook created — without the
    // snapshot, leaving a public page for a signed-in one would leave this
    // page's "index, follow" and its canonical behind.
    const sharedRobots = document.head.querySelector<HTMLMetaElement>(
      'meta[name="robots"]',
    );
    const previousRobotsContent = sharedRobots?.getAttribute("content") ?? null;
    const sharedCanonical = document.head.querySelector<HTMLLinkElement>(
      'link[rel="canonical"]',
    );
    const previousCanonicalHref =
      sharedCanonical?.getAttribute("href") ?? null;

    upsertMeta("name", "description", description);
    upsertMeta("name", "robots", noindex ? "noindex, nofollow" : "index, follow");

    upsertCanonical(url);

    upsertMeta("property", "og:site_name", "SiteSurveyor");
    upsertMeta("property", "og:type", type);
    upsertMeta("property", "og:title", title);
    upsertMeta("property", "og:description", description);
    upsertMeta("property", "og:url", url);
    upsertMeta("property", "og:image", imageUrl);
    upsertMeta("property", "og:image:width", "1200");
    upsertMeta("property", "og:image:height", "630");

    upsertMeta("name", "twitter:card", "summary_large_image");
    upsertMeta("name", "twitter:title", title);
    upsertMeta("name", "twitter:description", description);
    upsertMeta("name", "twitter:image", imageUrl);

    // The page's own tags go through the same writer, so a name cannot end up
    // in the head twice and each one this hook had to create is marked and
    // removed with the page.
    const extra = JSON.parse(extraTagsJson) as ExtraMetaTag[];
    extra.forEach((tag) => upsertMeta("name", tag.name, tag.content));

    const scripts = jsonLdJson.map((json) => {
      const script = document.createElement("script");
      script.type = "application/ld+json";
      script.setAttribute(MANAGED_ATTRIBUTE, "true");
      script.textContent = json;
      document.head.appendChild(script);
      return script;
    });

    return () => {
      document.title = previousTitle;
      scripts.forEach((script) => script.remove());

      // Restored before the managed tags are removed: an element that was
      // already here is not removed by that sweep, and one this hook created
      // earlier on is removed by it, so the order costs nothing either way.
      if (sharedRobots) {
        restoreAttribute(sharedRobots, "content", previousRobotsContent);
      }
      if (sharedCanonical) {
        restoreAttribute(sharedCanonical, "href", previousCanonicalHref);
      }

      removeManagedTags();
    };
  }, [title, description, path, image, type, jsonLdJson, extraTagsJson, noindex]);
}
