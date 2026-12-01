# ACS FIX56 — lokalny runtime Node.js. Nie wymaga uprawnien administratora.
# Pobiera dystrybucje z nodejs.org, weryfikuje SHA-256 wg manifestu HTTPS i kopiuje tylko node.exe.
$ErrorActionPreference = 'Stop'
$version = 'v22.16.0'
$architecture = if ([Environment]::Is64BitOperatingSystem) { 'win-x64' } else { throw 'Wymagany 64-bitowy Windows (x64).' }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$runtimeDir = Join-Path $root 'runtime'
$binary = Join-Path $runtimeDir 'node.exe'
if (Test-Path -LiteralPath $binary) {
    & $binary --version
    if ($LASTEXITCODE -eq 0) { Write-Host '[OK] Runtime ACS juz jest dostepny.'; exit 0 }
    throw 'Istniejacy runtime\node.exe nie uruchamia sie. Nie nadpisuje go automatycznie.'
}
$base = "https://nodejs.org/dist/$version"
$archiveName = "node-$version-$architecture.zip"
$work = Join-Path ([IO.Path]::GetTempPath()) ('acs-runtime-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work -Force | Out-Null
try {
    # Windows PowerShell 5.1 domyslnie korzysta z systemowej walidacji certyfikatow HTTPS.
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $manifestPath = Join-Path $work 'SHASUMS256.txt'
    $archivePath = Join-Path $work $archiveName
    Write-Host "[ACS] Pobieram oficjalny runtime Node.js $version z nodejs.org..."
    Invoke-WebRequest -Uri "$base/SHASUMS256.txt" -OutFile $manifestPath -UseBasicParsing
    $line = Get-Content -LiteralPath $manifestPath | Where-Object { $_ -match ('^[0-9a-fA-F]{64}\s+' + [regex]::Escape($archiveName) + '$') } | Select-Object -First 1
    if (-not $line) { throw 'Nie znaleziono sumy SHA-256 pakietu w oficjalnym manifeście.' }
    $expected = ($line -split '\s+')[0].ToLowerInvariant()
    Invoke-WebRequest -Uri "$base/$archiveName" -OutFile $archivePath -UseBasicParsing
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $archivePath).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw 'SUMA SHA-256 NIEZGODNA. Pobranego pliku nie uruchomiono.' }
    Write-Host '[OK] SHA-256 archiwum zgodne z oficjalnym manifestem.'
    Expand-Archive -LiteralPath $archivePath -DestinationPath (Join-Path $work 'expanded')
    $source = Join-Path (Join-Path $work 'expanded') ("node-$version-$architecture\node.exe")
    if (-not (Test-Path -LiteralPath $source)) { throw 'Nie znaleziono node.exe w zweryfikowanym archiwum.' }
    New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
    $stage = Join-Path $runtimeDir 'node.exe.pending'
    Copy-Item -LiteralPath $source -Destination $stage -Force
    Move-Item -LiteralPath $stage -Destination $binary -Force
    & $binary --version
    if ($LASTEXITCODE -ne 0) { throw 'Pobrany node.exe nie dziala.' }
    Write-Host '[OK] Runtime lokalny gotowy. Systemowy Node.js nie jest wymagany.'
} finally {
    Remove-Item -LiteralPath $work -Force -Recurse -ErrorAction SilentlyContinue
}
