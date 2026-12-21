# Cash drawer kick diagnostic for one Windows terminal. Read-only unless -Kick is given.
#
#   powershell -ExecutionPolicy Bypass -File diagnose-drawer.ps1 -Printer CashierPrinter
#   powershell -ExecutionPolicy Bypass -File diagnose-drawer.ps1 -Printer CashierPrinter -Kick
#
# It sends to the queue exactly as Virel POS does (winspool, datatype RAW) and
# reports the Windows error of each step. Without -Kick it only opens the queue
# and starts and ends an empty job. With -Kick it also sends each kick command on
# its own and asks you whether the drawer opened. The C# below is a copy of the
# helper in main.js (a test keeps the two identical).
param(
  [string]$Printer = 'CashierPrinter',
  [switch]$Kick
)
$ErrorActionPreference = 'Continue'
function Section($t) { Write-Host ""; Write-Host "== $t" -ForegroundColor Cyan }

Section 'Queues'
$all = @(Get-Printer -ErrorAction SilentlyContinue)
$all | Select-Object Name, DriverName, PortName, Shared, ShareName, PrinterStatus, WorkOffline, PrintProcessor, Datatype | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
$q = $all | Where-Object { $_.Name -eq $Printer }
if (-not $q) { Write-Host "No queue named '$Printer'. Queues with a similar name:" -ForegroundColor Yellow; $all | Where-Object { $_.Name -like '*Cashier*' -or $_.Name -like '*POS*' } | ForEach-Object { '  ' + $_.Name }; exit 1 }
$others = @($all | Where-Object { $_.PortName -eq $q.PortName -and $_.Name -ne $q.Name })
if ($others.Count) { Write-Host ("Other queues on port " + $q.PortName + ": " + (($others | ForEach-Object { $_.Name }) -join ', ')) -ForegroundColor Yellow }
if ($q.WorkOffline) { Write-Host 'The queue is set to "Use Printer Offline".' -ForegroundColor Yellow }

Section 'Port and spooler'
Get-PrinterPort -Name $q.PortName -ErrorAction SilentlyContinue | Format-List Name, Description, PrinterHostAddress | Out-String | Write-Host
Write-Host ("Spooler: " + (Get-Service Spooler).Status + "   LanguageMode: " + $ExecutionContext.SessionState.LanguageMode)
$jobs = @(Get-PrintJob -PrinterName $Printer -ErrorAction SilentlyContinue)
Write-Host ("Jobs waiting on " + $Printer + ": " + $jobs.Count)
$jobs | Select-Object Id, DocumentName, JobStatus, SubmittedTime | Format-Table -AutoSize | Out-String | Write-Host

$src = @'
using System;
using System.Runtime.InteropServices;
public static class RawPrinterIO {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFOW {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
  static extern bool OpenPrinter(string name, out IntPtr h, IntPtr defaults);
  [DllImport("winspool.drv", SetLastError = true, ExactSpelling = true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
  static extern int StartDocPrinter(IntPtr h, int level, [In] DOCINFOW di);
  [DllImport("winspool.drv", SetLastError = true, ExactSpelling = true)] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true, ExactSpelling = true)] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true, ExactSpelling = true)] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true, ExactSpelling = true)] static extern bool WritePrinter(IntPtr h, IntPtr bytes, int count, out int written);

  // Returns "" on success, otherwise a short description of what failed.
  public static string Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) return "OpenPrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")";
    try {
      DOCINFOW di = new DOCINFOW(); di.pDocName = "POS raw job"; di.pDataType = "RAW";
      if (StartDocPrinter(h, 1, di) == 0) return "StartDocPrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")";
      try {
        if (!StartPagePrinter(h)) return "StartPagePrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")";
        try {
          IntPtr p = Marshal.AllocCoTaskMem(data.Length);
          try {
            Marshal.Copy(data, 0, p, data.Length);
            int written;
            if (!WritePrinter(h, p, data.Length, out written)) return "WritePrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")";
            if (written != data.Length) return "WritePrinter wrote " + written + " of " + data.Length + " bytes";
            return "";
          } finally { Marshal.FreeCoTaskMem(p); }
        } finally { EndPagePrinter(h); }
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
'@
Add-Type -TypeDefinition $src

function Try-Send($label, [byte[]]$bytes) {
  $err = [RawPrinterIO]::Send($Printer, $bytes)
  if ($err) { Write-Host ("  {0,-34} FAILED: {1}" -f $label, $err) -ForegroundColor Red; return $false }
  Write-Host ("  {0,-34} accepted by Windows ({1} bytes)" -f $label, $bytes.Length) -ForegroundColor Green
  return $true
}

Section 'Raw job to the queue (nothing is printed)'
$null = Try-Send 'empty RAW job' ([byte[]]@())

if ($Kick) {
  Section 'Kick commands, one at a time'
  $variants = @(
    @{ n = 'ESC p 0 (pin 2)';        b = [byte[]](0x1b,0x70,0x00,0x19,0xfa) },
    @{ n = 'ESC p 1 (pin 5)';        b = [byte[]](0x1b,0x70,0x01,0x19,0xfa) },
    @{ n = 'DLE DC4 (real-time)';    b = [byte[]](0x10,0x14,0x01,0x00,0x05) },
    @{ n = 'all three (what the app sends)'; b = [byte[]](0x1b,0x70,0x00,0x19,0xfa,0x1b,0x70,0x01,0x19,0xfa,0x10,0x14,0x01,0x00,0x05) }
  )
  foreach ($v in $variants) {
    $sent = Try-Send $v.n $v.b
    if ($sent) { $a = Read-Host '    Did the drawer open? (y/n)'; Write-Host ("    -> " + $(if ($a -match '^y') { 'opened' } else { 'did NOT open' })) }
    Start-Sleep -Seconds 2
  }
}

Section 'How to read this'
Write-Host '- A red line with a Win32 error: Windows refused the job. Not the drawer cable. 1804 = the driver does not accept RAW; 1801 = wrong queue name; 1722 = spooler down; 5 = access denied.'
Write-Host '- Green but the drawer stayed shut: the job reached the queue, so look at the printer and RJ11 cable, the drawer pin, or a command this printer does not use.'
Write-Host '- Send this output to the developer.'
