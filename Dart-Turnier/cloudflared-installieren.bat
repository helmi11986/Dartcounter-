@echo off
title cloudflared herunterladen
cd /d "%~dp0"
echo Lade cloudflared (Cloudflare Tunnel) herunter ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe -OutFile cloudflared.exe"
if exist cloudflared.exe (
  echo.
  echo Fertig. Den Server jetzt neu starten ^(start.bat^).
) else (
  echo.
  echo Download fehlgeschlagen. Internetverbindung pruefen oder cloudflared.exe von
  echo https://github.com/cloudflare/cloudflared/releases manuell in diesen Ordner legen.
)
pause
