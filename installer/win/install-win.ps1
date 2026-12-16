$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ExtSrc = Join-Path $RootDir "extension"
$ManifestPath = Join-Path $ExtSrc "CSXS\manifest.xml"
$AppVersion = "2.3.0"
if (Test-Path $ManifestPath) {
    try {
        [xml]$XmlManifest = Get-Content -Path $ManifestPath -Raw -Encoding UTF8
        if ($XmlManifest.ExtensionManifest.ExtensionBundleVersion) {
            $AppVersion = [string]$XmlManifest.ExtensionManifest.ExtensionBundleVersion
        }
    } catch {}
}

$Warnings = New-Object System.Collections.Generic.List[string]

Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "   SwiftEdit v$AppVersion (Windows Setup)  " -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan

$CepBase = Join-Path $env:APPDATA "Adobe\CEP\extensions"
$DestExt = Join-Path $CepBase "com.dowstream.premiere"
$StageExt = "$DestExt.new"
$BackupExt = "$DestExt.bak"
$BinDir = Join-Path $DestExt "binaries"

Write-Host "`n[1/4] Staging CEP extension to: $StageExt"
New-Item -ItemType Directory -Force -Path $CepBase | Out-Null
if (Test-Path $StageExt) { Remove-Item -Recurse -Force $StageExt }
Copy-Item -Recurse -Force $ExtSrc $StageExt

$StageIndex = Join-Path $StageExt "index.html"
$StageHost = Join-Path $StageExt "jsx\host.jsx"
if (-not (Test-Path $StageIndex) -or -not (Test-Path $StageHost)) {
    Remove-Item -Recurse -Force $StageExt -ErrorAction SilentlyContinue
    throw "Payload thieu index.html hoac jsx\host.jsx. Huy cai dat de bao ve ban cu."
}

# Remove macOS Mach-O binaries from staged binaries if present
$StageBinDir = Join-Path $StageExt "binaries"
New-Item -ItemType Directory -Force -Path $StageBinDir | Out-Null
foreach ($macBin in @("yt-dlp", "ffmpeg", "ffprobe", "node", "dowstream-hotkey", ".gitkeep")) {
    $p = Join-Path $StageBinDir $macBin
    if (Test-Path $p) { Remove-Item -Force $p }
}

if (Test-Path $BackupExt) { Remove-Item -Recurse -Force $BackupExt }
if (Test-Path $DestExt) {
    Move-Item -Path $DestExt -Destination $BackupExt
}
try {
    Move-Item -Path $StageExt -Destination $DestExt
    if (Test-Path $BackupExt) { Remove-Item -Recurse -Force $BackupExt -ErrorAction SilentlyContinue }
} catch {
    if ((Test-Path $BackupExt) -and -not (Test-Path $DestExt)) {
        Move-Item -Path $BackupExt -Destination $DestExt -ErrorAction SilentlyContinue
    }
    throw
}

Write-Host "[2/4] Enabling Adobe CEP PlayerDebugMode in Windows Registry..."
foreach ($ver in @("CSXS.9", "CSXS.10", "CSXS.11", "CSXS.12", "CSXS.13")) {
    $regPath = "HKCU:\Software\Adobe\$ver"
    if (-not (Test-Path $regPath)) { New-Item -Path $regPath -Force | Out-Null }
    Set-ItemProperty -Path $regPath -Name "PlayerDebugMode" -Value "1" -Type String
}

Write-Host "[3/4] Compiling Windows Global Hotkey Helper (dowstream-hotkey.exe)..."
$CsFile = Join-Path $RootDir "hotkey-helper\SwiftEditHotkey.cs"
$HotkeyExe = Join-Path $BinDir "dowstream-hotkey.exe"
$Csc = Get-ChildItem "$env:WINDIR\Microsoft.NET\Framework64\v4*" -Filter "csc.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $Csc) {
    $Csc = Get-ChildItem "$env:WINDIR\Microsoft.NET\Framework\v4*" -Filter "csc.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
}
if ($Csc -and (Test-Path $CsFile)) {
    & $Csc.FullName /nologo /optimize /target:winexe /out:"$HotkeyExe" /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll $CsFile
    if ($LASTEXITCODE -eq 0 -and (Test-Path $HotkeyExe)) {
        Write-Host "  -> Compiled dowstream-hotkey.exe successfully." -ForegroundColor Green
    } else {
        $Warnings.Add("Bien dich dowstream-hotkey.exe that bai (exit $LASTEXITCODE); phim tat global ngoai panel se khong hoat dong.")
        Write-Host "  -> Failed to compile dowstream-hotkey.exe (exit $LASTEXITCODE)." -ForegroundColor Yellow
    }
} else {
    $Warnings.Add("Khong tim thay .NET Framework csc.exe; phim tat global ngoai panel bi tat.")
    Write-Host "  -> .NET csc.exe not found; global hotkeys outside panel disabled." -ForegroundColor Yellow
}

