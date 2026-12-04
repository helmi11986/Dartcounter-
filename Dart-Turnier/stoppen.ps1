# Beendet alles, was zum Dart-Turnier gehoert: Server-Fenster (start.bat), Server (node),
# Online-Tunnel (cloudflared) und das Beamer-Fenster. Danach laesst sich der Ordner
# verschieben oder loeschen. Der Turnierstand bleibt im Ordner "data" gespeichert.
param([string]$Dir = $PSScriptRoot)
$dir = (Resolve-Path $Dir).Path.TrimEnd('\')
$port = 8080
try { $port = (Get-Content (Join-Path $dir 'config.json') -Raw | ConvertFrom-Json).port } catch {}
$ports = @($port)
try { $ports += (Get-Content (Join-Path $dir 'config.json') -Raw | ConvertFrom-Json).publicPort } catch {}
$serverPids = @()
foreach ($pt in $ports) { if ($pt) { $serverPids += @(Get-NetTCPConnection -LocalPort $pt -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess }) } }

$alle = @(Get-CimInstance Win32_Process)
$fenster = @($alle | Where-Object { $_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*start.bat*' -and $_.CommandLine -like "*$dir*" })
# Auch das Fenster finden, aus dem der Server gestartet wurde (Elternprozess von node)
$nodes = @($alle | Where-Object { $_.Name -match '^node' -and (($serverPids -contains $_.ProcessId) -or ($_.ExecutablePath -like "$dir\*")) })
foreach ($n in $nodes) { $par = $alle | Where-Object { $_.ProcessId -eq $n.ParentProcessId -and $_.Name -eq 'cmd.exe' }; if ($par -and ($fenster.ProcessId -notcontains $par.ProcessId)) { $fenster += $par } }
$rest = @($alle | Where-Object {
  ($_.ExecutablePath -and $_.ExecutablePath -like "$dir\*") -or
  ($_.CommandLine -and $_.CommandLine -like "*$dir\data\beamer-browser*") -or
  ($serverPids -contains $_.ProcessId -and $_.Name -match '^node')
})
# Zuerst die start.bat-Fenster (sonst startet die Schleife den Server neu), danach den Rest
$ziel = @($fenster) + @($rest | Where-Object { $fenster.ProcessId -notcontains $_.ProcessId })
if ($ziel.Count -eq 0) { Write-Host 'Es laeuft nichts mehr vom Dart-Turnier.' }
foreach ($p in $ziel) {
  Write-Host ("Beende {0} (PID {1})" -f $p.Name, $p.ProcessId)
  & taskkill.exe /PID $p.ProcessId /T /F 2>$null | Out-Null
}
Start-Sleep -Seconds 1
Remove-Item (Join-Path $dir 'data\tunnel.json') -ErrorAction SilentlyContinue
Write-Host ''
Write-Host 'Fertig: Alles vom Dart-Turnier ist beendet. Der Turnierstand ist gespeichert.'
Write-Host 'Der Ordner kann jetzt verschoben oder geloescht werden.'
