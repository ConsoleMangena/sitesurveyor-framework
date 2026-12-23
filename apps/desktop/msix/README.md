# Submitting SiteSurveyor to the Microsoft Store as MSIX

Policy **10.2.9** failed the MSI submission because the installer is not signed by
a certificate that chains to the Microsoft Trusted Root Program. There are two
ways out, and they are not equal for a publisher based in Zimbabwe:

| Route | Cost | Reality |
| --- | --- | --- |
| Sign the MSI (Azure Trusted Signing, as the report suggests) | ~$10/month | Not available: Trusted Signing identity validation is limited to US and Canada organisations, and new individual validations are paused |
| Sign the MSI with an OV/EV certificate | ~$200+/year, hardware token or cloud HSM, business verification | Works, keeps the current MSI, keeps the in-app updater |
| **Ship MSIX** | **Free** | The Store signs the package for you, and hosts it |

This directory is the third option, and the one the report itself recommends.

## What is already here

- `AppxManifest.xml`: the package manifest, with `runFullTrust` and placeholders
  for the four values Partner Center owns. It declares no WebView2 dependency —
  see "No WebView2 dependency" below.
- `build-msix.ps1`: stages the release binary and tile assets, fills the
  manifest, runs `makeappx.exe` from the installed Windows SDK, and optionally
  signs with a `.pfx` for local installation.
- `identity.example.json`: copy to `identity.json` (git-ignored) and fill it in.

Verified locally: `build-msix.ps1` produces a 19.7 MB `SiteSurveyor.msix` at
version `2.2.1.0`, accepted by `makeappx` (which validates the manifest schema).

## The four values you must copy from Partner Center

Product management > **Product identity**:

```json
{
  "identityName": "Package/Identity/Name",
  "publisher": "Package/Identity/Publisher (the CN=... string)",
  "publisherDisplayName": "Publisher/Display name, e.g. Eineva Labs",
  "displayName": "SiteSurveyor",
  "description": "Geospatial survey workspace"
}
```

They are assigned, not chosen. A package whose identity differs by one character
is rejected with `Invalid package identity name` or `Invalid package publisher`.

## Order of work

1. **Delete the Win32 (MSI/EXE) app name** in Partner Center. The report says it
   explicitly: one name cannot be reserved for both a Win32 app and an MSIX app.
   Delete the Win32 submission first, then create the new product, and take the
   identity values from *that* product.
2. Build the desktop app: `npm --prefix apps/desktop run tauri build`.
3. Fill `identity.json`, then run:

   ```powershell
   powershell -File apps/desktop/msix/build-msix.ps1
   ```

   The package lands in `apps/desktop/src-tauri/target/release/bundle/msix/`.
4. In Partner Center, add the package, then fill the same listing fields again
   (the submission is a new product, so the listing from the Win32 app does not
   travel with it). There is no checked-in listing copy — this README used to
   point at `store/listing-en.md` and `store/`, and neither has ever existed in
   this repository. Take the description and screenshots from the live Win32
   listing before it is deleted, or write them again.
5. Submit. The Store signs and hosts the package.

## Building it in CI, and where the file goes

The release workflow packages the MSIX on every `v*` tag, in a job called
`msix` that runs after the installer matrix. It calls this directory's
`build-msix.ps1` with the same binary `tauri build` would have bundled, so the
package and the installers never describe different builds.

The four identity values are repository **variables**, not secrets — they are
printed in the package and assigned by Partner Center, so there is nothing to
hide:

| Variable | Where it comes from |
| --- | --- |
| `MSIX_IDENTITY_NAME` | Product identity › Package/Identity/Name |
| `MSIX_PUBLISHER` | Product identity › Package/Identity/Publisher (`CN=…`) |
| `MSIX_PUBLISHER_DISPLAY_NAME` | Product identity › Publisher/Display name |
| `MSIX_DISPLAY_NAME` | The listing name, e.g. `SiteSurveyor` |
| `MSIX_DESCRIPTION` | Optional; falls back to the display name |

The job skips itself when `MSIX_IDENTITY_NAME` is unset, so a fork builds
installers and publishes nothing to a store it does not own. With the variables
set, a tag produces `SiteSurveyor_<version>_x64.msix` and attaches it to the
release, alongside the MSI and NSIS files the updater needs.

Two entry points, because a release and a "show me the package" are different
requests:

