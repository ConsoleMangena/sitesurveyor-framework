import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { usePageMeta, type ExtraMetaTag } from "./usePageMeta";

function Probe({
  path,
  extraTags,
}: {
  path: string;
  extraTags?: ExtraMetaTag[];
}) {
  usePageMeta({
    title: "A page | SiteSurveyor",
    description: "A description of the page for search engines.",
    path,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "Article",
      headline: "A page",
    },
    extraTags,
  });
  return null;
}

function contentOf(selector: string): string | null {
  return document.head.querySelector(selector)?.getAttribute("content") ?? null;
}

function canonicalHref(): string | null {
  return (
    document.head
      .querySelector('link[rel="canonical"]')
      ?.getAttribute("href") ?? null
  );
}

describe("usePageMeta", () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.title = "";
    vi.unstubAllEnvs();
  });

  it("writes the title, description and canonical address", () => {
    render(<Probe path="/journal/a-post" />);

    expect(document.title).toBe("A page | SiteSurveyor");
    expect(contentOf('meta[name="description"]')).toBe(
      "A description of the page for search engines.",
    );
    expect(canonicalHref()).toBe("https://sitesurveyor.tech/journal/a-post");
  });

  it("writes the social share card", () => {
    render(<Probe path="/about" />);

    expect(contentOf('meta[property="og:title"]')).toBe(
      "A page | SiteSurveyor",
    );
    expect(contentOf('meta[property="og:url"]')).toBe(
      "https://sitesurveyor.tech/about",
    );
    expect(contentOf('meta[property="og:image"]')).toBe(
      "https://sitesurveyor.tech/og/site.jpg",
    );
    expect(contentOf('meta[name="twitter:card"]')).toBe("summary_large_image");
  });

  it("publishes the structured data as a single script", () => {
    render(<Probe path="/about" />);

    const script = document.head.querySelector<HTMLScriptElement>(
      'script[type="application/ld+json"]',
    );
    expect(script).not.toBeNull();
    expect(JSON.parse(script?.textContent ?? "{}")).toMatchObject({
      "@type": "Article",
    });
  });

  it("writes the tags the page supplies itself", () => {
    render(
      <Probe
        path="/paper"
        extraTags={[
          { name: "citation_title", content: "A paper" },
          {
            name: "citation_pdf_url",
            content: "https://sitesurveyor.tech/paper/a.pdf",
          },
        ]}
      />,
    );

    expect(contentOf('meta[name="citation_title"]')).toBe("A paper");
    expect(contentOf('meta[name="citation_pdf_url"]')).toBe(
      "https://sitesurveyor.tech/paper/a.pdf",
    );

    // Marked as this hook's own, so the sweep on unmount can find them again.
    expect(
      document.head
        .querySelector('meta[name="citation_title"]')
        ?.getAttribute("data-seo-managed"),
    ).toBe("true");
  });

  it("takes the page's own tags down with the page", () => {
    const { unmount } = render(
      <Probe
        path="/paper"
        extraTags={[{ name: "citation_title", content: "A paper" }]}
      />,
    );
    expect(contentOf('meta[name="citation_title"]')).toBe("A paper");

    unmount();

    expect(
      document.head.querySelector('meta[name="citation_title"]'),
    ).toBeNull();
  });

  it("takes the tags down again when the page goes away", () => {
    const { unmount } = render(<Probe path="/about" />);
    unmount();

    expect(document.head.querySelector('meta[property="og:url"]')).toBeNull();
    expect(
      document.head.querySelector('script[type="application/ld+json"]'),
    ).toBeNull();
  });

  it("hands the shared robots record back when the page goes away", () => {
    // `index.html` ships one robots tag for the whole site, and the signed-in
    // routes rewrite it. A public page that overwrites it has to hand it back:
    // otherwise leaving /terms leaves "index, follow" sitting on a page that
    // ships `noindex` in its static head, and nothing would put it back.
    const shared = document.createElement("meta");
    shared.setAttribute("name", "robots");
    shared.setAttribute("content", "noindex, nofollow");
    document.head.appendChild(shared);

    const { unmount } = render(<Probe path="/about" />);
    expect(contentOf('meta[name="robots"]')).toBe("index, follow");

    unmount();

    expect(
      document.head.querySelectorAll('meta[name="robots"]'),
    ).toHaveLength(1);
    expect(contentOf('meta[name="robots"]')).toBe("noindex, nofollow");
  });

  it("hands the shared canonical address back when the page goes away", () => {
    const shared = document.createElement("link");
    shared.setAttribute("rel", "canonical");
    shared.setAttribute("href", "https://sitesurveyor.tech/");
    document.head.appendChild(shared);

    const { unmount } = render(<Probe path="/about" />);
    expect(canonicalHref()).toBe("https://sitesurveyor.tech/about");

    unmount();

    expect(
      document.head.querySelectorAll('link[rel="canonical"]'),
    ).toHaveLength(1);
    expect(canonicalHref()).toBe("https://sitesurveyor.tech/");
  });
});
