# SiteSurveyor: Microsoft Store listing (English)

## Short description

Run surveying projects end to end: clients, schedules, quotes and invoices, plus an Earth Observation Sandbox that runs its own engine in a Docker container on your PC.

## Description

SiteSurveyor is a surveying workspace that carries a job from the first client enquiry to the signed deliverable. Project management, field data and Earth observation sit in the same application, so the map, the files and the invoices finally describe the same job.

Run the practice: add clients and contacts, open projects with their sites and areas of interest, schedule the work, dispatch it to professionals, and see what is outstanding from a business dashboard. Members join a workspace with roles, chat carries mentions, and activity such as a deliverable appearing reaches the people who need it. Quotes, invoices and credit balances are part of the same app rather than a spreadsheet next door.

Run the survey: the Sandbox starts the app's Earth Observation engine as a local Docker container, so the analysis runs on this machine and your rasters stay on it. The engine serves the workspace side today — the survey catalogue, the area of interest, a layer index with real min/max/mean/std and histograms for the GeoTIFFs in the workspace, saved console snippets and the settings a project saved, with a file manager for uploads, downloads and folders. The raster pipeline is not finished: fetching satellite coverages, scoring a survey, map tiling, click-to-identify, layer upload, dossiers and the console runner are not available yet, and each one says so instead of failing quietly. Docker Desktop has to be installed and running; the app checks for it and tells you what is missing.

SiteSurveyor AI sits beside the work: describe what you need and it queries the projects, quotes, jobs, assets and CAD drawings you already have open as context, then reads back the record it wrote before reporting success.

Invoices settle through Solana USDC from any Solana wallet, or through a card and mobile-money prepaid balance. Every workspace file can also be anchored on Solana: the SHA-256 digest of the exact bytes is written to the chain in a signed memo, so a client, an auditor or a regulator can recompute the hash later and confirm the file has not changed since it was signed.

The same workspace opens in the browser at sitesurveyor.tech, so a project started at the office can be finished in the field. The Sandbox is the one screen that needs this Windows app, because it needs the engine container.

## Product features

- Survey project management: clients, projects, sites and schedules
- Dispatch work to professionals and follow progress from a business dashboard
- Quotes, invoices and credit balances in the same workspace
- Team workspaces with roles, mentions and activity notifications
- Target coordinates and areas of interest recorded with the survey
- Earth Observation engine run locally in Docker, with no hosted service in the loop
- Layer index with real statistics and histograms for the workspace's GeoTIFFs
- Workspace file manager for uploads, downloads and folders, with versions
- Saved console snippets and per-project engine settings kept with the workspace
- SiteSurveyor AI queries workspace records, files and CAD drawings
- Settle invoices with USDC on Solana or a card and mobile-money prepaid balance
- Anchor workspace files on Solana to prove they have not been altered
- The same workspace on Windows and on the web, with the Sandbox on Windows

## Other fields

- Copyright: © 2026 SiteSurveyor
- Developed by: SiteSurveyor
- Keywords: surveying, land survey, project management, geospatial, GIS, remote sensing, earth observation, DEM, satellite imagery, mapping, Copernicus
- Additional system requirements: Windows 10 (1809) or later, 64 bit. WebView2 Runtime is installed by the package. Docker Desktop is required for the Earth Observation Sandbox. 4 GB RAM minimum, 8 GB recommended. An internet connection is required to sign in and to sync the workspace; the engine runs on this machine.
- Support contact: info@sitesurveyor.tech
