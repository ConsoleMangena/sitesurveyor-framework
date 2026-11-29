import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Apple, Download, Monitor, Terminal } from "lucide-react";
import { Link } from "react-router-dom";
import { PublicPage } from "../../components/shared/PublicPage.tsx";
import { PublicHero } from "../../components/shared/PublicHero.tsx";
import { usePublicMeta } from "../../hooks/usePublicMeta.ts";
import {
  RELEASES_ALL_URL,
  RELEASES_PAGE_URL,
  useReleases,
  type ReleaseAsset,
  type ReleaseInfo,
} from "../../hooks/useLatestRelease.ts";
import { breadcrumbJsonLd } from "../../lib/seo/meta.ts";
import { useAuthStore } from "../../lib/auth/auth-store.ts";

const MB = 1024 * 1024;

function formatSize(bytes: number): string {
  return `${(bytes / MB).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** The NSIS setup wizard is the one most users want; the MSI suits managed fleets. */
function findAsset(assets: ReleaseAsset[], suffix: string): ReleaseAsset | undefined {
  return assets.find((asset) => asset.name.toLowerCase().endsWith(suffix));
}

/** Desktop installers only: signatures, checksums and the web bundle stay on the release page. */
function isDesktopAsset(name: string): boolean {
  return /\.(exe|msi|dmg|deb|appimage|rpm|app\.tar\.gz)$/i.test(name);
}

function platformOf(name: string): "Windows" | "macOS" | "Linux" {
  const n = name.toLowerCase();
  if (n.endsWith(".exe") || n.endsWith(".msi")) return "Windows";
  if (n.endsWith(".dmg") || n.endsWith(".app.tar.gz")) return "macOS";
  return "Linux";
}

/** `SiteSurveyor_2.1.2_aarch64.dmg` → `ARM64 DMG`. */
function assetLabel(name: string): string {
  const n = name.toLowerCase();
  const arch = n.includes("aarch64") || n.includes("arm64") ? "ARM64" : "x64";
  if (n.endsWith("-setup.exe")) return `${arch} installer (.exe)`;
  if (n.endsWith(".msi")) return `${arch} MSI`;
  if (n.endsWith(".dmg")) return `${arch} DMG`;
  if (n.endsWith(".appimage")) return `${arch} AppImage`;
  if (n.endsWith(".deb")) return `${arch} DEB`;
  if (n.endsWith(".rpm")) return `${arch} RPM`;
  if (n.endsWith(".app.tar.gz")) return `${arch} app bundle`;
  return name;
}

const PLATFORMS: Array<{
  icon: LucideIcon;
  name: "Windows" | "macOS" | "Linux";
  requires: string;
}> = [
  {
    icon: Monitor,
    name: "Windows",
    requires: "Windows 10 or later, 64-bit. The installer fetches any missing system component.",
  },
  {
    icon: Apple,
    name: "macOS",
    requires: "Signed DMG and app bundle, Intel and Apple silicon.",
  },
  {
    icon: Terminal,
    name: "Linux",
    requires: "DEB, AppImage and RPM packages for 64-bit and ARM64.",
  },
];

/** Compact installer link — never a full-width button. */
function AssetLink({ asset }: { asset: ReleaseAsset }) {
  return (
    <a
      href={asset.url}
      target="_blank"
      rel="noopener noreferrer"
      className="web3-mono inline-flex items-center gap-1.5 text-xs text-foreground underline underline-offset-4 hover:no-underline"
    >
      {assetLabel(asset.name)}
      <span className="text-muted-foreground">· {formatSize(asset.size)}</span>
    </a>
  );
}

function DownloadButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="web3-btn web3-btn-primary inline-flex h-8 items-center gap-2 px-3 text-xs"
    >
      <Download className="size-3.5" aria-hidden="true" />
      {children}
    </a>
  );
}

function ReleaseAssets({ release, platform }: { release: ReleaseInfo; platform: "Windows" | "macOS" | "Linux" }) {
  const assets = release.assets.filter(
    (asset) => isDesktopAsset(asset.name) && platformOf(asset.name) === platform,
  );
  if (assets.length === 0) return null;
  return (
    <ul className="mt-3 flex flex-col items-start gap-1.5">
      {assets.map((asset) => (
        <li key={asset.name}>
          <AssetLink asset={asset} />
        </li>
      ))}
    </ul>
  );
}

export default function DownloadsPage() {
  usePublicMeta("/downloads", {
    jsonLd: (origin) =>
      breadcrumbJsonLd(origin, [
        { name: "Home", path: "/" },
        { name: "Downloads", path: "/downloads" },
      ]),
  });
  const user = useAuthStore((state) => state.user);
  const all = useReleases();

  const releases = all.state === "ready" ? all.releases : [];
  const release = releases[0] ?? null;
  const setup = release ? findAsset(release.assets, "-setup.exe") : undefined;
  const msi = release ? findAsset(release.assets, ".msi") : undefined;

  return (
    <PublicPage section="Desktop">
        <PublicHero
          id="downloads-heading"
          title="SiteSurveyor for your desktop"
          description="The same workspace as a native window: project workflows, file evidence, AI chat, the market and Solana payments, without a browser tab."
          image="scanning"
        >
          <ul className="grid gap-4 sm:grid-cols-3">
            {PLATFORMS.map(({ icon: Icon, name, requires }) => (
              <li key={name} className="web3-panel">
                <div className="web3-panel-header">
                  <span className="web3-stat-icon web3-stat-icon-cap" aria-hidden="true"><Icon className="size-4" /></span>
                  <h2 className="web3-panel-title">{name}</h2>
                </div>
                <div className="web3-panel-body">
                  <p className="web3-tile-note leading-relaxed">{requires}</p>
                  {release ? (
                    name === "Windows" && setup ? (
                      <div className="mt-3 flex flex-col items-start gap-2">
                        <DownloadButton href={setup.url}>
                          Download installer · {formatSize(setup.size)}
                        </DownloadButton>
                        {msi ? <AssetLink asset={msi} /> : null}
                      </div>
                    ) : (
                      <ReleaseAssets release={release} platform={name} />
                    )
                  ) : all.state === "loading" ? (
                    <p className="web3-tile-note mt-3">Checking the latest release…</p>
                  ) : null}
                  {!release || (name !== "Windows" && !release.assets.some((a) => isDesktopAsset(a.name) && platformOf(a.name) === name)) ? (
                    <a
                      href="#build-heading"
                      className="mt-3 inline-flex items-center gap-2 text-xs font-medium text-primary underline underline-offset-4 hover:no-underline"
                    >
                      Build it from source
                    </a>
                  ) : null}
                </div>
                <div className="web3-panel-foot">
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    Signed installers from GitHub Releases
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-muted-foreground">
            <span className="web3-status-inline">
              <span className="web3-live-dot" aria-hidden="true" />
              {release
                ? `Latest release ${release.tag} · ${formatDate(release.publishedAt)}`
                : all.state === "loading"
                  ? "Checking the latest release…"
                  : "Installers live on the GitHub releases page"}
            </span>
            <a
              href={release ? release.pageUrl : RELEASES_PAGE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4 hover:no-underline"
            >
              Latest release
            </a>
            <a
              href={RELEASES_ALL_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4 hover:no-underline"
            >
              All releases
            </a>
          </p>
        </PublicHero>

        {/* ── All versions ──────────────────────────────────────────── */}
        <section
          aria-labelledby="versions-heading"
          className="mx-auto w-full max-w-5xl px-4 pb-12 sm:px-6"
        >
          <h2 id="versions-heading" className="market-section-title text-balance text-foreground">
            All desktop versions
          </h2>
          <p className="mt-3 max-w-[65ch] text-sm leading-relaxed text-muted-foreground">
            Every published release with its signed installers. Sizes are the asset
            sizes; signatures and checksums sit next to each file on its release page.
          </p>
          {all.state === "loading" ? (
            <p className="mt-6 text-sm text-muted-foreground">Loading releases…</p>
          ) : all.state === "unavailable" ? (
            <p className="mt-6 text-sm text-muted-foreground">
              Releases could not be loaded right now —{" "}
              <a href={RELEASES_ALL_URL} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-4 hover:no-underline">
                browse them on GitHub
              </a>
              .
            </p>
          ) : (
            <div className="mt-6 grid gap-4">
              {releases.map((rel) => {
                const assets = rel.assets.filter((asset) => isDesktopAsset(asset.name));
                return (
                  <article key={rel.tag} className="web3-panel p-4 sm:p-5">
                    <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <h3 className="web3-mono text-sm font-semibold text-foreground">{rel.tag}</h3>
                      <span className="text-xs text-muted-foreground">
                        {formatDate(rel.publishedAt)} ·{" "}
                        <a
                          href={rel.pageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline underline-offset-4 hover:no-underline"
                        >
                          release page
                        </a>
                      </span>
                    </header>
                    {assets.length > 0 ? (
                      <div className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-3">
                        {(["Windows", "macOS", "Linux"] as const).map((platform) => {
                          const list = assets.filter((asset) => platformOf(asset.name) === platform);
                          if (list.length === 0) return null;
                          return (
                            <div key={platform}>
                              <p className="text-xs font-semibold text-foreground">{platform}</p>
                              <ul className="mt-1.5 flex flex-col items-start gap-1">
                                {list.map((asset) => (
                                  <li key={asset.name}>
                                    <AssetLink asset={asset} />
                                  </li>
                                ))}
                              </ul>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="mt-2 text-xs text-muted-foreground">
                        No desktop installers attached to this release.
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* ── Build from source ─────────────────────────────────────── */}
        <section
          aria-labelledby="build-heading"
          className="mx-auto w-full max-w-5xl px-4 py-12 sm:px-6 sm:py-16"
        >
          <h2 id="build-heading" className="market-section-title text-balance text-foreground">
            Build it yourself
          </h2>
          <p className="mt-3 max-w-[65ch] text-sm leading-relaxed text-muted-foreground">
            Two commands from the repository root produce installers for the machine you are on.
            Prerequisites and the full platform matrix are in{" "}
            <span className="web3-mono text-foreground">apps/desktop/README.md</span>.
          </p>
          <pre className="web3-mono mt-5 max-w-[65ch] overflow-x-auto rounded-xl border border-border/60 bg-card px-4 py-3 text-xs text-foreground">
            <code>{`npm --prefix apps/web install
npm --prefix apps/desktop install && npm --prefix apps/desktop run build`}</code>
          </pre>
          <p className="mt-3 max-w-[65ch] text-xs leading-relaxed text-muted-foreground">
            Installers land in the bundle output under{" "}
            <span className="web3-mono text-foreground">apps/desktop</span>
            ; the README lists the exact path for each platform.
          </p>

          <div className="mt-8 flex flex-wrap gap-3">
            <Link to={user ? "/workspace" : "/signup"} className="web3-btn web3-btn-primary h-9 px-4 text-sm">
              {user ? "Open your workspace" : "Create an account"}
            </Link>
            <Link to="/market" className="web3-btn h-9 px-4 text-sm">
              Use it on the web
            </Link>
          </div>
        </section>
    </PublicPage>
  );
}