Write-Host "[4/4] Checking yt-dlp.exe and ffmpeg.exe..."
$YtDlpDest = Join-Path $BinDir "yt-dlp.exe"
if (-not (Test-Path $YtDlpDest)) {
    try {
        Write-Host "  -> Downloading yt-dlp.exe..."
        Invoke-WebRequest -Uri "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile $YtDlpDest -UseBasicParsing
    } catch {
        $Warnings.Add("Khong tu tai duoc yt-dlp.exe. Hay chay: winget install yt-dlp.yt-dlp")
        Write-Host "  -> Could not auto-download yt-dlp.exe. Install via: winget install yt-dlp.yt-dlp" -ForegroundColor Yellow
    }
}

$FfmpegDest = Join-Path $BinDir "ffmpeg.exe"
if (-not (Test-Path $FfmpegDest)) {
    $SysFfmpeg = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
    if ($SysFfmpeg) {
        Copy-Item $SysFfmpeg.Source $FfmpegDest -Force
        $SysFfprobe = Get-Command ffprobe.exe -ErrorAction SilentlyContinue
        if ($SysFfprobe) { Copy-Item $SysFfprobe.Source (Join-Path $BinDir "ffprobe.exe") -Force }
        Write-Host "  -> Copied system ffmpeg.exe & ffprobe.exe." -ForegroundColor Green
    } else {
        try {
            Write-Host "  -> Downloading FFmpeg essentials for Windows..."
            $ZipPath = Join-Path $env:TEMP "swift-ffmpeg.zip"
            $ExtractDir = Join-Path $env:TEMP "swift-ffmpeg-extract"
            Invoke-WebRequest -Uri "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip" -OutFile $ZipPath -UseBasicParsing
            if (Test-Path $ExtractDir) { Remove-Item -Recurse -Force $ExtractDir }
            Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force
            $FfExe = Get-ChildItem $ExtractDir -Filter "ffmpeg.exe" -Recurse | Select-Object -First 1
            $FpExe = Get-ChildItem $ExtractDir -Filter "ffprobe.exe" -Recurse | Select-Object -First 1
            if ($FfExe) { Copy-Item $FfExe.FullName $FfmpegDest -Force }
            if ($FpExe) { Copy-Item $FpExe.FullName (Join-Path $BinDir "ffprobe.exe") -Force }
            Remove-Item -Force $ZipPath -ErrorAction SilentlyContinue
            Remove-Item -Recurse -Force $ExtractDir -ErrorAction SilentlyContinue
            if (-not (Test-Path $FfmpegDest)) {
                $Warnings.Add("Tai giai nen FFmpeg khong thay ffmpeg.exe. Hay cai thu cong: winget install Gyan.FFmpeg")
            } else {
                Write-Host "  -> Installed ffmpeg.exe & ffprobe.exe." -ForegroundColor Green
            }
        } catch {
            $Warnings.Add("Khong tu tai duoc ffmpeg.exe. Hay chay: winget install Gyan.FFmpeg")
            Write-Host "  -> Could not auto-download FFmpeg. Install via: winget install Gyan.FFmpeg" -ForegroundColor Yellow
        }
    }
}

Write-Host "`n==========================================" -ForegroundColor $(if ($Warnings.Count -eq 0) { "Green" } else { "Yellow" })
if ($Warnings.Count -eq 0) {
    Write-Host "  CAI DAT THANH CONG (SwiftEdit v$AppVersion)" -ForegroundColor Green
} else {
    Write-Host "  CAI DAT XONG NHUNG CO CANH BAO (SwiftEdit v$AppVersion):" -ForegroundColor Yellow
    foreach ($w in $Warnings) {
        Write-Host "  - $w" -ForegroundColor Yellow
    }
}
Write-Host "  Mo Premiere Pro -> Window -> Extensions -> SwiftEdit" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor $(if ($Warnings.Count -eq 0) { "Green" } else { "Yellow" })
Pause
