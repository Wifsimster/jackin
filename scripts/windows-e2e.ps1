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
# Les comptes administrateurs utilisent ce fichier, avec des droits stricts.
$authorized = "$env:ProgramData\ssh\administrators_authorized_keys"
Copy-Item "$key.pub" $authorized -Force
icacls $authorized /inheritance:r /grant "*S-1-5-32-544:F" /grant "SYSTEM:F" | Out-Null

$installer = (Get-ChildItem installeur/*-setup.exe | Select-Object -First 1).FullName
"Installeur : {0:N1} Mo" -f ((Get-Item $installer).Length / 1MB)
Start-Process $installer -ArgumentList "/S" -Wait

# WebView2 ignore ici la variable d'environnement prévue : on passe par la stratégie de la machine.
foreach ($hive in "HKLM:", "HKCU:") {
  $policy = "$hive\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
  New-Item -Force $policy | Out-Null
  Set-ItemProperty $policy -Name "jackin.exe" -Value "--remote-debugging-port=9222"
}
$app = Start-Process "$env:LOCALAPPDATA\JackIn\jackin.exe" -PassThru -RedirectStandardError windows-e2e/stderr.txt
try {
  node scripts/windows-e2e.mjs
  if ($LASTEXITCODE -ne 0) { throw "Le scénario a échoué" }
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
