# Vraies entrées de Windows, comme celles d'une personne. Lit « clic x y », « glisse x y x y » ou des
# touches comme « ctrl+maj+tab », et répond par l'heure du geste, en millisecondes.
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class Hand {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint key, uint type);
  // Avec la position de la touche, comme un vrai clavier : la page la lit pour les chiffres.
  public static void Key(byte key, uint flags) {
    keybd_event(key, (byte)MapVirtualKey(key, 0), flags, UIntPtr.Zero);
  }
}
"@
$none = [UIntPtr]::Zero
while ($line = [Console]::In.ReadLine()) {
  $gesture, $x, $y, $toX, $toY = $line -split " "
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($gesture -eq "clic") {
    [void][Hand]::SetCursorPos($x, $y)
    [Hand]::mouse_event(2, 0, 0, 0, $none)
    [Hand]::mouse_event(4, 0, 0, 0, $none)
  } elseif ($gesture -eq "glisse") {
    [void][Hand]::SetCursorPos($x, $y)
    [Hand]::mouse_event(2, 0, 0, 0, $none)
    foreach ($step in 1..20) {
      Start-Sleep -Milliseconds 30
      [void][Hand]::SetCursorPos([int]$x + ([int]$toX - [int]$x) * $step / 20, [int]$y + ([int]$toY - [int]$y) * $step / 20)
    }
    Start-Sleep -Milliseconds 300
    [Hand]::mouse_event(4, 0, 0, 0, $none)
  } elseif ($gesture -like "ctrl+*") {
    $keys = foreach ($name in $gesture -split "\+") {
      switch ($name) {
        "ctrl" { 0x11 }
        "maj" { 0x10 }
        "tab" { 0x09 }
        default { [byte][char]$name.ToUpper() }
      }
    }
    foreach ($key in $keys) { [Hand]::Key($key, 0) }
    [array]::Reverse($keys)
    foreach ($key in $keys) { [Hand]::Key($key, 2) }
  }
  [Console]::Out.WriteLine($now)
}
