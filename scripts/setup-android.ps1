# Installa la toolchain minima per compilare l'app controller Android (senza Android Studio).
# JDK 17 (winget) + Android SDK cmdline-tools + platform-tools + build-tools + Gradle.
# Uso:  pwsh -File scripts/setup-android.ps1
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Root   = 'D:\Android'
$Sdk    = Join-Path $Root 'sdk'
$Gradle = Join-Path $Root 'gradle'
$GradleVer = '8.7'
$CmdToolsUrl = 'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip'
$GradleUrl   = "https://services.gradle.org/distributions/gradle-$GradleVer-bin.zip"

New-Item -ItemType Directory -Force $Root, $Sdk, $Gradle | Out-Null

# --- JDK 17 ---------------------------------------------------------------
function Find-Jdk {
  $cands = @()
  $cands += Get-ChildItem 'C:\Program Files\Microsoft' -Directory -Filter 'jdk-17*' -ErrorAction SilentlyContinue
  $cands += Get-ChildItem 'C:\Program Files\Eclipse Adoptium' -Directory -Filter 'jdk-17*' -ErrorAction SilentlyContinue
  $cands | Where-Object { Test-Path (Join-Path $_.FullName 'bin\java.exe') } | Select-Object -First 1
}
$jdk = Find-Jdk
if (-not $jdk) {
  Write-Host '>> Installo Microsoft OpenJDK 17 con winget...'
  winget install --id Microsoft.OpenJDK.17 -e --silent --accept-package-agreements --accept-source-agreements --disable-interactivity
  $jdk = Find-Jdk
  if (-not $jdk) { throw 'JDK 17 non trovato dopo installazione' }
}
$env:JAVA_HOME = $jdk.FullName
$env:Path = "$($env:JAVA_HOME)\bin;$env:Path"
Write-Host ">> JAVA_HOME = $env:JAVA_HOME"

# --- Android cmdline-tools ------------------------------------------------
$sdkManager = Join-Path $Sdk 'cmdline-tools\latest\bin\sdkmanager.bat'
if (-not (Test-Path $sdkManager)) {
  Write-Host '>> Scarico Android cmdline-tools...'
  $zip = Join-Path $Root 'cmdtools.zip'
  Invoke-WebRequest $CmdToolsUrl -OutFile $zip
  $tmp = Join-Path $Root 'cmdtools-tmp'
  if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
  Expand-Archive $zip $tmp
  New-Item -ItemType Directory -Force (Join-Path $Sdk 'cmdline-tools') | Out-Null
  Move-Item (Join-Path $tmp 'cmdline-tools') (Join-Path $Sdk 'cmdline-tools\latest')
  Remove-Item -Recurse -Force $tmp, $zip
}
$env:ANDROID_HOME = $Sdk
$env:ANDROID_SDK_ROOT = $Sdk

Write-Host '>> Accetto licenze e installo pacchetti SDK...'
$yes = ('y' + [Environment]::NewLine) * 30
$yes | & $sdkManager --sdk_root=$Sdk --licenses | Out-Null
& $sdkManager --sdk_root=$Sdk 'platform-tools' 'platforms;android-34' 'build-tools;34.0.0'

# --- Gradle -----------------------------------------------------------------
$gradleBat = Join-Path $Gradle "gradle-$GradleVer\bin\gradle.bat"
if (-not (Test-Path $gradleBat)) {
  Write-Host ">> Scarico Gradle $GradleVer..."
  $zip = Join-Path $Root 'gradle.zip'
  Invoke-WebRequest $GradleUrl -OutFile $zip
  Expand-Archive $zip $Gradle
  Remove-Item $zip
}

# --- Variabili utente persistenti -----------------------------------------
[Environment]::SetEnvironmentVariable('JAVA_HOME', $env:JAVA_HOME, 'User')
[Environment]::SetEnvironmentVariable('ANDROID_HOME', $Sdk, 'User')

Write-Host ''
Write-Host '== Toolchain pronta =='
Write-Host "JAVA_HOME    = $env:JAVA_HOME"
Write-Host "ANDROID_HOME = $Sdk"
Write-Host "adb          = $Sdk\platform-tools\adb.exe"
Write-Host "gradle       = $gradleBat"
