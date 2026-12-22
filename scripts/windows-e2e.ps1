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
if (-not (Test-Path $key)) { ssh-keygen -q -t ed25519 -N '""' -f $key }
# Les comptes administrateurs utilisent ce fichier, avec des droits stricts.
$authorized = "$env:ProgramData\ssh\administrators_authorized_keys"
Copy-Item "$key.pub" $authorized -Force
icacls $authorized /inheritance:r /grant "*S-1-5-32-544:F" /grant "SYSTEM:F" | Out-Null

$installer = (Get-ChildItem target/release/bundle/nsis/*-setup.exe | Select-Object -First 1).FullName
"Installeur : {0:N1} Mo" -f ((Get-Item $installer).Length / 1MB)
Start-Process $installer -ArgumentList "/S" -Wait

$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
$app = Start-Process "$env:LOCALAPPDATA\JackIn\jackin.exe" -PassThru
try {
  node scripts/windows-e2e.mjs
  if ($LASTEXITCODE -ne 0) { throw "Le scénario a échoué" }
} finally {
  if (-not $app.HasExited) { Stop-Process -Id $app.Id -Force }
}
