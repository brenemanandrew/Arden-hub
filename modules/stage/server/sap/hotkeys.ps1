<#
  Reset hotkeys for the SAP host PC (Dec 2026).

    Ctrl+Alt+Shift+R   reset: stop the dashboard and every SAP pull script,
                       close what they left behind, start the dashboard again
    Ctrl+Alt+Shift+K   kill:  the same stop, and it stays stopped

  Started by the service on the PC that pulls SAP and feeds the cloud copy,
  hidden, and it outlives the service on purpose - it is what starts the
  service again. One copy at a time: the service ends any older copy before
  it starts this one.

  SAP itself is left running on both keys: getting it back means signing in
  through Okta, and a reset should never cost that. Two high beeps = reset
  heard, one low beep = kill heard. Everything it does goes to
  <DataDir>\hotkeys.log.
#>
param(
  [Parameter(Mandatory=$true)][string]$Root,
  [Parameter(Mandatory=$true)][string]$DataDir,
  [string]$Kill = 'ms-teams,Teams',
  [string]$Keep = 'Arden Ops,Hubbell,Okta,SAP,localhost',
  [switch]$DryRun          # testing: log what would be stopped, stop nothing
)
$ErrorActionPreference = 'SilentlyContinue'
$log = Join-Path $DataDir 'hotkeys.log'
function Say($m){ try{ Add-Content -Path $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $m) }catch{} }

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class SlhKeys {
  [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }
  [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
  [DllImport("user32.dll")] public static extern int GetMessage(out MSG m, IntPtr h, uint a, uint b);
  public static int Next(){
    MSG m;
    while(GetMessage(out m, IntPtr.Zero, 0, 0) > 0){ if(m.message == 0x0312) return (int)m.wParam; }
    return -1;
  }
}
"@
# MOD_ALT 1 | MOD_CONTROL 2 | MOD_SHIFT 4 | MOD_NOREPEAT 0x4000
$mods = 0x1 -bor 0x2 -bor 0x4 -bor 0x4000
$okR = [SlhKeys]::RegisterHotKey([IntPtr]::Zero, 1, $mods, 0x52)   # R
$okK = [SlhKeys]::RegisterHotKey([IntPtr]::Zero, 2, $mods, 0x4B)   # K
if(-not ($okR -and $okK)){ Say "could not register the hotkeys (another program has Ctrl+Alt+Shift+R or K); not listening"; exit 1 }
Say "listening: Ctrl+Alt+Shift+R resets, Ctrl+Alt+Shift+K stops"

function Stop-Dashboard {
  if($DryRun){ Say "(dry run) would stop the dashboard, the pull scripts and Excel, and tidy"; return }
  # 1. ask the service to stop, the way a second start asks it
  $rec = $null
  try{ $rec = Get-Content (Join-Path $DataDir 'server.json') -Raw | ConvertFrom-Json }catch{}
  $port = if($rec -and $rec.port){ [int]$rec.port } else { 8480 }
  try{ Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/shutdown" -Method Post -UseBasicParsing -TimeoutSec 5 | Out-Null; Say "asked the dashboard on port $port to stop" }catch{ Say "the dashboard on port $port did not answer" }
  $gone = $false
  for($i = 0; $i -lt 30; $i++){
    Start-Sleep -Milliseconds 500
    try{ Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/health" -UseBasicParsing -TimeoutSec 2 | Out-Null }catch{ $gone = $true; break }
  }
  if(-not $gone -and $rec -and $rec.pid){ Stop-Process -Id ([int]$rec.pid) -Force; Say "the dashboard did not stop when asked; closed process $($rec.pid)" }
  # 2. every SAP pull script still running (main cycle, fast lane, one-time jobs)
  $scripts = @(Get-CimInstance Win32_Process -Filter "Name='cscript.exe' OR Name='wscript.exe'" | Where-Object { $_.CommandLine -like '*pull.vbs*' -or $_.CommandLine -like '*Start_HU_Staging*' })
  foreach($s in $scripts){ Stop-Process -Id $s.ProcessId -Force }
  if($scripts.Count){ Say "stopped $($scripts.Count) SAP pull script(s)" }
  # 3. Excel left open by the exports
  $xl = @(Get-Process -Name EXCEL)
  if($xl.Count){ $xl | Stop-Process -Force; Say "closed $($xl.Count) Excel window(s)" }
  # 4. the usual tidy-up
  $tidy = Join-Path $Root 'server\sap\tidy.ps1'
  if(Test-Path $tidy){ & $tidy -Kill $Kill -Keep $Keep | Out-Null; Say "tidied (programs: $Kill)" }
}

while($true){
  $id = [SlhKeys]::Next()
  if($id -lt 0){ break }
  if($id -eq 1){
    [console]::Beep(988, 120); [console]::Beep(1319, 160)
    Say "RESET pressed"
    Remove-Item (Join-Path $Root 'keepalive-stopped') -Force
    Stop-Dashboard
    $start = Join-Path $Root 'Start Staging Lane Health.cmd'
    if(Test-Path $start){
      Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'start', '""', '/min', ('"' + $start + '"') -WorkingDirectory $Root -WindowStyle Hidden
      Say "started the dashboard again"
    } else { Say "no Start Staging Lane Health.cmd in $Root; start it by hand" }
  } elseif($id -eq 2){
    [console]::Beep(440, 300)
    Say "KILL pressed"
    # the keep-alive (if installed) would start it again within five minutes
    if(-not $DryRun){ Set-Content -Path (Join-Path $Root 'keepalive-stopped') -Value ('stopped with Ctrl+Alt+Shift+K at ' + (Get-Date)) }
    Stop-Dashboard
    Say "everything stopped; start it again with Start Staging Lane Health.cmd or Ctrl+Alt+Shift+R"
  }
}
