# Ouverte dans la session distante : écrit ce qu'elle reçoit, et s'anime tant que C:\essai\anime existe.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
try {
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing @"
using System; using System.Drawing; using System.IO; using System.Windows.Forms;
public class Essai : Form {
  string typed = ""; int step; readonly string log; Timer timer = new Timer { Interval = 15 };
  Font big = new Font("Consolas", 28), small = new Font("Consolas", 11);
  public Essai(string name) {
    log = @"C:\essai\" + name + ".txt"; Text = name; DoubleBuffered = true; BackColor = Color.White;
    FormBorderStyle = FormBorderStyle.None; WindowState = FormWindowState.Maximized; TopMost = true;
    KeyPress += (s, e) => {
      // Ctrl+C et Ctrl+V. Ce fichier est lu sans UTF-8 : les accents passent par leur code.
      if (e.KeyChar == 3) { Clipboard.SetText("copi\u00e9 l\u00e0-bas \u20ac"); return; }
      if (e.KeyChar == 22) { Note("colle " + Clipboard.GetText()); return; }
      typed += e.KeyChar; Note("touche " + e.KeyChar); Invalidate(new Rectangle(0, 0, 900, 120)); };
    MouseDown += (s, e) => Note("clic " + e.Button + " " + e.X + " " + e.Y);
    MouseWheel += (s, e) => Note("molette " + e.Delta);
    Resize += (s, e) => { Note("taille " + Width + " " + Height); Invalidate(); };
    Shown += (s, e) => { Activate(); Note("ouverte " + Width + " " + Height); };
    timer.Tick += (s, e) => { if (File.Exists(@"C:\essai\anime")) { step++; Invalidate(); } };
    timer.Start();
  }
  void Note(string line) { File.AppendAllText(log, line + "\n"); }
  protected override void OnPaint(PaintEventArgs e) {
    var g = e.Graphics;
    g.DrawString(Text + " : " + typed, big, Brushes.Black, 10, 10);
    if (step == 0) return;
    for (int i = 0; i < 45; i++)
      g.DrawString("ligne " + (step + i) + " " + new string((char)('a' + (step + i) % 26), 90), small, Brushes.DarkBlue, 10, 120 + i * 20);
    for (int i = 0; i < 12; i++)
      using (var b = new SolidBrush(Color.FromArgb(i * 20, 255 - i * 20, (step * 3) % 255)))
        g.FillEllipse(b, (step * (4 + i) + i * 130) % Math.Max(1, Width), 150 + i * 60, 120, 120);
  }
}
"@
[System.Windows.Forms.Application]::Run((New-Object Essai $args[0]))
} catch { "$_ $($_.Exception)" | Out-File -Encoding utf8 "C:\essai\erreur-$($args[0]).txt" }
