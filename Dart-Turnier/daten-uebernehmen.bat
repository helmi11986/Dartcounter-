@echo off
title Daten aus altem Ordner uebernehmen
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0daten-uebernehmen.ps1" "%~1"
echo.
pause
