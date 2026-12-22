# Installe une ancienne version publiée et vérifie qu'elle se met à jour seule vers la dernière.
param([Parameter(Mandatory)][string]$From)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force windows-e2e | Out-Null
$base = "https://github.com/DamienBattistella/jackin-releases/releases"
$latest = (Invoke-RestMethod "$base/latest/download/latest.json" | ForEach-Object { if ($_ -is [string]) { $_ | ConvertFrom-Json } else { $_ } }).version
if ($latest -eq $From) { throw "$From est déjà la dernière version" }
Invoke-WebRequest "$base/download/v$From/JackIn_${From}_x64-setup.exe" -OutFile ancien.exe
Start-Process ./ancien.exe -ArgumentList "/S" -Wait
./scripts/windows-debug-port.ps1

$old = Start-Process "$env:LOCALAPPDATA\JackIn\jackin.exe" -PassThru
node scripts/windows-update.mjs install $latest
if ($LASTEXITCODE -ne 0) { throw "La mise à jour n'a pas été proposée" }
if (-not $old.WaitForExit(120000)) { throw "L'ancienne version tourne toujours" }

# L'installeur doit relancer JackIn de lui-même.
for ($i = 0; $i -lt 120 -and -not (Get-Process jackin -ErrorAction SilentlyContinue); $i++) { Start-Sleep 1 }
Start-Sleep 5
node scripts/windows-update.mjs check $latest
if ($LASTEXITCODE -ne 0) { throw "La version relancée n'est pas $latest" }
"Mise à jour $From vers $latest réussie"
