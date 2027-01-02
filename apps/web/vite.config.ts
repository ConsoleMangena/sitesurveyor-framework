/// <reference types="vitest/config" />
import { cpus } from 'node:os'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import { VitePWA } from 'vite-plugin-pwa'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
/**
 * Where each built PDF is served from, and which file in `paper/` it is.
 *
 * `paper/framework.pdf` is the deposited edition, so it is both the document
 * and the download. The old `paper/sitesurveyor-preprint.pdf` address is kept
 * as an alias of it: that URL is in published citations and search indexes, and
 * a reader following an old link must land on the current edition rather than a
 * superseded one. Nothing emits `main.pdf` any more.
 */
const papers = new Map([
  ['paper/framework.pdf', 'framework.pdf'],
  ['paper/sitesurveyor-preprint.pdf', 'framework.pdf'],
])
const readPaper = (name: string) => readFile(path.resolve(__dirname, '../../paper', name))
const requireFromConfig = createRequire(import.meta.url)
const reactDir = path.dirname(requireFromConfig.resolve('react/package.json'))
const reactDomDir = path.dirname(requireFromConfig.resolve('react-dom/package.json'))

/**
 * Absolute path to a file inside the installed `@solana/web3.js` package.
 *
 * The package is hoisted to the workspace root by `npm install`, but a nested
 * copy under `apps/web/node_modules` is used when one exists. Resolving through
 * Node picks whichever copy is actually installed instead of assuming one.
 */
function solanaWeb3File(relative: string): string {
  return path.join(
    path.dirname(requireFromConfig.resolve('@solana/web3.js/package.json')),
    relative,
  )
}

/**
 * Vendor chunks for the production build, applied through
 * `build.rolldownOptions.output.codeSplitting.groups`.
 *
 * Vite 8 bundles with rolldown: `advancedChunks` is the deprecated alias of
 * `codeSplitting` (ignored outright when both are set) and `manualChunks` is
 * deprecated on top of that, so `codeSplitting` is the API this version
 * actually honours — Vite reads it out of `output` and forwards it to
 * rolldown unchanged.
 *
 * The goal is cache stability, not fewer bytes. Everything used to land in the
 * entry chunk, so a copy fix that touched only app code still changed that
 * chunk's hash and made repeat visitors re-download React, Supabase, Radix and
 * the icon set with it. Pinning the dependencies that move on their own
 * release cadence into named chunks lets their content hashes survive
 * app-only deploys.
 *
 * `test` is matched against module ids, so the trailing separator keeps
 * `react` from also swallowing `react-hook-form`/`react-leaflet`. Every
 * package named here is a real dependency of this app (or a dependency of
 * one), so no group can mint a chunk for something we do not ship. Higher
 * `priority` wins when two groups could claim the same module.
 */
