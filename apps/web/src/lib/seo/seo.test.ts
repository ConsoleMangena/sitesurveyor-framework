import { describe, expect, it } from "vitest";

import {
  absoluteUrl,
  articleJsonLd,
  breadcrumbJsonLd,
  faqJsonLd,
  itemListJsonLd,
  organizationJsonLd,
  paperCitationTags,
  websiteJsonLd,
} from "./meta.ts";
import { buildRobotsTxt } from "./robots.ts";
import {
  APP_ONLY_PREFIXES,
  DEFAULT_SHARE_IMAGE,
  PUBLIC_ROUTES,
  findPublicRoute,
  isAppOnlyPath,
} from "./routes.ts";
import { buildSitemapEntries, buildSitemapXml } from "./sitemap.ts";

const ORIGIN = "https://sitesurveyor.tech";

describe("public route table", () => {
  it("gives every public page a title and a description a search result can show", () => {
    for (const route of PUBLIC_ROUTES) {
      expect(route.title.length).toBeGreaterThan(10);
      expect(route.title.length).toBeLessThanOrEqual(60);
      expect(route.description.length).toBeGreaterThan(50);
      expect(route.description.length).toBeLessThanOrEqual(160);
      expect(route.path.startsWith("/")).toBe(true);
    }
  });

  it("lists the white paper and the two legal drafts, in sitemap order", () => {
    // The table is the rule: a path in it is a public page, and nothing else
    // in the app is. Order is sitemap order, so the paper leads.
    expect(PUBLIC_ROUTES.map((route) => route.path)).toEqual([
      "/paper",
      "/terms",
      "/privacy",
    ]);
  });

  it("lists each path once", () => {
    const paths = PUBLIC_ROUTES.map((route) => route.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("keeps the signed-in surfaces off the public list", () => {
    const paths = PUBLIC_ROUTES.map((route) => route.path);
    for (const prefix of APP_ONLY_PREFIXES) {
      expect(paths.some((path) => path.startsWith(prefix))).toBe(false);
    }
  });

  it("finds a public page by path, and nothing else", () => {
    for (const path of ["/paper", "/terms", "/privacy"]) {
      expect(findPublicRoute(path)?.path).toBe(path);
    }
    expect(findPublicRoute("/about")).toBeUndefined();
    expect(findPublicRoute("/workspace")).toBeUndefined();
    // The two former subdomains are signed-in surfaces now, so the app marks
    // them `noindex` and the sitemap must not carry them either.
    expect(findPublicRoute("/find")).toBeUndefined();
    expect(findPublicRoute("/academy")).toBeUndefined();
  });

  it("recognises the signed-in surfaces, and only them", () => {
    expect(isAppOnlyPath("/login")).toBe(true);
    expect(isAppOnlyPath("/workspace/projects")).toBe(true);
    expect(isAppOnlyPath("/auth/callback")).toBe(true);
    // Find and the Academy wear the public chrome but are not public pages:
    // they sit behind the session, so their paths are app-only.
    expect(isAppOnlyPath("/find")).toBe(true);
    expect(isAppOnlyPath("/academy")).toBe(true);
    expect(isAppOnlyPath("/about")).toBe(false);
    expect(isAppOnlyPath("/journal")).toBe(false);
    expect(isAppOnlyPath("/workspaces")).toBe(false);
    // A prefix matches a segment, not a word: a page that merely starts with
    // the same letters is not a signed-in surface.
    expect(isAppOnlyPath("/findings")).toBe(false);
    expect(isAppOnlyPath("/academies")).toBe(false);
  });
});

describe("absolute urls", () => {
  it("joins an origin and a path without doubling the slash", () => {
    expect(absoluteUrl("https://sitesurveyor.tech", "/about")).toBe(
      "https://sitesurveyor.tech/about",
    );
    expect(absoluteUrl("https://sitesurveyor.tech/", "/about")).toBe(
      "https://sitesurveyor.tech/about",
    );
    expect(absoluteUrl("https://sitesurveyor.tech", "about")).toBe(
      "https://sitesurveyor.tech/about",
    );
  });
});

describe("structured data", () => {
  it("describes the organisation and the site", () => {
    const organization = organizationJsonLd(ORIGIN);
    expect(organization["@type"]).toBe("Organization");
    expect(organization.url).toBe(ORIGIN);

    // The repository and the record are the ones CITATION.cff publishes, and
    // the founder is the person it names as the author: a crawler can tie this
    // organisation to that work and not merely to the name.
    expect(organization.sameAs).toEqual([
      "https://github.com/ConsoleMangena/sitesurveyor-framework",
      "https://doi.org/10.5281/zenodo.24288094",
    ]);
    expect(organization.founder).toEqual({
      "@type": "Person",
      name: "Consolation Mangena",
    });

    const website = websiteJsonLd(ORIGIN);
    expect(website["@type"]).toBe("WebSite");
    expect(website.publisher).toMatchObject({ "@type": "Organization" });
  });

  it("describes a journal post with a published date and an absolute image", () => {
    const article = articleJsonLd({
      origin: ORIGIN,
      title: "Hash anchors explained",
      description: "How a file is proven on the chain.",
      path: "/journal/hash-anchors-explained",
      datePublished: "2026-05-02",
    });
    expect(article["@type"]).toBe("BlogPosting");
    expect(article.datePublished).toBe("2026-05-02");
    expect(article.image).toEqual([`${ORIGIN}${DEFAULT_SHARE_IMAGE}`]);
    const mainEntity = article.mainEntityOfPage as { "@id": string };
    expect(mainEntity["@id"]).toContain("/journal/hash-anchors-explained");
  });

  it("numbers the breadcrumb trail from one", () => {
    const trail = breadcrumbJsonLd(ORIGIN, [
      { name: "Home", path: "/" },
      { name: "Blogs", path: "/journal" },
    ]);
    const items = trail.itemListElement as { position: number }[];
    expect(items.map((item) => item.position)).toEqual([1, 2]);
  });

  it("pairs every question with an answer", () => {
    const faq = faqJsonLd([
      { question: "Does it work offline?", answer: "Cached screens only." },
    ]);
    const entities = faq.mainEntity as { name: string }[];
    expect(entities).toHaveLength(1);
    expect(entities[0].name).toBe("Does it work offline?");
  });

  it("links the items of a list to their pages", () => {
    const list = itemListJsonLd(ORIGIN, [
      { name: "A post", path: "/journal/a-post" },
    ]);
    const items = list.itemListElement as { url: string }[];
    expect(items[0].url).toBe(`${ORIGIN}/journal/a-post`);
  });
});

describe("paper citation tags", () => {
  it("publishes the Highwire set a scholar index reads, in order", () => {
    const tags = paperCitationTags(ORIGIN);
    expect(tags.map((tag) => tag.name)).toEqual([
      "citation_title",
      "citation_author",
      "citation_publication_date",
      "citation_pdf_url",
      "citation_doi",
      "citation_language",
      "dc.title",
      "dc.creator",
      "dc.date",
    ]);
  });

  it("takes every value from the citation record", () => {
    const tags = paperCitationTags(ORIGIN);
    const value = (name: string) =>
      tags.find((tag) => tag.name === name)?.content;

    expect(value("citation_author")).toBe("Mangena, Consolation");
    expect(value("citation_publication_date")).toBe("2026");
    expect(value("citation_doi")).toBe("10.5281/zenodo.24288094");
    expect(value("citation_language")).toBe("en");
    expect(value("citation_title")).toContain("SiteSurveyor");

    // The Dublin Core trio repeats the citation record instead of collecting
    // values of its own: one paper, two vocabularies.
    expect(value("dc.title")).toBe(value("citation_title"));
    expect(value("dc.creator")).toBe(value("citation_author"));
    expect(value("dc.date")).toBe(value("citation_publication_date"));
  });

  it("gives the index an absolute address for the file", () => {
    const tags = paperCitationTags(ORIGIN);
    const pdf = tags.find((tag) => tag.name === "citation_pdf_url");

    // A relative address is discarded by the index, so the origin has to be in
    // it — and a trailing slash on the origin must not double up.
    expect(pdf?.content).toBe(`${ORIGIN}/paper/framework.pdf`);
    expect(paperCitationTags(`${ORIGIN}/`)).toEqual(tags);
  });
});

describe("sitemap", () => {
  it("lists whatever the route table holds, and nothing app-only", () => {
    const entries = buildSitemapEntries(PUBLIC_ROUTES, ORIGIN, [
      { slug: "hash-anchors-explained", date: "2026-05-02" },
    ]);
    const locations = entries.map((entry) => entry.loc);

    expect(locations).toContain(`${ORIGIN}/journal/hash-anchors-explained`);
    // There is no landing route in the table, so the site root is not listed
    // and neither is a signed-in surface.
    expect(locations).not.toContain(`${ORIGIN}/`);
    expect(locations).not.toContain(`${ORIGIN}/workspace`);
  });

  it("carries the address, priority and frequency the table sets for a page", () => {
    const entries = buildSitemapEntries(PUBLIC_ROUTES, ORIGIN);
    const locations = entries.map((entry) => entry.loc);
    for (const route of PUBLIC_ROUTES) {
      expect(locations).toContain(`${ORIGIN}${route.path}`);
    }

    const paper = entries.find((entry) => entry.loc === `${ORIGIN}/paper`);
    expect(paper?.priority).toBe(0.8);
    expect(paper?.changefreq).toBe("yearly");
  });

  it("records the journal date as the last modification", () => {
    const entries = buildSitemapEntries(PUBLIC_ROUTES, ORIGIN, [
      { slug: "hash-anchors-explained", date: "2026-05-02" },
    ]);
    const post = entries.find((entry) =>
      entry.loc.endsWith("/journal/hash-anchors-explained"),
    );
    expect(post?.lastmod).toBe("2026-05-02");
  });

  it("writes a document a crawler can parse", () => {
    const xml = buildSitemapXml(
      buildSitemapEntries(PUBLIC_ROUTES, ORIGIN, [
        { slug: "hash-anchors-explained", date: "2026-05-02" },
      ]),
    );
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    );
    expect(xml).toContain(
      "<loc>https://sitesurveyor.tech/journal/hash-anchors-explained</loc>",
    );
    expect(xml).toContain("<loc>https://sitesurveyor.tech/paper</loc>");
    expect(xml).toContain("<lastmod>2026-05-02</lastmod>");
    expect(xml.trimEnd().endsWith("</urlset>")).toBe(true);
  });

  it("escapes characters that would break the document", () => {
    const xml = buildSitemapXml([{ loc: "https://example.com/a?x=1&y=2" }]);
    expect(xml).toContain("&amp;");
    expect(xml).not.toContain("&y=2");
  });
});

describe("robots", () => {
  it("allows the public site and names the sitemap", () => {
    const robots = buildRobotsTxt(ORIGIN, APP_ONLY_PREFIXES);
    expect(robots).toContain("User-agent: *");
    expect(robots).toContain("Allow: /");
    expect(robots).toContain("Disallow: /workspace");
    expect(robots).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
  });

  it("disallows the two former subdomains, which are signed-in pages now", () => {
    const robots = buildRobotsTxt(ORIGIN, APP_ONLY_PREFIXES, PUBLIC_ROUTES);
    const lines = robots.split("\n");

    // Find and the Academy answer on the portal's origin and sit behind the
    // session, so the crawl is kept off them and the sitemap never lists them.
    for (const path of ["/find", "/academy"]) {
      expect(APP_ONLY_PREFIXES).toContain(path);
      expect(lines).toContain(`Disallow: ${path}`);
      expect(PUBLIC_ROUTES.some((route) => route.path.startsWith(path))).toBe(false);
    }
  });

  it("allows every public route explicitly, ahead of the disallow list", () => {
    const robots = buildRobotsTxt(
      ORIGIN,
      APP_ONLY_PREFIXES,
      PUBLIC_ROUTES,
    );
    const lines = robots.split("\n");

    for (const route of PUBLIC_ROUTES) {
      expect(lines).toContain(`Allow: ${route.path}`);
    }

    // The explicit allow is what keeps a public page crawlable if it ever sits
    // under a prefix that is disallowed later, so it has to be written before
    // that block rather than after it.
    const firstDisallow = lines.findIndex((line) =>
      line.startsWith("Disallow: "),
    );
    expect(firstDisallow).toBeGreaterThan(0);
    for (const route of PUBLIC_ROUTES) {
      expect(lines.indexOf(`Allow: ${route.path}`)).toBeLessThan(firstDisallow);
    }

    expect(lines).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
    expect(robots.trimEnd().endsWith(`Sitemap: ${ORIGIN}/sitemap.xml`)).toBe(
      true,
    );
  });

  it("writes the same document when the table lists no public route", () => {
    // The third argument is optional so an older call site keeps the document
    // it used to get.
    expect(buildRobotsTxt(ORIGIN, APP_ONLY_PREFIXES)).toBe(
      buildRobotsTxt(ORIGIN, APP_ONLY_PREFIXES, []),
    );
  });
});
