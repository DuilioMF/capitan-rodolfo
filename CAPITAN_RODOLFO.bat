@echo off
setlocal EnableExtensions EnableDelayedExpansion
title DoingLio - Conector SQL

set "APPROOT=C:\Sistemas\DoingLioConnector"
set "BRIDGEDIR=%APPROOT%\bridge"
set "BRIDGE=%BRIDGEDIR%\capitan_rodolfo_local.ps1"
set "SQL_WORKER=%BRIDGEDIR%\doinglio_sql_queue_worker.ps1"
set "CORE_LINK=%BRIDGEDIR%\doinglio_core_link.ps1"
set "STOPPER=%BRIDGEDIR%\stop_stale_capitan.ps1"
set "SQL_WORKER_TASK=CapitanRodolfoSqlQueue"
set "VERSION_FILE=%APPROOT%\VERSION"
set "ALLOWLIST=%APPROOT%\sp_allowlist.json"
set "LOG=%APPROOT%\install.log"
set "TASK=CapitanRodolfoLocal"
set "RAW=https://raw.githubusercontent.com/DuilioMF/capitan-rodolfo/main"
set "EXPECTED_VERSION="
set "CACHEBUST=%RANDOM%%RANDOM%"

if not exist "C:\Sistemas" mkdir "C:\Sistemas" >nul 2>nul
if not exist "%APPROOT%" mkdir "%APPROOT%" >nul 2>nul
if not exist "%BRIDGEDIR%" mkdir "%BRIDGEDIR%" >nul 2>nul

> "%LOG%" echo [%date% %time%] Inicio instalacion conector DoingLio SQL

echo.
echo ============================================================
echo           DOINGLIO - CONECTOR SQL CAPITAN
echo ============================================================
echo.
echo Carpeta local: %APPROOT%
echo Actualizando conector...
echo.

set "STAGE=%APPROOT%\pending-%CACHEBUST%"
set "BACKUP=%APPROOT%\backup-%CACHEBUST%"
set "ROUTE_INI=%~dp0capitan_rutas.ini"
if exist "%STAGE%" goto :invalid
if exist "%BACKUP%" goto :invalid
mkdir "%STAGE%\bridge" || goto :invalid
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; Invoke-WebRequest -UseBasicParsing '%RAW%/bridge/capitan_rodolfo_local.ps1?v=%CACHEBUST%' -OutFile '%STAGE%\bridge\capitan_rodolfo_local.ps1'; Invoke-WebRequest -UseBasicParsing '%RAW%/bridge/doinglio_sql_queue_worker.ps1?v=%CACHEBUST%' -OutFile '%STAGE%\bridge\doinglio_sql_queue_worker.ps1'; Invoke-WebRequest -UseBasicParsing '%RAW%/bridge/doinglio_core_link.ps1?v=%CACHEBUST%' -OutFile '%STAGE%\bridge\doinglio_core_link.ps1'; Invoke-WebRequest -UseBasicParsing '%RAW%/bridge/stop_stale_capitan.ps1?v=%CACHEBUST%' -OutFile '%STAGE%\bridge\stop_stale_capitan.ps1'; Invoke-WebRequest -UseBasicParsing '%RAW%/VERSION?v=%CACHEBUST%' -OutFile '%STAGE%\VERSION'; Invoke-WebRequest -UseBasicParsing '%RAW%/sp_allowlist.json?v=%CACHEBUST%' -OutFile '%STAGE%\sp_allowlist.json'" >>"%LOG%" 2>&1
if errorlevel 1 goto :invalid
echo [%date% %time%] Descargando interfaz local de Capitan >>"%LOG%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $files=@('index.html','nucleo.html','conexion-sql.html','mapa-vivo.html','documentos.html','theme.css','theme.js','connection-manager.js','cobros.css','cobros.js','brain-davinci.svg','CAPITAN_RODOLFO.bat','assets/capitan-rodolfo-mapa-vivo.svg','verificable/verified-circuit.js','sql/PA_CapitanRodolfo_CircuitoEstacion.sql','sql/INSTALAR_Y_HABILITAR_CIRCUITO.sql'); foreach($f in $files){$target=Join-Path '%STAGE%' ($f -replace '/','\');$dir=Split-Path -Parent $target;if($dir -and -not (Test-Path $dir)){New-Item -ItemType Directory -Path $dir -Force|Out-Null};Invoke-WebRequest -UseBasicParsing ('%RAW%/'+$f+'?v=%CACHEBUST%') -OutFile $target}" >>"%LOG%" 2>&1
if errorlevel 1 goto :invalid
echo [%date% %time%] Verificando sintaxis PowerShell antes de reiniciar servicios >>"%LOG%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; foreach($f in @('%STAGE%\bridge\capitan_rodolfo_local.ps1','%STAGE%\bridge\doinglio_sql_queue_worker.ps1','%STAGE%\bridge\doinglio_core_link.ps1','%STAGE%\bridge\stop_stale_capitan.ps1')){$tok=$null;$errs=$null;$null=[System.Management.Automation.Language.Parser]::ParseFile($f,[ref]$tok,[ref]$errs);if($errs.Count -gt 0){foreach($e in $errs){Write-Output ($f+': '+$e.Message)};exit 1}}" >>"%LOG%" 2>&1
if errorlevel 1 goto :invalid
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop';$dir=$env:STAGE;$v=(Get-Content -LiteralPath ($dir+'\VERSION') -Raw).Trim();if($v -notmatch '^\d+$'){throw 'VERSION invalida'};foreach($f in Get-ChildItem -LiteralPath $dir -Recurse -File){if($f.Length -eq 0){throw $f.Name};if($f.Extension -eq '.html' -and -not (Get-Content -Raw -LiteralPath $f.FullName).Contains('data-capitan-build='+[char]34+$v+[char]34)){throw $f.Name}};if(Test-Path -LiteralPath $env:ROUTE_INI){Copy-Item -LiteralPath $env:ROUTE_INI -Destination $dir;. ($dir+'\bridge\doinglio_core_link.ps1');$null=Resolve-CapitanDataRoot '' ($dir+'\bridge')};foreach($f in Get-ChildItem -LiteralPath $dir -Recurse -File){$rel=$f.FullName.Substring($dir.Length+1);$src=Join-Path $env:APPROOT $rel;if(Test-Path -LiteralPath $src){$dest=Join-Path $env:BACKUP $rel;[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))|Out-Null;[IO.File]::Copy($src,$dest)}}" >>"%LOG%" 2>&1
if errorlevel 1 goto :invalid
robocopy "%STAGE%" "%APPROOT%" /E /IS /IT /R:1 /W:1 >>"%LOG%"
if errorlevel 8 goto :rollback
for /f "usebackq delims=" %%V in ("%VERSION_FILE%") do if not defined EXPECTED_VERSION set "EXPECTED_VERSION=%%V"
if not defined EXPECTED_VERSION goto :rollback

