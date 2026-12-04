@echo off
title Dart-Turnier beenden
cd /d "%~dp0"
echo Beende Server, Online-Tunnel und Beamer-Fenster ...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stoppen.ps1"
echo.
pause
