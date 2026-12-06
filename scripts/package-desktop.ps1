param([string]$EngineRoot=$env:UE_ROOT,[switch]$Preview)
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $root
try {
    if (!$Preview -and !$EngineRoot) {
        $entry=Get-ChildItem 'HKLM:\SOFTWARE\EpicGames\Unreal Engine' -ErrorAction SilentlyContinue |
            Sort-Object PSChildName -Descending | Select-Object -First 1
        if ($entry) {$EngineRoot=(Get-ItemProperty $entry.PSPath).InstalledDirectory}
    }
    if (!$Preview -and (!$EngineRoot -or !(Test-Path -LiteralPath (Join-Path $EngineRoot 'Engine/Binaries/Win64/UnrealEditor-Cmd.exe')))) {
        throw 'Editor UE5 assente. Specificare -EngineRoot oppure UE_ROOT per compilare il client nativo.'
    }
    npm.cmd run desktop:build
    if ($LASTEXITCODE) {throw 'Build del servizio o degli asset fallita.'}
    $label=if($Preview){'Anteprima'}else{'Unreal'}
    $out=Join-Path $root "desktop/dist/SwingGolf-$label-$(Get-Date -Format yyyyMMdd-HHmmss)"
    New-Item -ItemType Directory -Path $out | Out-Null
    if (!$Preview) {
        $project=Join-Path $root 'desktop/SwingGolf.uproject'
        $cook=Join-Path $root 'desktop/build_content.py'
        $marker=Join-Path $root 'desktop/Content/CourseData/ready.txt'
        & "$EngineRoot/Engine/Build/BatchFiles/Build.bat" SwingGolfEditor Win64 Development "-Project=$project" -WaitMutex
        if($LASTEXITCODE){throw 'Compilazione del modulo Unreal fallita.'}
        $start=[DateTime]::UtcNow
        & "$EngineRoot/Engine/Binaries/Win64/UnrealEditor-Cmd.exe" $project "-ExecutePythonScript=$cook" -unattended -nosplash -stdout
        # The marker is written as the import script's last step. UE 5.8 can crash while tearing down the
        # process after a clean "Exiting", so the exit code alone does not mean the import failed.
        if(!(Test-Path $marker) -or (Get-Item $marker).LastWriteTimeUtc -lt $start){throw 'Importazione contenuti Unreal incompleta.'}
        if($LASTEXITCODE){Write-Warning "L'editor si è chiuso con codice $LASTEXITCODE dopo un'importazione completa."}
        & "$EngineRoot/Engine/Build/BatchFiles/RunUAT.bat" BuildCookRun "-project=$project" -platform=Win64 -clientconfig=Development -build -cook -stage -pak -prereqs -archive "-archivedirectory=$out" -unattended -utf8output
        if($LASTEXITCODE -or !(Test-Path "$out/Windows/SwingGolf.exe")){throw 'Packaging Unreal fallito.'}
    }
    $dirs=@('server/src','shared','game/src','game/dist','node_modules/ws','node_modules/three','node_modules/1eurofilter')
    foreach($d in $dirs){
        $dest=Join-Path $out $d
        New-Item -ItemType Directory -Path (Split-Path $dest) -Force | Out-Null
        Copy-Item -LiteralPath $d -Destination $dest -Recurse
    }
    if(Test-Path dist-apk/swing-controller.apk){
        New-Item -ItemType Directory -Path "$out/dist-apk" | Out-Null
        Copy-Item dist-apk/swing-controller.apk "$out/dist-apk/"
    }
    Copy-Item package.json $out
    Copy-Item desktop/CREDITS.md $out
    $node=(Get-Command node.exe).Source
    Copy-Item $node "$out/node.exe"
    $license=Join-Path (Split-Path $node) 'LICENSE'
    if (!(Test-Path $license)){throw "Licenza del runtime Node mancante in $license"}
    Copy-Item $license "$out/NODE-LICENSE.txt"
    New-Item -ItemType Directory "$out/scripts" | Out-Null
    Copy-Item scripts/play-desktop.mjs "$out/scripts/"
    foreach($entry in @(@('Gioca',''),@('Buca pilota','--pilot'))){
        @('@echo off','cd /d "%~dp0"',".\node.exe scripts\play-desktop.mjs $($entry[1])",'if errorlevel 1 pause') | Set-Content -Encoding ascii "$out/$($entry[0]).cmd"
    }
    $zip="$out.zip"
    # tar di Windows (bsdtar): quello di Git per Windows leggerebbe 'D:' come host remoto
    & (Join-Path $env:SystemRoot 'System32/tar.exe') -a -cf $zip -C $out .
    if($LASTEXITCODE){throw 'Archivio ZIP incompleto.'}
    Write-Output $zip
} finally {Pop-Location}

