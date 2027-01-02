/**
 * Outbound links and downloads the app offers.
 *
 * The white paper is addressed by its Zenodo *concept* DOI, not a version DOI,
 * so the link always lands on the newest published version whatever that
 * version's own DOI turns out to be.
 */
export const WHITE_PAPER_URL = "https://doi.org/10.5281/zenodo.24288094";

/**
 * The app serves the deposited edition — the repository's `paper/framework.pdf`
 * — at its stable download URL.
 *
 * The DOI resolves to a landing page that needs a second click and an account
 * on some networks; a surveyor who wants the method before signing up gets the
 * PDF in one. Both stay: the DOI is the citable address, this is the download.
 *
 * What is served here must be byte-identical to the file deposited at Zenodo,
 * so a reader who arrives by either route reads the same document. The older
 * `paper/main.pdf` build is not offered: it is a superseded edition, and two
 * editions of one paper on one site is how a citation goes wrong.
 */
export const WHITE_PAPER_PDF_URL = "/paper/framework.pdf";

/** The filename suggested to the browser when saving the preprint. */
export const WHITE_PAPER_PDF_FILENAME = "SiteSurveyor-white-paper.pdf";

/**
 * The desktop release the Windows download points at.
 *
 * `apps/desktop/package.json` and `apps/desktop/src-tauri/tauri.conf.json` own
 * this number; it is repeated here because the web bundle cannot read them at
 * runtime. Bump all three together — `apps/desktop/msix/README.md` describes
 * the upload, and the object path is byte-for-byte, case included.
 */
export const DESKTOP_RELEASE = {
  version: "2.3.0",
  platform: "Windows 10 and 11 · x64",
} as const;

/** Matches the artifact `build-msix.ps1` writes. */
export const DESKTOP_MSIX_FILENAME = `SiteSurveyor_${DESKTOP_RELEASE.version}_x64.msix`;

export interface DesktopMirrorEnv {
  /** The project URL the app already has — no second host to keep in sync. */
  supabaseUrl?: string;
  /** A full URL that wins over the derived one (a release asset, a CDN). */
  override?: string;
}

/**
 * Where the Windows installer lives.
 *
 * The mirror is the project's public `downloads` bucket, at the path
 * `apps/desktop/msix/README.md` prescribes: `v<version>/SiteSurveyor_<version>_x64.msix`.
 * Deriving it from `VITE_SUPABASE_URL` keeps the bucket on the project the app
 * is already talking to; `VITE_DESKTOP_MSIX_URL` replaces it wholesale for a
 * build that ships the installer from somewhere else.
 *
 * Returns `null` when there is nothing to point at — a browser build with no
 * project URL, or a test. The download is then simply not offered, rather than
 * offered and broken.
 */
export function desktopMirrorUrl(env: DesktopMirrorEnv): string | null {
  const override = env.override?.trim();
  if (override) return override;

  const base = env.supabaseUrl?.trim().replace(/\/+$/, "");
  if (!base) return null;

  return `${base}/storage/v1/object/public/downloads/v${DESKTOP_RELEASE.version}/${DESKTOP_MSIX_FILENAME}`;
}

/** The mirror this build offers, or `null` when it has none. */
export const DESKTOP_MSIX_URL: string | null = desktopMirrorUrl({
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL as string | undefined,
  override: import.meta.env.VITE_DESKTOP_MSIX_URL as string | undefined,
});
