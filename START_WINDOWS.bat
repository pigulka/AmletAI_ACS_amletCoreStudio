@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
echo =====================================
echo  ACS R0.23.2 - Portable Backend WWW/PDF
echo =====================================
set "ACS_NODE=%~dp0runtime\node.exe"
if exist "%ACS_NODE%" goto runtime_ready
where node >nul 2>&1
if not errorlevel 1 (
  for /f "delims=" %%N in ('where node') do if not defined ACS_SYSTEM_NODE set "ACS_SYSTEM_NODE=%%N"
)
echo [INFO] Brak lokalnego runtime ACS.
echo [INFO] Pobieranie jednorazowe z nodejs.org, bez instalacji i praw administratora.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0INSTALL_RUNTIME_WINDOWS.ps1"
if exist "%ACS_NODE%" goto runtime_ready
if defined ACS_SYSTEM_NODE (
  echo [UWAGA] Pobieranie lokalnego runtime nie powiodlo sie. Uzywam Node.js z systemu.
  set "ACS_NODE=%ACS_SYSTEM_NODE%"
  goto runtime_ready
)
echo [UWAGA] Backend WWW/PDF jest niedostepny. Wyszukiwanie web_search nadal dziala.
echo [INFO] Przy pierwszym uruchomieniu wymagany jest Internet i dostep do nodejs.org.
goto open_acs
:runtime_ready
"%ACS_NODE%" --version
if errorlevel 1 (
  echo [BLAD] Runtime Node.js nie uruchamia sie.
  goto open_acs
)
"%ACS_NODE%" "%~dp0backend\check-backend.js" 1 >nul 2>&1
if not errorlevel 1 (
  echo [OK] Lokalny czytnik WWW/PDF juz dziala.
  goto open_acs
)
echo [INFO] Uruchamiam lokalny czytnik na 127.0.0.1:8765...
start "ACS Backend WWW-PDF" /MIN "%ACS_NODE%" "%~dp0backend\pdf-fetch-server.js"
"%ACS_NODE%" "%~dp0backend\check-backend.js" 8
if errorlevel 1 (
  echo [UWAGA] Backend nie odpowiada. Port 8765 moze byc zajety.
) else (
  echo [OK] Backend WWW/PDF gotowy.
)
:open_acs
echo [INFO] Otwieram ACS w przegladarce...
start "" "%~dp0index.html"
endlocal
