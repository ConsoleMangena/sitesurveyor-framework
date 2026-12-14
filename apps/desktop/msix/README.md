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

- `AppxManifest.xml`: the package manifest, with `runFullTrust`, the WebView2
  framework dependency, and placeholders for the four values Partner Center owns.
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
   travel with it). The copy is in `store/listing-en.md`, the artwork in `store/`.
5. Submit. The Store signs and hosts the package.

## Things that change once the app is MSIX

- **The Store owns updates.** The Tauri updater must not run inside the package:
  `WindowsApps` is immutable, so the download will fail or install nothing. The
  Store build needs the update check hidden, which is a flag in the web build
  (`VITE_STORE_BUILD=1`) rather than a code change per release.
- **App data lives in the package container.** `%LOCALAPPDATA%` writes go to
  `Packages\<PackageFullName>\LocalCache\Local\...`. Server-side workspace data is
  unaffected, but anything the shell keeps on disk (connection settings, a local
  Python environment) moves with it.
- **The version must be four parts.** `tauri.conf.json` says `2.2.1`; the script
  writes `2.2.1.0`. Every resubmission needs a higher version, and Partner Center
  refuses a lower package version than the last one accepted.
- **WebView2 is not bundled.** The manifest declares the framework dependency,
  which the Store resolves. That is what allows an offline install, and it keeps
  the package at 20 MB instead of 150 MB.
