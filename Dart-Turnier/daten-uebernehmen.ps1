# Uebernimmt Turnierstand, Sicherungen und Einstellungen (PINs, Ports) aus einem alten
# Dart-Turnier-Ordner in DIESEN (neuen) Ordner. Aufruf: daten-uebernehmen.bat doppelklicken
# oder den alten Ordner auf daten-uebernehmen.bat ziehen.
param([string]$Alt = '')
$neu = $PSScriptRoot.TrimEnd('\')
function Ist-Dart($d) { (Test-Path (Join-Path $d 'server.js')) -and (Test-Path (Join-Path $d 'data')) }
function Stand($d) {
  $f = Join-Path $d 'data\state.json'
  if (Test-Path $f) { return (Get-Item $f).LastWriteTime }
  $b = Get-ChildItem (Join-Path $d 'data\backups') -Filter *.json -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($b) { return $b.LastWriteTime } return $null
}
if ($Alt) { $Alt = $Alt.Trim('"').TrimEnd('\') }
if (-not $Alt) {
  $orte = @((Split-Path $neu -Parent), [Environment]::GetFolderPath('Desktop'), (Join-Path $env:USERPROFILE 'Downloads'), [Environment]::GetFolderPath('MyDocuments')) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique
  $kand = @()
  foreach ($o in $orte) {
    $kand += Get-ChildItem $o -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName; Get-ChildItem $_.FullName -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName } }
  }
  $kand = @($kand | Where-Object { $_.TrimEnd('\') -ne $neu -and (Ist-Dart $_) -and (Stand $_) } | Select-Object -Unique | Sort-Object { Stand $_ } -Descending)
  if ($kand.Count -eq 0) {
    Write-Host 'Kein alter Dart-Turnier-Ordner mit gespeichertem Turnierstand gefunden.'
    Write-Host 'Tipp: Den alten Ordner mit der Maus auf "daten-uebernehmen.bat" ziehen.'
    exit 1
  }
  Write-Host 'Gefundene alte Dart-Turnier-Ordner (neuester zuerst):'
  for ($i = 0; $i -lt $kand.Count; $i++) { Write-Host ("  {0}) {1}   (Turnierstand vom {2:dd.MM.yyyy HH:mm})" -f ($i + 1), $kand[$i], (Stand $kand[$i])) }
  Write-Host ''
  Write-Host -NoNewline 'Nummer eingeben und Enter druecken (Enter allein = 1, 0 = abbrechen): '
  $w = [Console]::ReadLine()
  if ($w -eq '0') { Write-Host 'Abgebrochen.'; exit 1 }
  $n = 1; if ($w -match '^\d+$') { $n = [int]$w }
  if ($n -lt 1 -or $n -gt $kand.Count) { Write-Host 'Ungueltige Nummer. Abgebrochen.'; exit 1 }
  $Alt = $kand[$n - 1]
}
if (-not (Test-Path $Alt)) { Write-Host "Ordner nicht gefunden: $Alt"; exit 1 }
$Alt = (Resolve-Path $Alt).Path.TrimEnd('\')
if ($Alt -eq $neu) { Write-Host 'Das ist dieser Ordner selbst. Bitte den ALTEN Ordner waehlen.'; exit 1 }
if (-not (Ist-Dart $Alt)) { Write-Host "Das ist kein Dart-Turnier-Ordner mit Daten: $Alt"; exit 1 }
Write-Host ''
Write-Host "Alter Ordner: $Alt"
Write-Host "Neuer Ordner: $neu"
Write-Host ''
Write-Host 'Beende alte und neue Server, damit nichts mehr in die Dateien schreibt ...'
& (Join-Path $neu 'stoppen.ps1') -Dir $Alt *> $null
& (Join-Path $neu 'stoppen.ps1') -Dir $neu *> $null
Start-Sleep -Seconds 1
$ziel = Join-Path $neu 'data'
if ((Test-Path $ziel) -and (Get-ChildItem $ziel -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '*.json' })) {
  $sich = Join-Path $neu ('data-vorher-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  Rename-Item $ziel $sich
  Write-Host "Vorhandene Daten im neuen Ordner gesichert als: $(Split-Path $sich -Leaf)"
}
& robocopy.exe (Join-Path $Alt 'data') $ziel /E /XD beamer-browser /XF tunnel.json /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { Write-Host 'FEHLER beim Kopieren der Daten. Bitte den Ordner "data" von Hand kopieren.'; exit 1 }
if (Test-Path (Join-Path $Alt 'walkons')) { & robocopy.exe (Join-Path $Alt 'walkons') (Join-Path $neu 'walkons') /E /XO /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null; Write-Host 'Walk-on-Lieder uebernommen.' }
$cfgOk = $false
if (Test-Path (Join-Path $Alt 'config.json')) { Copy-Item (Join-Path $Alt 'config.json') (Join-Path $neu 'config.json') -Force; $cfgOk = $true }
Write-Host ''
Write-Host ("Fertig: Turnierstand vom {0:dd.MM.yyyy HH:mm} uebernommen." -f (Stand $neu))
if ($cfgOk) { Write-Host 'Einstellungen (PINs, Ports) uebernommen - die Tablets brauchen keine neue Einrichtung.' }
Write-Host ''
Write-Host 'Jetzt im NEUEN Ordner "start.bat" doppelklicken. Den alten Ordner kannst du danach loeschen.'
exit 0
