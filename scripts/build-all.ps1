# Builds every version from the same code and puts them side by side in release\<version>\:
# the Windows installer, the Windows program itself, the Android APK, and the Linux AppImage and
# .deb (built inside WSL, Ubuntu-24.04, by scripts/linux-build.sh).
#
#   powershell -ExecutionPolicy Bypass -File scripts\build-all.ps1              # check, then build all
#   powershell -ExecutionPolicy Bypass -File scripts\build-all.ps1 -Install     # also install the APK on the phone
#   powershell -ExecutionPolicy Bypass -File scripts\build-all.ps1 -SkipChecks  # skip type check and engine tests
#   powershell -ExecutionPolicy Bypass -File scripts\build-all.ps1 -Only pc     # or android, linux; both = pc and android
#
# The version comes from src-tauri\tauri.conf.json; Tauri gives the APK the same one.

param(
    [switch]$Install,
    [switch]$SkipChecks,
    [ValidateSet('all', 'both', 'pc', 'android', 'linux')][string]$Only = 'all'
)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content (Join-Path $root 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json).version
$out = Join-Path $root "release\$version"
New-Item -ItemType Directory -Force $out | Out-Null
$started = Get-Date

function Step($text) { Write-Host "`n=== $text ===" -ForegroundColor Cyan }
function Run($what, [scriptblock]$block) {
    & $block
    if ($LASTEXITCODE -ne 0) { throw "$what failed (exit code $LASTEXITCODE), see the output above." }
}

Write-Host "SoSamb0 Music $version -> $out"

Push-Location $root
try {
    if (-not $SkipChecks) {
        Step 'Type check'
        Run 'npm run check' { npm run check }
        Step 'Audio engine tests'
        Push-Location (Join-Path $root 'src-tauri')
        try { Run 'cargo test' { cargo test --lib } } finally { Pop-Location }
    }

    $want = @{
        pc      = $Only -in 'all', 'both', 'pc'
        android = $Only -in 'all', 'both', 'android'
        linux   = $Only -in 'all', 'linux'
    }

    if ($want.pc) {
        Step 'Windows'
        # A copy started from the build folder keeps the exe locked. The installed player (in its own
        # folder) is left running.
        $built = Join-Path $root 'src-tauri\target\release\SoSamb0 Music.exe'
        Get-Process 'SoSamb0 Music' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $built } | Stop-Process -Force
        Run 'Windows build' { npm run tauri build }
        $release = Join-Path $root 'src-tauri\target\release'
        $setup = Get-ChildItem (Join-Path $release 'bundle\nsis') -Filter "*$version*setup.exe" | Select-Object -First 1
        if (-not $setup) { throw 'Windows installer not found in src-tauri\target\release\bundle\nsis.' }
        Copy-Item $setup.FullName (Join-Path $out "SoSamb0-Music-$version-setup.exe") -Force
        Copy-Item (Join-Path $release 'SoSamb0 Music.exe') (Join-Path $out "SoSamb0-Music-$version-portable.exe") -Force
    }

    if ($want.android) {
        Step 'Android'
        $androidArgs = @('-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'android-build.ps1'))
        if ($Install) { $androidArgs += '-Install' }
        Run 'Android build' { & powershell.exe @androidArgs }
        Copy-Item (Join-Path $root 'SoSamb0-Music-arm64.apk') (Join-Path $out "SoSamb0-Music-$version-arm64.apk") -Force
    }

    if ($want.linux) {
        Step 'Linux'
        # The script copies the repository into WSL, builds there and copies the packages back.
        $wslPath = '/mnt/' + $root.Substring(0, 1).ToLower() + ($root.Substring(2) -replace '\\', '/') + '/scripts/linux-build.sh'
        Run 'Linux build' { wsl.exe -d Ubuntu-24.04 -- bash $wslPath }
    }
} finally {
    Pop-Location
}

Step 'Done'
Get-ChildItem $out | Where-Object { $_.LastWriteTime -ge $started } | ForEach-Object {
    Write-Host ("{0,-40} {1,6:N1} MB" -f $_.Name, ($_.Length / 1MB))
}
Write-Host "Folder: $out"
