# Vraies entrées de Windows, comme celles d'une personne. Lit « clic x y », « survole x y »,
# « glisse x y x y » ou des touches comme « ctrl+maj+tab », et répond par l'heure du geste, en
# millisecondes. « zone x y » répond par ce que Windows voit à cet endroit, « photo fichier » prend
# tout l'écran.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class Hand {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint key, uint type);
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X; public int Y; }
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
  // Avec la position de la touche, comme un vrai clavier : la page la lit pour les chiffres.
  public static void Key(byte key, uint flags) {
    keybd_event(key, (byte)MapVirtualKey(key, 0), flags, UIntPtr.Zero);
  }
  public static long Zone(int x, int y) {
    var window = WindowFromPoint(new Point { X = x, Y = y });
    return (long)SendMessage(window, 0x84, IntPtr.Zero, (IntPtr)((y << 16) | (x & 0xffff)));
  }
}
"@
$none = [UIntPtr]::Zero
while ($line = [Console]::In.ReadLine()) {
  $gesture, $x, $y, $toX, $toY = $line -split " "
  $answer = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($gesture -eq "zone") {
    $answer = [Hand]::Zone($x, $y)
  } elseif ($gesture -eq "photo") {
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $image = New-Object System.Drawing.Bitmap $area.Width, $area.Height
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
    $image.Save((Join-Path $PWD $x))
  } elseif ($gesture -eq "survole") {
    [void][Hand]::SetCursorPos($x, $y)
  } elseif ($gesture -eq "clic") {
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
  [Console]::Out.WriteLine($answer)
}
