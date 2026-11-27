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

$resXmlDir = Join-Path $root 'src-tauri\gen\android\app\src\main\res\xml'
New-Item -ItemType Directory -Force -Path $resXmlDir | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'android-network-security-config.xml') (Join-Path $resXmlDir 'network_security_config.xml')

$manifestPath = Join-Path $root 'src-tauri\gen\android\app\src\main\AndroidManifest.xml'
if (-not (Test-Path $manifestPath)) {
    throw "AndroidManifest.xml not found at $manifestPath"
}

$manifest = Get-Content $manifestPath -Raw
if ($manifest -notmatch 'android\.permission\.CAMERA') {
    $manifest = $manifest -replace '(<manifest\b[^>]*>)', "`$1`r`n    <uses-permission android:name=`"android.permission.CAMERA`" />`r`n    <uses-feature android:name=`"android.hardware.camera`" android:required=`"false`" />"
}
if ($manifest -notmatch 'android:networkSecurityConfig=') {
    $manifest = $manifest -replace '<application\b', '<application android:networkSecurityConfig="@xml/network_security_config"'
}
if ($manifest -notmatch 'android:usesCleartextTraffic=') {
    $manifest = $manifest -replace '<application\b', '<application android:usesCleartextTraffic="true"'
}
Set-Content -Path $manifestPath -Value $manifest -NoNewline

Write-Host 'Android project initialized and patched with CAMERA permission + LAN networkSecurityConfig.'
