# ACS FIX56 — zamyka wylacznie proces backendu uruchomiony z TEGO katalogu.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = [IO.Path]::GetFullPath((Join-Path $root 'backend\pdf-fetch-server.js'))
$processes = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'"
$count = 0
foreach ($p in $processes) {
    $cmd = [string]$p.CommandLine
    # Dopasowanie po pelnej sciezce skryptu, aby nie wylaczac innych aplikacji Node.js.
    if ($cmd.Contains('"' + $script + '"')) {
        Stop-Process -Id $p.ProcessId -ErrorAction Stop
        $count++
    }
}
if ($count -eq 0) { Write-Host '[ACS] Nie znaleziono uruchomionego backendu tego katalogu.' }
else { Write-Host "[ACS] Zakonczono proces(y) backendu: $count" }
