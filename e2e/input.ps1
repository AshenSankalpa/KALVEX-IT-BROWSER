# Test helper for customer-display.js: one real touch, click or key press.
# Nothing is sent unless the expected window is under the point (touch, click)
# or in the foreground (key).
param([string]$Kind, [int]$X, [int]$Y, [long]$Window)

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Input {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINTER_INFO {
    public uint pointerType, pointerId, frameId, pointerFlags;
    public IntPtr sourceDevice, hwndTarget;
    public POINT pixel, himetric, pixelRaw, himetricRaw;
    public uint time, historyCount;
    public int inputData;
    public uint keyStates;
    public ulong performanceCount;
    public int buttonChange;
  }
  [StructLayout(LayoutKind.Sequential)] public struct TOUCH {
    public POINTER_INFO pointer;
    public uint touchFlags, touchMask;
    public RECT contact, contactRaw;
    public uint orientation, pressure;
  }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, IntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, IntPtr extra);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool InitializeTouchInjection(uint count, uint mode);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool InjectTouchInput(uint count, TOUCH[] contacts);
}
'@

[void][Input]::SetProcessDPIAware()

if ($Kind -eq 'key') {
  if ([Input]::GetForegroundWindow().ToInt64() -ne $Window) { 'the cashier window is not in the foreground'; exit }
  [Input]::keybd_event(0x37, 0, 0, [IntPtr]::Zero)   # "7"
  [Input]::keybd_event(0x37, 0, 2, [IntPtr]::Zero)
  'sent'; exit
}

$point = New-Object Input+POINT
$point.X = $X; $point.Y = $Y
$under = [Input]::GetAncestor([Input]::WindowFromPoint($point), 2)
if ($under.ToInt64() -ne $Window) { 'another window is in the way'; exit }

if ($Kind -eq 'click') {
  $before = New-Object Input+POINT
  [void][Input]::GetCursorPos([ref]$before)
  [void][Input]::SetCursorPos($X, $Y)
  [Input]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 60
  [Input]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 200
  [void][Input]::SetCursorPos($before.X, $before.Y)
  'sent'; exit
}

if (-not [Input]::InitializeTouchInjection(1, 3)) { 'Windows refused touch injection'; exit }
$touch = New-Object Input+TOUCH
$info = New-Object Input+POINTER_INFO
$info.pointerType = 2
$info.pixel = $point
$info.pointerFlags = 0x00010006   # down, in range, in contact
$touch.pointer = $info
$touch.touchMask = 7
$area = New-Object Input+RECT
$area.Left = $X - 2; $area.Right = $X + 2; $area.Top = $Y - 2; $area.Bottom = $Y + 2
$touch.contact = $area
$touch.orientation = 90
$touch.pressure = 512
if (-not [Input]::InjectTouchInput(1, @($touch))) { "touch down failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"; exit }
Start-Sleep -Milliseconds 80
$info.pointerFlags = 0x00040000   # up
$touch.pointer = $info
if (-not [Input]::InjectTouchInput(1, @($touch))) { "touch up failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"; exit }
'sent'
