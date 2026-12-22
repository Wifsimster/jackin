# WebView2 ignore ici la variable d'environnement prévue : on passe par la stratégie de la machine.
foreach ($hive in "HKLM:", "HKCU:") {
  $policy = "$hive\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
  New-Item -Force $policy | Out-Null
  Set-ItemProperty $policy -Name "jackin.exe" -Value "--remote-debugging-port=9222"
}
