param(
  # Values from Partner Center: Product management > Product identity.
  # Copy the file, fill it in, and keep the filled one out of git.
  [string]$Identity = "$PSScriptRoot\identity.json",

  # The release binary. Default is the Tauri build output.
  [string]$App = "$PSScriptRoot\..\src-tauri\target\release\sitesurveyor-desktop.exe",

  # Where the package lands.
  [string]$Out = "$PSScriptRoot\..\src-tauri\target\release\bundle\msix\SiteSurveyor.msix",

  # Optional: a .pfx and its password, for signing a package you install by hand.
  # The Store re-signs whatever you upload, so this is not needed to submit.
  [string]$Pfx,
  [string]$PfxPassword,

  [switch]$KeepLayout
)

$ErrorActionPreference = 'Stop'

function Write-Step($message) { Write-Host "==> $message" -ForegroundColor Cyan }

# --- inputs ---------------------------------------------------------------
if (-not (Test-Path $Identity)) {
  throw "No identity file at $Identity. Copy identity.example.json to identity.json and fill it in from Partner Center > Product identity."
}
if (-not (Test-Path $App)) {
  throw "No application binary at $App. Build the desktop app first (npm --prefix apps/desktop run tauri build), or pass -App."
}

$id = Get-Content $Identity -Raw | ConvertFrom-Json
foreach ($field in 'identityName', 'publisher', 'publisherDisplayName', 'displayName') {
  if (-not $id.$field) { throw "identity.json is missing '$field'." }
}

# --- version --------------------------------------------------------------
# MSIX wants four numeric parts; tauri.conf.json carries three.
$tauriConf = Get-Content "$PSScriptRoot\..\src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json
$version = $tauriConf.version
$parts = @($version.Split('.') | ForEach-Object { [int]$_ })
while ($parts.Count -lt 4) { $parts += 0 }
$msixVersion = ($parts[0..3] -join '.')
if ($parts.Count -gt 4) { throw "Version '$version' has more than four parts." }

# --- staging --------------------------------------------------------------
$layout = Join-Path ([System.IO.Path]::GetTempPath()) ("sitesurveyor-msix-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $layout | Out-Null
Write-Step "staging in $layout"

Copy-Item $App (Join-Path $layout 'sitesurveyor-desktop.exe')
New-Item -ItemType Directory -Path (Join-Path $layout 'Assets') | Out-Null
foreach ($asset in 'StoreLogo.png', 'Square44x44Logo.png', 'Square150x150Logo.png', 'Square310x310Logo.png') {
  $source = Join-Path "$PSScriptRoot\..\src-tauri\icons" $asset
  if (-not (Test-Path $source)) { throw "Missing tile asset $source" }
  Copy-Item $source (Join-Path $layout "Assets\$asset")
}

$manifest = Get-Content "$PSScriptRoot\AppxManifest.xml" -Raw
$manifest = $manifest.
  Replace('__IDENTITY_NAME__', $id.identityName).
  Replace('__PUBLISHER__', $id.publisher).
  Replace('__VERSION__', $msixVersion).
  Replace('__DISPLAY_NAME__', $id.displayName).
  Replace('__PUBLISHER_DISPLAY_NAME__', $id.publisherDisplayName).
  Replace('__DESCRIPTION__', $(if ($id.description) { $id.description } else { $id.displayName }))
Set-Content -Path (Join-Path $layout 'AppxManifest.xml') -Value $manifest -Encoding UTF8

# --- makeappx -------------------------------------------------------------
$makeappx = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin' -Recurse -Filter 'makeappx.exe' -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\x64\\' } |
  Sort-Object FullName -Descending |
  Select-Object -First 1
if (-not $makeappx) {
  throw 'makeappx.exe not found. Install the Windows SDK (Windows App Certification Kit includes it) or run this on a build agent that has it.'
}
Write-Step "packing with $($makeappx.FullName)"

$outDir = Split-Path -Parent $Out
if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
if (Test-Path $Out) { Remove-Item $Out -Force }

& $makeappx.FullName pack /d $layout /p $Out /o
if ($LASTEXITCODE -ne 0) { throw "makeappx failed with exit code $LASTEXITCODE" }

# --- optional local signing ------------------------------------------------
if ($Pfx) {
  $signtool = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin' -Recurse -Filter 'signtool.exe' -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match '\\x64\\' } |
    Sort-Object FullName -Descending |
    Select-Object -First 1
  if (-not $signtool) { throw 'signtool.exe not found.' }
  Write-Step 'signing for local installation'
  & $signtool.FullName sign /fd SHA256 /a /f $Pfx /p $PfxPassword $Out
  if ($LASTEXITCODE -ne 0) { throw "signtool failed with exit code $LASTEXITCODE" }
}

if (-not $KeepLayout) { Remove-Item $layout -Recurse -Force -ErrorAction SilentlyContinue }

$size = [math]::Round((Get-Item $Out).Length / 1MB, 1)
Write-Step "packaged $Out ($size MB, version $msixVersion, $($id.identityName))"
