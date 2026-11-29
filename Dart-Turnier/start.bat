@echo off
title Dart-Turnier-Server
cd /d "%~dp0"
rem Zuerst das mitgelieferte Node.js im Ordner "node" benutzen, sonst ein installiertes.
set "NODE=%~dp0node\node.exe"
if exist "%NODE%" goto start
set "NODE="
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js wurde nicht gefunden.
  echo Eigentlich liegt es im Ordner "node" neben dieser Datei. Bitte die Zip-Datei
  echo vollstaendig entpacken ^(nicht direkt aus der Zip heraus starten^).
  echo Alternativ die LTS-Version von https://nodejs.org installieren.
  echo.
  pause
  exit /b 1
)
set "NODE=node"
:start
rem Einmalig: Firewall-Freigabe fuer die Tablets (fragt einmal nach Administrator-Rechten)
netsh advfirewall firewall show rule name="Dart-Turnier" >nul 2>nul
if errorlevel 1 (
  echo.
  echo Einmalige Einrichtung: Windows fragt gleich nach Administrator-Rechten,
  echo damit die Tablets den PC im WLAN erreichen. Bitte mit "Ja" bestaetigen.
  echo.
  powershell -NoProfile -Command "try { Start-Process -FilePath '%~dp0firewall-freigeben.bat' -ArgumentList 'auto' -Verb RunAs -Wait } catch { exit 1 }"
)
rem Beim ersten Start oeffnet der Server die Turnierleitung im Browser.
set "DART_OPEN=1"
:loop
"%NODE%" server.js
if errorlevel 2 (
  echo.
  echo Der Port ist belegt. Laeuft der Server schon in einem anderen Fenster?
  pause
  exit /b 2
)
set "DART_OPEN="
echo.
echo Der Server wurde beendet. Neustart in 5 Sekunden. Zum Stoppen Fenster schliessen.
timeout /t 5 >nul
goto loop
