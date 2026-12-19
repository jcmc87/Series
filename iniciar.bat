@echo off
chcp 65001 >nul
title Mi Netflix casero - Servidor local de series
cd /d "%~dp0"

echo ============================================================
echo   Mi Netflix casero - Iniciando servidor local
echo ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] No se encontro Node.js instalado.
  echo Instalalo en PowerShell con:
  echo   winget install OpenJS.NodeJS.LTS
  echo Luego cierra esta ventana y vuelve a abrir iniciar.bat
  pause
  exit /b 1
)

where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo [AVISO] No se encontro FFmpeg en el PATH del sistema.
  echo El servidor intentara usar ffmpeg-static incluido en npm.
  echo Opcionalmente puedes instalarlo en PowerShell con:
  echo   winget install Gyan.FFmpeg
  echo.
)

if not exist "node_modules" (
  echo [INFO] Instalando dependencias por primera vez...
  call npm install
  if errorlevel 1 (
    echo [ERROR] Fallo npm install.
    pause
    exit /b 1
  )
)

echo [TIP] Si tu PC se suspende, la TV perdera la conexion.
echo       Para evitarlo en PowerShell (como administrador):
echo         powercfg /change standby-timeout-ac 0
echo.

start "" "http://localhost:8080"

:loop
echo [%date% %time%] Arrancando servidor...
node server/index.js
echo.
echo [AVISO] El servidor se detuvo. Reiniciando en 3 segundos... (Ctrl+C para salir)
timeout /t 3 /nobreak >nul
goto loop