const vendorChunkGroups = [
  {
    name: 'vendor-react',
    // `scheduler` is react-dom's own dependency and `use-sync-external-store`
    // is the React shim zustand and friends select; both move only when React
    // does, so they belong in the same chunk.
    test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler|react-router|react-router-dom|use-sync-external-store)[\\/]/,
    priority: 40,
  },
  {
    name: 'vendor-supabase',
    // The whole `@supabase` scope (auth, postgrest, realtime, storage,
    // functions) plus whatever it pulls in recursively: the client is upgraded
    // as one unit.
    test: /[\\/]node_modules[\\/]@supabase[\\/]/,
    priority: 30,
  },
  {
    name: 'vendor-ui',
    // Radix primitives and the small unstyled helpers every primitive imports.
    test: /[\\/]node_modules[\\/](?:@radix-ui|class-variance-authority|clsx|cmdk|sonner|tailwind-merge)[\\/]/,
    priority: 20,
    // `entriesAware` splits the group by which entry actually imports the
    // module, so primitives only a lazy route needs stop riding along with the
    // shell it never uses.
    entriesAware: true,
    // Splitting by entry set also splits by *accident*: two routes that import
    // the same one or two primitives get their own chunk, named after the whole
    // entry set. Measured, that was 152 chunks with 51 of them under 1 KB — a
    // request each on whatever path loads them. Merging subgroups below 4 KB
    // into the nearest neighbour takes the build to 116 chunks (14 under 1 KB),
    // one fewer request on first paint and ~0.1% fewer first-paint bytes, while
    // the genuinely route-only blocks (the whole icon/primitive payload a
    // single page pulls) keep their own chunk.
    entriesAwareMergeThreshold: 4096,
  },
  {
    name: 'vendor-icons',
    // The icon sets are the biggest single source of raw bytes and change only
    // on an upgrade, so keeping them out of the entry is worth a chunk.
    test: /[\\/]node_modules[\\/](?:@tabler[\\/]icons-react|lucide-react)[\\/]/,
    priority: 10,
    entriesAware: true,
    // Same sub-1 KB fragment problem as `vendor-ui` — the icon set made up most
    // of those 156 B - 800 B chunks. The threshold keeps a chunk only when it
    // carries enough icons to be worth the request.
    entriesAwareMergeThreshold: 4096,
  },
]

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    {
      name: 'research-papers',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const name = papers.get(req.url?.split('?')[0].slice(1) ?? '')
          if (!name) return next()
          readPaper(name).then((pdf) => {
            res.setHeader('Content-Type', 'application/pdf')
            res.end(pdf)
          }, next)
        })
      },
      /**
       * Emit the papers this checkout actually has.
       *
       * The PDFs are build output: `make -C paper` writes them, and none of them
       * are repository content. Failing the whole web build on the first
       * one that cannot be read meant a host with no LaTeX — or one where a
       * paper has not been written yet — could not produce a site at all. The
       * useful outcome is a warning plus the papers that do exist: a missing one
       * answers 404 exactly as an absent file would, and the rest of the app is
       * unaffected.
       */
      async generateBundle() {
        for (const [fileName, name] of papers) {
          let pdf: Awaited<ReturnType<typeof readPaper>>
          try {
            pdf = await readPaper(name)
          } catch (error) {
            this.warn(
              `research-papers: ${fileName} is not built, so it is not emitted ` +
                `(paper/${name}: ${(error as NodeJS.ErrnoException).code ?? 'read failed'})`,
            )
            continue
          }
          this.emitFile({ type: 'asset', fileName, source: pdf })
        }
      },
    },
    react(),
    tailwindcss(),
    ...(process.env.VITEST ? [] : [nodePolyfills()]),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: false,
      workbox: {
        cleanupOutdatedCaches: true,
        skipWaiting: true,
        clientsClaim: true,
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        // The auth bridge pages (public/auth/desktop-*.html) are reached with a
        // `?code=` query string, which a precached URL does not match, so the
        // SPA navigation fallback would otherwise serve index.html and swallow
        // the callback. PDFs are above the precache size cap, so the fallback
        // would serve index.html into the paper viewer iframe instead of the
        // file. Let both kinds of navigation go to the network.
        navigateFallbackDenylist: [/^\/auth\/desktop-/, /\.pdf$/],
        // Precache the shell and the hashed build output only: index.html, the
        // manifest, the brand marks the shell paints, the world map data and
        // the JS/CSS chunks. Bulk media stays out of the install-time download.
        // `public/logo.png` alone is ~2.5 MB and is only used by the print
        // document, the transport placeholders and the og card are never part
        // of the shell, and the paper PDF is a viewer payload — precaching that
        // set made the first visit a 7 MB download competing with the page load
        // the worker is supposed to accelerate. Media extensions are left out
        // of `globPatterns` (a PDF is above the precache size cap, and nothing
        // here needs to be first-paint), while `globIgnores` keeps the bulk
        // directories out even if an extension is added back later.
        globPatterns: [
          '**/*.{js,css,html,ico,svg,json,woff2,webmanifest}',
          // The Sandbox's mark is the one raster image the shell paints
          // (a nav row, the Sandbox title bar and the editor status bar), so
          // it is named here — 37 KB, against the 1.6 MB master beside it
          // that nothing fetches and that must stay out of the install.
          '**/rustengine-icon.png',
        ],
        globIgnores: [
          '**/images/**',
          '**/og/**',
          '**/paper/**',
          '**/logo.png',
          '**/email-logo.png',
          // Appearance alternatives: the shell only renders Manrope, and the
          // mono faces back the code/terminal surfaces. Inter and Plex Sans are
          // only fetched once someone picks that typeface in settings, so
          // precaching them would spend ~116 KB of install on a choice most
          // visitors never make. The `static-media` runtime route below still
          // keeps them once the chosen face has actually been used.
          '**/fonts/inter-latin-variable.woff2',
          '**/fonts/ibm-plex-sans-latin-variable.woff2',
        ],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/[^/]+\.(?:png|jpg|jpeg|svg|webp|ico)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'images',
              expiration: { maxEntries: 100, maxAgeSeconds: 60 * 60 * 24 * 365 },
            },
          },
          {
            // The media the precache no longer holds: the print logo, the
            // transport placeholders, the og share cards, the paper PDF and the
            // typefaces that are not the shell default. Network-first so a
            // redeploy still reaches them (these files are not content-hashed),
            // with the cached copy as the offline answer once a page has asked
            // for them — and a visitor who picked Inter has already fetched it
            // here, so that choice still survives going offline.
            urlPattern: /\/(?:logo\.png|email-logo\.png|images\/|og\/|paper\/|fonts\/)/i,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'static-media',
              expiration: { maxEntries: 40, maxAgeSeconds: 60 * 60 * 24 * 30 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Never cache authenticated Supabase API responses. Stale profile or
            // workspace data can keep the app in a false loading state.
            urlPattern: /^https:\/\/.+\.supabase\.co\/rest\/v1\/.*/i,
            handler: 'NetworkOnly',
          },
          {
            urlPattern: /^https:\/\/.+\.supabase\.co\/storage\/v1\/object\/public\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'supabase-public-assets',
              expiration: { maxEntries: 150, maxAgeSeconds: 60 * 60 * 24 * 30 },
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
      },
    }),
  ],
  // @solana/web3.js (v1) and its deps reference Node's `global`. Alias it to
  // globalThis so the browser bundle resolves it; `Buffer` is polyfilled in
  // src/main.tsx.
  define: {
    global: 'globalThis',
  },
  // Root-relative base ensures deep routes (e.g. /market) resolve assets
  // properly on direct load or refresh on web/Render/Nginx.
  base: '/',

  // Host 0.0.0.0 allows mobile devices on the same Wi-Fi network to test the dev server.
  server: {
    host: true,
    port: 5174,
    strictPort: true,
  },

  build: {
    target: 'es2022',
    rolldownOptions: {
      output: {
        codeSplitting: { groups: vendorChunkGroups },
      },
    },
  },
  optimizeDeps: { rolldownOptions: { transform: { target: 'es2022' } } },
  resolve: {
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    alias: {
      react: reactDir,
      'react-dom': reactDomDir,
      'react/jsx-runtime': path.join(reactDir, 'jsx-runtime.js'),
      'react/jsx-dev-runtime': path.join(reactDir, 'jsx-dev-runtime.js'),
      '@': path.resolve(__dirname, './src'),
      // Tests only: use @solana/web3.js' browser ESM build; the node CJS
      // build native-requires rpc-websockets, which ships a nested ESM-in-CJS
      // `uuid` copy Vitest cannot load. The ESM build's rpc-websockets import
      // goes through Vite resolution and lands on the stub below (unit tests
      // never open websocket subscriptions).
      ...(process.env.VITEST
        ? {
            '@solana/web3.js': solanaWeb3File('lib/index.browser.esm.js'),
            'rpc-websockets': path.resolve(
              __dirname,
              './src/test-shims/rpc-websockets.ts',
            ),
          }
        : {}),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    // Component suites can exceed 5s on a cold CI runner while jsdom and
    // Leaflet/Router modules compile; 20s keeps slow machines honest without
    // hiding a genuinely stuck test.
    //
    // The ceiling is 20s rather than 10s because several page tests are long
    // interaction chains — ProjectHubPage walks open, switch tab, back,
    // forward, exit — and each step waits on its own `findBy*` budget. Those
    // budgets are paid in sequence, so on a loaded machine the chain can
    // legitimately need more than 10s without a single step being wrong. A
    // stuck test still fails, just later than before.
    testTimeout: 20000,
    // Tests must run on a fresh clone without a .env file. The Supabase client
    // throws at module load when these are absent, so suites that import it
    // would otherwise fail before running. Values are inert placeholders —
    // no test should reach the network.
    env: {
      VITE_PUBLIC_APP_URL: process.env.VITE_PUBLIC_APP_URL ?? 'https://sitesurveyor.tech',
      VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL ?? 'https://test.supabase.co',
      VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY ?? 'test-anon-key',
      VITE_SOLANA_CLUSTER: process.env.VITE_SOLANA_CLUSTER ?? 'devnet',
    },
    // `vmThreads` shares one realm between the jsdom globals and Node's
    // `TextEncoder`. The `forks` pool gives them different `Uint8Array`
    // constructors, and `tweetnacl` then rejects encoded input as
    // "unexpected type, use Uint8Array".
    pool: 'vmThreads',
    // vmThreads workers share one process heap, and v8 coverage data
    // accumulates across the run until CI workers die ("Maximum call stack
    // size exceeded", "Worker exited unexpectedly"). Fewer workers bounds the
    // concurrent VM count. Keep the parallel path: serial runs (maxWorkers 1
    // or fileParallelism false) skip per-file VM teardown and leak RTL's DOM
    // cleanup across files.
    //
    // A local run used to take every core, and on a 12-core machine that is 12
    // jsdom realms competing for 12 threads while the OS also wants them. Cold
    // first renders then overran `waitFor`'s one-second default and the suite
    // failed a few tests at random — never the same ones. Half the cores keeps
    // every worker on a real core, which is what CI's fixed 2 already did.
    maxWorkers: process.env.CI ? 2 : Math.max(2, Math.floor(cpus().length / 2)),
    // One retry absorbs the rare runner hiccup on CI; local runs stay strict.
    retry: process.env.CI ? 1 : 0,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'html', 'lcov'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/test-setup.ts',
        'src/test-shims/**',
        'src/lib/supabase/types.ts',
        'src/**/*.d.ts',
      ],
      // Floors only, set just under today's suite so they catch a real
      // regression without failing on normal churn. Raise them as the untested
      // page components gain tests.
      thresholds: {
        statements: 20,
        branches: 18,
        functions: 16,
        lines: 20,
      },
    },
  },
})