| You want | Run |
| --- | --- |
| the package as part of a release | push a `v*` tag — job `msix` in `desktop-release.yml` |
| the package now, without a tag | Actions ▸ *Microsoft Store MSIX (on demand)* ▸ Run workflow, or `gh workflow run desktop-msix.yml` |

The on-demand workflow (`.github/workflows/desktop-msix.yml`) compiles only the
Windows binary, keeps the file as the `sitesurveyor-msix` artifact, and attaches
it to a release only when given a tag through its input. It fails loudly when the
identity variables are missing, because a dispatch is a person asking for a file
and a skipped job answers nothing.

Local check, 2026-12-16 on Windows 11 with SDK 10.0.26100: the script packaged
the `2.3.0` binary into a 10.4 MB package at version `2.3.0.0`, signed it with a
self-signed certificate, installed it with `Add-AppxPackage`, and the shell
launched. Two things that check settled, both now fixed in the manifest and the
script's documentation:

- the certificate must be trusted in `LocalMachine\TrustedPeople`; the per-user
  store is not enough, and deployment stops at `0x800B0109`;
- the WebView2 `PackageDependency` had to go — with it, installation failed at
  `0x80073CF3` on a machine whose runtime came from Edge the ordinary way.

### The download link

The Store serves the package it certifies. Everywhere else, the link that exists without any upload
step is the release asset, and its shape never changes:

```text
https://github.com/ConsoleMangena/sitesurveyor-framework/releases/download/v<version>/SiteSurveyor_<version>_x64.msix
```

For v2.3.0 that URL does not resolve yet — the `msix` job is skipped while the `MSIX_*` variables are
unset, so the file is simply not in the release.

A mirror (the `downloads` bucket on Supabase, say) is optional, and then two conditions decide
whether the public URL serves a file. Both are easy to get wrong:

1. the `downloads` bucket must be **public** — a private bucket answers the
   public URL with `{"statusCode":"404","error":"not_found",…,"code":"NoSuchKey"}`,
   which reads like a missing file rather than a policy;
2. the object path must match byte for byte, case included. `v02.2.1` and
   `v2.2.1` are different prefixes, and the old MSI was published under the
   first while the version is written without a leading zero everywhere else.

The auth screens link this mirror directly (the "Download for Windows" action under the card),
built from `VITE_SUPABASE_URL` plus the path above, so an upload that skips the bucket leaves a
button that downloads a JSON 404. The web bundle probes the object once with `HEAD`: a definitive
404 swaps the button for "not published yet", anything else leaves it in place. Bump
`DESKTOP_RELEASE.version` in `apps/web/src/config/links.ts` with every release — it is the one copy
of the version the browser cannot read from `tauri.conf.json`.

Upload with the CLI (needs a service-role key or the dashboard):

```bash
supabase storage cp "apps/desktop/src-tauri/target/release/bundle/msix/SiteSurveyor_2.3.0_x64.msix" \
  ss:///downloads/v2.3.0/SiteSurveyor_2.3.0_x64.msix --experimental
```

## Things that change once the app is MSIX


- **The Store owns updates.** The Tauri updater must not run inside the package:
  `WindowsApps` is immutable, so the download will fail or install nothing. The
  Store build needs the update check hidden, which is a flag in the web build
  (`VITE_STORE_BUILD=1`) rather than a code change per release.
- **App data lives in the package container.** `%LOCALAPPDATA%` writes go to
  `Packages\<PackageFullName>\LocalCache\Local\...`. Server-side workspace data is
  unaffected, but anything the shell keeps on disk (connection settings, a local
  engine workspace) moves with it.
- **The version must be four parts.** `tauri.conf.json` says `2.3.0`; the script
  writes `2.3.0.0`. Every resubmission needs a higher version, and Partner Center
  refuses a lower package version than the last one accepted.
- **No WebView2 dependency.** The manifest used to declare
  `<PackageDependency Name="Microsoft.WebView2" …>`, on the theory that the Store
  would supply the framework. It does not: the Evergreen runtime is a Win32
  install, no matching framework package exists on a machine where Edge put the
  runtime down the ordinary way, and installation failed with `0x80073CF3`
  ("depends on a framework that could not be found"). The dependency is gone.
  The shell renders in the Evergreen runtime, which Windows 11 and every Windows
  10 with Edge already have; nothing is bundled, so the package stays at 10.4 MB
  instead of 150 MB.
