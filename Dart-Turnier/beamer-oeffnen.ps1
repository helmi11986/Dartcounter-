# Oeffnet die Beamer-Ansicht im Vollbild auf dem zweiten Bildschirm (Beamer).
# Wird von server.js beim Start aufgerufen. Ohne zweiten Bildschirm passiert nichts.
# Beenden der Beamer-Ansicht: auf dem Beamer Alt+F4 druecken.
param([string]$Url = 'http://localhost:8080/beamer', [switch]$Immer)

Add-Type -AssemblyName System.Windows.Forms
$s = [System.Windows.Forms.Screen]::AllScreens | Where-Object { -not $_.Primary } | Select-Object -First 1
if (-not $s) {
  if (-not $Immer) { exit 0 }
  $s = [System.Windows.Forms.Screen]::PrimaryScreen
}
$b = $s.Bounds

$kandidaten = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LocalAppData\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
)
$exe = $kandidaten | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $exe) { Start-Process $Url; exit 0 }

# Eigenes Browser-Profil, damit das Beamer-Fenster unabhaengig vom normalen Browser ist
$prof = Join-Path $PSScriptRoot 'data\beamer-browser'
$argl = @(
  "--user-data-dir=`"$prof`"",
  '--no-first-run', '--no-default-browser-check', '--disable-session-crashed-bubble',
  '--autoplay-policy=no-user-gesture-required',
  '--disable-features=Translate', '--lang=de',
  "--window-position=$($b.X),$($b.Y)",
  "--window-size=$($b.Width),$($b.Height)",
  '--kiosk',
  "--app=$Url"
)
Start-Process -FilePath $exe -ArgumentList $argl
