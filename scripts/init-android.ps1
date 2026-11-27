param(
    [switch]$SkipInit
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $env:ANDROID_HOME) {
    $defaultSdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
    if (Test-Path $defaultSdk) {
        $env:ANDROID_HOME = $defaultSdk
    } else {
        throw "ANDROID_HOME is not set and $defaultSdk was not found. Install Android Studio / SDK first (see docs/MOBILE_ANDROID_SETUP.md)."
    }
}

if (-not $env:NDK_HOME) {
    $ndkDir = Join-Path $env:ANDROID_HOME 'ndk'
    if (Test-Path $ndkDir) {
        $latestNdk = Get-ChildItem $ndkDir -Directory | Sort-Object Name -Descending | Select-Object -First 1
        if ($latestNdk) {
            $env:NDK_HOME = $latestNdk.FullName
        }
    }
}

if (-not $env:NDK_HOME -or -not (Test-Path $env:NDK_HOME)) {
    throw "NDK_HOME is not set. Install Android NDK (Side by side) via Android Studio SDK Manager."
}

Write-Host "Using ANDROID_HOME=$($env:ANDROID_HOME)"
Write-Host "Using NDK_HOME=$($env:NDK_HOME)"

$requiredTargets = @(
    'aarch64-linux-android',
    'armv7-linux-androideabi',
    'x86_64-linux-android'
)
$installed = rustup target list --installed
foreach ($target in $requiredTargets) {
    if ($installed -notcontains $target) {
        Write-Host "Installing Rust target $target..."
        rustup target add $target
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
}

if (-not $SkipInit -and -not (Test-Path 'src-tauri\gen\android')) {
    Write-Host 'Initializing Tauri Android Gradle project...'
    cargo tauri android init --ci
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

cargo tauri icon src-tauri\icons\icon.png
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

python (Join-Path $PSScriptRoot 'patch-android-project.py')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
