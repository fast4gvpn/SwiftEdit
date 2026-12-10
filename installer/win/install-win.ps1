$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "   SwiftEdit + DowStream (Windows Setup)  " -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ExtSrc = Join-Path $RootDir "extension"
$CepBase = Join-Path $env:APPDATA "Adobe\CEP\extensions"
$DestExt = Join-Path $CepBase "com.dowstream.premiere"
$BinDir = Join-Path $DestExt "binaries"

Write-Host "`n[1/4] Copying CEP extension to: $DestExt"
New-Item -ItemType Directory -Force -Path $CepBase | Out-Null
if (Test-Path $DestExt) {
    Remove-Item -Recurse -Force $DestExt
}
Copy-Item -Recurse -Force $ExtSrc $DestExt
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

# Remove macOS Mach-O binaries if present in package
foreach ($macBin in @("yt-dlp", "ffmpeg", "ffprobe", "node", "dowstream-hotkey", ".gitkeep")) {
    $p = Join-Path $BinDir $macBin
    if (Test-Path $p) { Remove-Item -Force $p }
}

Write-Host "[2/4] Enabling Adobe CEP PlayerDebugMode in Windows Registry..."
foreach ($ver in @("CSXS.9", "CSXS.10", "CSXS.11", "CSXS.12")) {
    $regPath = "HKCU:\Software\Adobe\$ver"
    if (-not (Test-Path $regPath)) { New-Item -Path $regPath -Force | Out-Null }
    Set-ItemProperty -Path $regPath -Name "PlayerDebugMode" -Value "1" -Type String
}

Write-Host "[3/4] Compiling Windows Global Hotkey Helper (dowstream-hotkey.exe)..."
$CsFile = Join-Path $RootDir "hotkey-helper\SwiftEditHotkey.cs"
$Csc = Get-ChildItem "$env:WINDIR\Microsoft.NET\Framework64\v4*" -Filter "csc.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $Csc) {
    $Csc = Get-ChildItem "$env:WINDIR\Microsoft.NET\Framework\v4*" -Filter "csc.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
}
if ($Csc -and (Test-Path $CsFile)) {
    & $Csc.FullName /nologo /optimize /target:winexe /out:"$(Join-Path $BinDir 'dowstream-hotkey.exe')" /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll $CsFile
    Write-Host "  -> Compiled dowstream-hotkey.exe successfully." -ForegroundColor Green
} else {
    Write-Host "  -> .NET csc.exe not found; global hotkeys outside panel disabled." -ForegroundColor Yellow
}

Write-Host "[4/4] Checking yt-dlp.exe and ffmpeg.exe..."
$YtDlpDest = Join-Path $BinDir "yt-dlp.exe"
if (-not (Test-Path $YtDlpDest)) {
    try {
        Write-Host "  -> Downloading yt-dlp.exe..."
        Invoke-WebRequest -Uri "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile $YtDlpDest -UseBasicParsing
    } catch {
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
            Write-Host "  -> Installed ffmpeg.exe & ffprobe.exe." -ForegroundColor Green
        } catch {
            Write-Host "  -> Could not auto-download FFmpeg. Install via: winget install Gyan.FFmpeg" -ForegroundColor Yellow
        }
    }
}

Write-Host "`n==========================================" -ForegroundColor Green
Write-Host "  CAI DAT THANH CONG! (SwiftEdit v1.8.0)  " -ForegroundColor Green
Write-Host "  Mo Premiere Pro -> Window -> Extensions -> SwiftEdit" -ForegroundColor Green
Write-Host "==========================================" -ForegroundColor Green
Pause
