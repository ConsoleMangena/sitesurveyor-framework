import { useEffect, useState } from "react";
import { Download, FileText } from "lucide-react";

import {
  DESKTOP_MSIX_FILENAME,
  DESKTOP_MSIX_URL,
  DESKTOP_RELEASE,
  WHITE_PAPER_PDF_FILENAME,
  WHITE_PAPER_PDF_URL,
} from "@/config/links";

/** What the bucket has told us, if anything. */
type Availability = "unknown" | "available" | "missing";

/**
 * Probe in the app, never in a test runner: jsdom has no bucket to answer and a
 * page test must not open a socket to the project URL it was handed. A test
 * that wants the probe passes `verify` explicitly and stubs `fetch`.
 */
const PROBE_BY_DEFAULT = import.meta.env.MODE !== "test";

interface AuthDownloadsProps {
  /**
   * Where the Windows installer lives. Defaults to the build's mirror; `null`
   * removes the action, which is what a build with no project URL does.
   */
  msixUrl?: string | null;
  /**
   * Probe the bucket before offering the installer. On in the app, off under
   * test; a test drives the three answers by passing it with a stubbed
   * `fetch`.
   */
  verify?: boolean;
}

/**
 * The two things a visitor can take away without an account: the white paper
 * and the Windows desktop build.
 *
 * The paper is a file this app serves, so it is always a plain link. The
 * installer is a mirror on the project's public storage bucket, and that file
 * may not have been uploaded for this version yet — `apps/desktop/msix/README.md`
 * warns that a missing object answers a public URL with a 404-shaped JSON body,
 * which reads to a reader as a broken app rather than a missing upload. So it
 * is probed once, and only a *definitive* 404 takes the button away; anything
 * else (offline, CORS, a proxy) leaves the link in place, because hiding a
 * download we cannot check is worse than offering one that might be there.
 */
export default function AuthDownloads({
  msixUrl = DESKTOP_MSIX_URL,
  verify = PROBE_BY_DEFAULT,
}: AuthDownloadsProps) {
  const [availability, setAvailability] = useState<Availability>("unknown");

  useEffect(() => {
    if (!verify || !msixUrl) return;

    const controller = new AbortController();
    let cancelled = false;

    fetch(msixUrl, { method: "HEAD", signal: controller.signal })
      .then((response) => {
        if (cancelled) return;
        setAvailability(response.ok ? "available" : response.status === 404 ? "missing" : "unknown");
      })
      .catch(() => {
        if (cancelled) return;
        setAvailability("unknown");
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [msixUrl, verify]);

  return (
    <div className="auth-downloads">
      <a
        className="auth-download"
        href={WHITE_PAPER_PDF_URL}
        download={WHITE_PAPER_PDF_FILENAME}
      >
        <FileText size={14} aria-hidden="true" />
        <span>Download white paper</span>
        <span className="auth-download-meta">PDF</span>
      </a>

      {msixUrl && availability !== "missing" ? (
        <a
          className="auth-download"
          href={msixUrl}
          /* Advisory: a browser ignores `download` across origins, so the
             bucket's own headers decide the filename. It still documents the
             artifact, and it is honoured if the mirror is ever same-origin. */
          download={DESKTOP_MSIX_FILENAME}
          title={`SiteSurveyor for ${DESKTOP_RELEASE.platform}, version ${DESKTOP_RELEASE.version}`}
        >
          <Download size={14} aria-hidden="true" />
          <span>Download for Windows</span>
          <span className="auth-download-meta">MSIX</span>
        </a>
      ) : null}

      {msixUrl && availability === "missing" ? (
        <p className="auth-download-note">
          The Windows build (v{DESKTOP_RELEASE.version}) is not published yet.
        </p>
      ) : null}
    </div>
  );
}
