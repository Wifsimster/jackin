# Ouvre JackIn face au Bureau à distance de cette même machine, un vrai Windows Server.
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force windows-e2e, C:\essai | Out-Null
icacls C:\essai /grant "*S-1-1-0:(OI)(CI)F" | Out-Null
Copy-Item scripts/windows-rdp-fenetre.ps1 C:\essai\fenetre.ps1

$server = "HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server"
Set-ItemProperty $server fDenyTSConnections 0
# NLA reste possible, sans être exigée : le scénario se connecte des deux façons.
Set-ItemProperty "$server\WinStations\RDP-Tcp" UserAuthentication 0
New-Item -Force "HKLM:\SOFTWARE\Policies\Microsoft\Windows\OOBE" | Out-Null
Set-ItemProperty "HKLM:\SOFTWARE\Policies\Microsoft\Windows\OOBE" DisablePrivacyExperience 1 -Type DWord
Set-ItemProperty "HKLM:\SOFTWARE\Microsoft\ServerManager" DoNotOpenServerManagerAtLogon 1 -Type DWord
Restart-Service TermService -Force

$password = "Rdp!" + [guid]::NewGuid().ToString("N").Substring(0, 16)
Write-Output "::add-mask::$password"
$env:RDP_PASSWORD = $password
New-LocalUser essai1 -Password (ConvertTo-SecureString $password -AsPlainText -Force) -PasswordNeverExpires | Out-Null
Add-LocalGroupMember -SID S-1-5-32-544 -Member essai1
$startup = "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\StartUp\essai.cmd"
'if "%USERNAME%"=="essai1" start "" powershell -ExecutionPolicy Bypass -WindowStyle Hidden -File C:\essai\fenetre.ps1 bureau' | Set-Content $startup

# JackIn doit annoncer au serveur le clavier de ce PC : ici, un AZERTY.
Set-WinUserLanguageList fr-FR -Force

# Le port de pilotage n'est donné qu'à un programme de ce nom.
Copy-Item (Get-ChildItem installeur/*-portable.exe).FullName C:\essai\jackin.exe
./scripts/windows-debug-port.ps1
Start-Process C:\essai\jackin.exe -RedirectStandardError windows-e2e/stderr.txt
# Premier lancement : WebView2 peut mettre plus de 30 s à s'ouvrir.
for ($i = 0; $i -lt 120 -and -not (Get-NetTCPConnection -State Listen -LocalPort 9222 -ErrorAction SilentlyContinue); $i++) { Start-Sleep 1 }
$journal = "$env:LOCALAPPDATA\dev.jackin.app\logs\jackin.log"
try {
  node scripts/windows-rdp.mjs
  if ($LASTEXITCODE -ne 0) { throw "Le scénario a échoué" }
  if (Select-String -Path $journal -Pattern $password -SimpleMatch -Quiet) { throw "Le mot de passe est dans le journal" }
} finally {
  Get-Content $journal -Tail 60 -ErrorAction SilentlyContinue
  Get-ChildItem C:\essai\*.txt | ForEach-Object { "== $($_.Name)"; Get-Content $_ -Tail 30 }
  qwinsta
  Stop-Process -Name jackin -Force -ErrorAction SilentlyContinue
}
