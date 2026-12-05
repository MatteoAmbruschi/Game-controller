# Compila l'APK del controller e (opzionale) lo installa sul telefono via adb.
#   pwsh -File scripts/build-apk.ps1            -> dist-apk/swing-controller.apk
#   pwsh -File scripts/build-apk.ps1 -Install   -> compila + adb install + avvia
param([switch]$Install)
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Android = Join-Path $Root 'android'
$Sdk = 'D:\Android\sdk'
$Gradle = 'D:\Android\gradle\gradle-8.7\bin\gradle.bat'
$Adb = Join-Path $Sdk 'platform-tools\adb.exe'

if (-not $env:JAVA_HOME -or -not (Test-Path $env:JAVA_HOME)) {
  $jdk = Get-ChildItem 'C:\Program Files\Microsoft' -Directory -Filter 'jdk-17*' | Select-Object -First 1
  $env:JAVA_HOME = $jdk.FullName
}
$env:ANDROID_HOME = $Sdk
Set-Content -Path (Join-Path $Android 'local.properties') -Value ("sdk.dir=" + ($Sdk -replace '\\', '\\\\'))

Push-Location $Android
try {
  & $Gradle --no-daemon -q assembleRelease
  if ($LASTEXITCODE -ne 0) { throw "Build Gradle fallita ($LASTEXITCODE)" }
} finally { Pop-Location }

$apk = Join-Path $Android 'app\build\outputs\apk\release\app-release.apk'
$outDir = Join-Path $Root 'dist-apk'
New-Item -ItemType Directory -Force $outDir | Out-Null
Copy-Item $apk (Join-Path $outDir 'swing-controller.apk') -Force
Write-Host "APK: $outDir\swing-controller.apk"

if ($Install) {
  & $Adb install -r -g (Join-Path $outDir 'swing-controller.apk')
  if ($LASTEXITCODE -ne 0) { throw 'adb install fallito (Debug USB attivo? Su MIUI anche "Installa tramite USB")' }
  & $Adb shell am start -n dev.swing.controller/.MainActivity | Out-Null
  Write-Host 'Installato e avviato sul telefono.'
}