schtasks /End /TN "%TASK%" >nul 2>nul
schtasks /Delete /F /TN "%TASK%" >nul 2>nul

schtasks /End /TN "%SQL_WORKER_TASK%" >nul 2>nul
echo [%date% %time%] Cerrando solo procesos antiguos de este conector >>"%LOG%"
powershell -NoProfile -ExecutionPolicy Bypass -File "%STOPPER%" >>"%LOG%" 2>&1
schtasks /Create /F /SC ONLOGON /RL LIMITED /TN "%SQL_WORKER_TASK%" /TR "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File %SQL_WORKER%" >>"%LOG%" 2>&1
start "" powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%SQL_WORKER%"

echo [%date% %time%] Iniciando PowerShell bridge >>"%LOG%"
powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%BRIDGE%" -AppDir "%APPROOT%" >>"%LOG%" 2>&1

set "ACTIVE_PORT="
for /L %%I in (1,1,30) do (
  for /f "delims=" %%Q in ('powershell -NoProfile -ExecutionPolicy Bypass -Command "$ports=8787,8797,18787,27877,37877,48787,57877; foreach($p in $ports){ try{$r=Invoke-RestMethod -Uri ('http://127.0.0.1:'+ $p +'/health') -TimeoutSec 1; if($r.ok -and [string]$r.version -eq '%EXPECTED_VERSION%'){Write-Output $p; break}}catch{}}"') do (
    set "ACTIVE_PORT=%%Q"
  )
  if defined ACTIVE_PORT goto :ready
  timeout /t 1 >nul
)

:ready
if defined ACTIVE_PORT (
  echo [%date% %time%] Conector listo puerto !ACTIVE_PORT! >>"%LOG%"
  echo Conector SQL v%EXPECTED_VERSION% listo en puerto !ACTIVE_PORT!.
  echo Abriendo Capitan Rodolfo local...
  start "" "http://127.0.0.1:!ACTIVE_PORT!/app/"
  timeout /t 2 >nul
  exit /b 0
)

:rollback
echo ERROR: actualizacion incompleta. Restaurando archivos anteriores >>"%LOG%"
if not exist "%BACKUP%\VERSION" goto :error
powershell -NoProfile -ExecutionPolicy Bypass -File "%STOPPER%" >>"%LOG%" 2>&1
robocopy "%BACKUP%" "%APPROOT%" /E /IS /IT /R:1 /W:1 >>"%LOG%"
if errorlevel 8 goto :error
if exist "%STAGE%\capitan_rutas.ini" if not exist "%BACKUP%\capitan_rutas.ini" del "%APPROOT%\capitan_rutas.ini"
start "" powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%SQL_WORKER%"
start "" powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%BRIDGE%" -AppDir "%APPROOT%"
goto :error
:invalid
echo ERROR: paquete rechazado antes de reemplazar la instalacion >>"%LOG%"
:error
echo No se pudo instalar o iniciar el conector SQL.
echo Log: %LOG%
echo No se borraron las credenciales guardadas.
start "" notepad.exe "%LOG%"
pause
exit /b 1
