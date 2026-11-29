@echo off
title Firewall fuer Dart-Turnier freigeben
net session >nul 2>nul
if errorlevel 1 (
  echo Bitte diese Datei mit Rechtsklick - "Als Administrator ausfuehren" starten.
  pause
  exit /b 1
)
netsh advfirewall firewall delete rule name="Dart-Turnier" >nul 2>nul
netsh advfirewall firewall add rule name="Dart-Turnier" dir=in action=allow protocol=TCP localport=8080 profile=private,domain
echo.
echo Fertig. Port 8080 ist im privaten Netzwerk freigegeben.
if /i "%~1"=="auto" (timeout /t 2 >nul) else (pause)
