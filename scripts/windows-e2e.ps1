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
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $area = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $image = New-Object System.Drawing.Bitmap $area.Width, $area.Height
  [System.Drawing.Graphics]::FromImage($image).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
  $image.Save("$PWD/windows-e2e/bureau.png")
  throw
} finally {
  if (-not $app.HasExited) { Stop-Process -Id $app.Id -Force }
}
