# A real mouse and keyboard for the window tests on GitHub's Windows machine (`real-input.ts`). Never run on a person's computer.
$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true") { throw "only on GitHub's machines" }
Add-Type -Namespace Studio -Name Hands -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, int data, UIntPtr extra);
[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
"@
$none = [UIntPtr]::Zero
function Mouse([uint32]$flags, [int]$data = 0) { [Studio.Hands]::mouse_event($flags, 0, 0, $data, $none); Start-Sleep -Milliseconds 40 }
function Place([int]$x, [int]$y) { [void][Studio.Hands]::SetCursorPos($x, $y); Mouse 0x0001 }
switch ($args[0]) {
  "click" { Place $args[1] $args[2]; Mouse 0x0002; Mouse 0x0004 }
  "right" { Place $args[1] $args[2]; Mouse 0x0008; Mouse 0x0010 }
  "wheel" { Place $args[1] $args[2]; foreach ($step in 1..5) { Mouse 0x0800 -120 } }
  "drag" {
    Place $args[1] $args[2]; Mouse 0x0002; Start-Sleep -Milliseconds 300
    foreach ($part in 1..10) { Place ([int]$args[1] + ([int]$args[3] - [int]$args[1]) * $part / 10) ([int]$args[2] + ([int]$args[4] - [int]$args[2]) * $part / 10) }
    Start-Sleep -Milliseconds 300; Mouse 0x0004
  }
  "key" {
    $control = $args[2] -eq "control"
    if ($control) { [Studio.Hands]::keybd_event(0x11, 0, 0, $none) }
    [Studio.Hands]::keybd_event([byte]$args[1], 0, 0, $none); Start-Sleep -Milliseconds 40
    [Studio.Hands]::keybd_event([byte]$args[1], 0, 2, $none)
    if ($control) { [Studio.Hands]::keybd_event(0x11, 0, 2, $none) }
  }
  default { throw "unknown" }
}
