# Installe la version construite puis la pilote comme un utilisateur, contre OpenSSH pour Windows.
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force windows-e2e | Out-Null

if (-not (Get-Service sshd -ErrorAction SilentlyContinue)) {
  Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 | Out-Null
}
Start-Service sshd
$ssh = Join-Path $HOME ".ssh"
New-Item -ItemType Directory -Force $ssh | Out-Null
$key = Join-Path $ssh "id_ed25519"
if (-not (Test-Path $key)) { ssh-keygen -q -t ed25519 -N sesame -f $key }
Copy-Item "$key.pub" (Join-Path $ssh "authorized_keys") -Force
# Comme sous Linux : les clés d'un administrateur sont aussi dans son propre dossier.
$config = "$env:ProgramData\ssh\sshd_config"
(Get-Content $config) -notmatch "administrators" | Set-Content $config
Restart-Service sshd
Set-Service ssh-agent -StartupType Manual
Start-Service ssh-agent

# Fichier du critère 3 du plan : 500 Mo affichés d'un coup.
$block = [Text.Encoding]::ASCII.GetBytes((("0123456789" * 8) + "`r`n") * 12200)
$big = [IO.File]::Create((Join-Path $HOME "gros.txt"))
for ($i = 0; $i -lt 500; $i++) { $big.Write($block, 0, $block.Length) }
$big.Close()

$installer = (Get-ChildItem installeur/*-setup.exe | Select-Object -First 1).FullName
"Installeur : {0:N1} Mo" -f ((Get-Item $installer).Length / 1MB)
Start-Process $installer -ArgumentList "/S" -Wait

# Ce qu'a retenu une version jusqu'à la 0.5.1 : sa barre de titre Windows ne doit pas revenir. La
# fenêtre tient dans l'écran, pour que la souris en atteigne les boutons.
$data = New-Item -ItemType Directory -Force "$env:APPDATA\dev.jackin.app"
@{ main = @{
    width = 980; height = 680; x = 10; y = 10; prev_x = 10; prev_y = 10
    maximized = $false; visible = $true; decorated = $true; fullscreen = $false
  } } | ConvertTo-Json | Set-Content (Join-Path $data ".window-state.json")

./scripts/windows-debug-port.ps1
$app = Start-Process "$env:LOCALAPPDATA\JackIn\jackin.exe" -PassThru -RedirectStandardError windows-e2e/stderr.txt
try {
  node scripts/windows-e2e.mjs
  if ($LASTEXITCODE -ne 0) { throw "Le scénario a échoué" }
  $journal = "$env:LOCALAPPDATA\dev.jackin.app\logs\jackin.log"
  Get-Content $journal
  if (-not (Select-String -Path $journal -Pattern "session ouverte" -SimpleMatch -Quiet)) { throw "Journal incomplet" }
  if (Select-String -Path $journal -Pattern "sesame", "premiere" -SimpleMatch -Quiet) { throw "La passphrase est dans le journal" }
} catch {
  "Application arrêtée : $($app.HasExited), code : $($app.ExitCode)"
  Get-Content windows-e2e/stderr.txt
  Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' OR Name='jackin.exe'" |
    ForEach-Object { "[$($_.ParentProcessId) > $($_.ProcessId)] $($_.CommandLine)" }
  Get-NetTCPConnection -State Listen | Where-Object LocalPort -In 22, 9222 | Format-Table LocalAddress, LocalPort, OwningProcess
  "photo windows-e2e/bureau.png" | pwsh -NoProfile -File scripts/windows-hand.ps1
  throw
} finally {
  # Le scénario relance JackIn : ce n'est plus forcément celui d'ici.
  Stop-Process -Name jackin -Force -ErrorAction SilentlyContinue
}

# Les deux autres formes livrées s'ouvrent. À la fin : lancées avant, elles fausseraient le temps de
# démarrage mesuré par le scénario.
function Test-Opens([string]$Path) {
  $started = Start-Process $Path -PassThru
  for ($i = 0; $i -lt 60 -and -not $started.MainWindowHandle; $i++) {
    if ($started.HasExited) { throw "$Path s'est arrêté, code : $($started.ExitCode)" }
    Start-Sleep -Milliseconds 500
    $started.Refresh()
  }
  if (-not $started.MainWindowHandle) { throw "$Path n'a pas ouvert de fenêtre" }
  Stop-Process $started -Force
  $started.WaitForExit()
  "$(Split-Path -Leaf $Path) s'ouvre"
}
Test-Opens (Get-ChildItem installeur/*-portable.exe).FullName

Start-Process "$env:LOCALAPPDATA\JackIn\uninstall.exe" -ArgumentList "/S" -Wait
# Désinstallé, NSIS laisse le nom de son dossier, que le MSI reprendrait : on veut un PC neuf.
Remove-Item "HKCU:\Software\jackin\JackIn" -Recurse -ErrorAction SilentlyContinue
$msi = (Get-ChildItem installeur/*.msi).FullName
$install = Start-Process msiexec -ArgumentList "/i", "`"$msi`"", "/qn", "/norestart" -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "Installation du MSI impossible, code : $($install.ExitCode)" }
Test-Opens "$env:ProgramFiles\JackIn\jackin.exe"
