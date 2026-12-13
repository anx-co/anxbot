@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "NEWTOOLS="

where winget >nul 2>nul
if errorlevel 1 set "NOWINGET=1"

where node >nul 2>nul
if errorlevel 1 (
  if defined NOWINGET goto nonode
  echo Instalando Node.js...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  set "NEWTOOLS=1"
)
where ffmpeg >nul 2>nul
if errorlevel 1 (
  if defined NOWINGET goto noffmpeg
  echo Instalando ffmpeg...
  winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
  set "NEWTOOLS=1"
)
where python >nul 2>nul
if errorlevel 1 (
  if not defined NOWINGET (
    echo Instalando Python...
    winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements
    set "NEWTOOLS=1"
  )
)
where yt-dlp >nul 2>nul
if errorlevel 1 (
  if not defined NOWINGET (
    echo Instalando yt-dlp...
    winget install -e --id yt-dlp.yt-dlp --accept-source-agreements --accept-package-agreements
    set "NEWTOOLS=1"
  )
)

if defined NEWTOOLS (
  echo.
  echo Se instalaron programas nuevos. Cierra esta ventana y abre iniciar.bat otra vez para que Windows los reconozca.
  pause
  exit /b 0
)

where node >nul 2>nul
if errorlevel 1 goto nonode
where ffmpeg >nul 2>nul
if errorlevel 1 goto noffmpeg

where instaloader >nul 2>nul
if errorlevel 1 if not defined INSTALOADER_PATH (
  where python >nul 2>nul
  if not errorlevel 1 (
    echo Instalando instaloader...
    python -m pip install -U instaloader >nul 2>nul
  )
)
where yt-dlp >nul 2>nul
if errorlevel 1 echo Aviso: falta yt-dlp, las descargas no van a funcionar. Instalalo con: winget install yt-dlp.yt-dlp

node -e "process.exit(+process.versions.node.split('.')[0]<20?1:0)"
if errorlevel 1 (
  echo Se necesita Node.js 20 o mas nuevo. Descargalo de https://nodejs.org
  pause
  exit /b 1
)

set "TRIES=0"
:deps
node -e "const d=Object.keys(require('./package.json').dependencies||{});process.exit(d.some(x=>!require('fs').existsSync('node_modules/'+x+'/package.json'))?1:0)"
if not errorlevel 1 goto run
set /a TRIES+=1
if %TRIES% GTR 3 (
  echo No se pudieron instalar las dependencias. Revisa tu internet.
  pause
  exit /b 1
)
echo Instalando dependencias (intento %TRIES% de 3)...
call npm install --omit=dev --no-audit --no-fund
if errorlevel 1 timeout /t 5 /nobreak >nul
goto deps

:run
set "BOT_SUPERVISED=1"
:loop
node index.js
if %errorlevel%==65 (
  pause
  exit /b 0
)
if %errorlevel%==64 (
  echo Bot detenido por el dueno.
  pause
  exit /b 0
)
echo El bot se cerro. Reiniciando en 5 s. Cierra la ventana para salir.
timeout /t 5 /nobreak >nul
goto loop

:nonode
echo Falta Node.js 20 o mas nuevo. Descargalo de https://nodejs.org
pause
exit /b 1

:noffmpeg
echo Falta ffmpeg. Instalalo con: winget install Gyan.FFmpeg
echo Despues cierra esta ventana y abre iniciar.bat otra vez.
pause
exit /b 1
