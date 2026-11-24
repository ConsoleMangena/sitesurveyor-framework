import { useEffect, useRef, useState } from "react";

const PDF_PATH = "/paper/sitesurveyor-preprint.pdf";

type Pdfjs = typeof import("pdfjs-dist");
type PdfDocumentProxy = import("pdfjs-dist").PDFDocumentProxy;
type PdfLoadingTask = import("pdfjs-dist").PDFDocumentLoadingTask;

let pdfjsPromise: Promise<Pdfjs> | null = null;

/** Same first-party pdf.js bootstrap the survey sheet renderer uses. */
function loadPdfjs(): Promise<Pdfjs> {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import("pdfjs-dist");
      const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    })();
  }
  return pdfjsPromise;
}

interface PageDims {
  width: number;
  height: number;
}

/**
 * In-browser reader for the preprint. A bare <iframe src="…pdf"> depends on the
 * browser's native PDF viewer, which is absent when the browser is set to
 * download PDFs instead of opening them, so the frame renders blank. Here the
 * bundled pdf.js (already a first-party dependency) draws each page to a
 * canvas as it scrolls into view — the paper reads the same in every browser.
 */
export function PaperViewer() {
  const scrollRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<PdfDocumentProxy | null>(null);
  const taskRef = useRef<PdfLoadingTask | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const [pages, setPages] = useState<PageDims[]>([]);
  const [failed, setFailed] = useState(false);

  // Fetch the PDF and measure every page so placeholders keep their aspect ratio.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const pdfjs = await loadPdfjs();
        const res = await fetch(PDF_PATH);
        if (!res.ok) throw new Error(`PDF fetch failed: ${res.status}`);
        const data = new Uint8Array(await res.arrayBuffer());
        const task = pdfjs.getDocument({ data });
        const doc = await task.promise;
        if (cancelled) {
          await task.destroy();
          return;
        }
        docRef.current = doc;
        taskRef.current = task;
        const dims: PageDims[] = [];
        for (let i = 1; i <= doc.numPages; i += 1) {
          const page = await doc.getPage(i);
          const viewport = page.getViewport({ scale: 1 });
          dims.push({ width: viewport.width, height: viewport.height });
        }
        if (!cancelled) setPages(dims);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      observerRef.current?.disconnect();
      observerRef.current = null;
      docRef.current = null;
      const task = taskRef.current;
      taskRef.current = null;
      void task?.destroy();
    };
  }, []);

  // Render each page to canvas as it approaches the viewport.
  useEffect(() => {
    const container = scrollRef.current;
    const doc = docRef.current;
    if (!container || !doc || pages.length === 0) return;

    const renderInto = async (el: HTMLElement) => {
      const pageNum = Number(el.dataset.page);
      if (!pageNum) return;
      try {
        const page = await doc.getPage(pageNum);
        const base = page.getViewport({ scale: 1 });
        const cssWidth = el.clientWidth || 720;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: (cssWidth / base.width) * dpr });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.className = "paper-page-canvas";
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", `Preprint page ${pageNum} of ${pages.length}`);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no 2d context");
        await page.render({ canvas, viewport }).promise;
        el.replaceChildren(canvas);
      } catch {
        el.classList.add("paper-page-failed");
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          observer.unobserve(el);
          void renderInto(el);
        }
      },
      { root: container, rootMargin: "800px 0px" },
    );
    container.querySelectorAll<HTMLElement>("[data-page]").forEach((el) => observer.observe(el));
    observerRef.current = observer;
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [pages]);

  if (failed) {
    return (
      <div className="paper-reader paper-reader-fallback">
        <p>
          The in-page reader could not start in this browser.{" "}
          <a href={PDF_PATH} target="_blank" rel="noreferrer" className="paper-note-link">
            Open the PDF in a new tab
          </a>{" "}
          instead.
        </p>
      </div>
    );
  }

  return (
    <div className="paper-reader" ref={scrollRef} aria-label="Preprint reader, scroll to read">
      <div className="paper-reader-bar" aria-live="polite">
        {pages.length > 0
          ? `${pages.length} pages · rendered in your browser`
          : "Loading preprint…"}
      </div>
      {pages.map((dims, i) => (
        <div
          key={i}
          className="paper-page"
          data-page={i + 1}
          style={{ aspectRatio: `${dims.width} / ${dims.height}` }}
        />
      ))}
    </div>
  );
}
