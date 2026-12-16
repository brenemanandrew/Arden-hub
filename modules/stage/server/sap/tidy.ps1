<#
  Tidy the host PC (Dec 2026).

  The SAP host is a PC that does nothing but run the dashboard, and things
  pile up on it: Teams starts itself, browser windows are left open, and
  every one of them is memory SAP would rather have. This closes:

    - every program named in -Kill (process names, no .exe), except the
      ones the dashboard needs, which are refused whatever the list says;
    - every browser window whose title does not mention one of -Keep
      (the dashboard, Okta and SAP by default - Okta because the SAP
      recovery signs in through it).

  Windows themselves, SAP, Excel (the main export uses it), Node, the pull
  scripts and this PowerShell are never touched. One JSON line per thing
  closed, and a summary line, for the service's log.
#>
param(
  [string]$Kill = 'ms-teams,Teams',
  [string]$Keep = 'Arden Ops,Hubbell,Okta,SAP,localhost',
  [string]$Browsers = 'chrome,msedge,firefox,brave,opera',
  [switch]$NoBrowsers,
  [switch]$DryRun          # say what would be closed, close nothing
)
$ErrorActionPreference = 'SilentlyContinue'

function J($o){ $o | ConvertTo-Json -Compress }

# never closed, whatever -Kill says
$protect = @('system','idle','smss','csrss','wininit','winlogon','services','lsass','svchost','explorer','dwm','fontdrvhost',
  'sihost','taskhostw','ctfmon','runtimebroker','searchhost','startmenuexperiencehost','shellexperiencehost','securityhealthservice',
  'msmpeng','nissrv','mssense','node','cscript','wscript','powershell','pwsh','conhost','cmd','saplogon','sapgui','saplgpad',
  'excel','intunemanagementextension','omadmclient','audiodg','spoolsv','dllhost','wudfhost','lsaiso','memory compression','registry')

$closed = 0
foreach($name in ($Kill -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })){
  $n = ($name -replace '\.exe$','')
  if($protect -contains $n.ToLower()){ Write-Output (J @{ t='log'; level='warn'; msg="tidy: $n is needed by Windows, SAP or the dashboard; left alone" }); continue }
  $procs = @(Get-Process -Name $n -ErrorAction SilentlyContinue)
  if($procs.Count){
    if(-not $DryRun){ $procs | Stop-Process -Force -ErrorAction SilentlyContinue }
    $closed += $procs.Count
    Write-Output (J @{ t='closed'; what='program'; name=$n; count=$procs.Count; dry=[bool]$DryRun })
  }
}

$windows = 0
if(-not $NoBrowsers){
  Add-Type -ErrorAction SilentlyContinue @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class SlhWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  public static List<object[]> Top(){
    var list = new List<object[]>();
    EnumWindows((h, l) => {
      if(!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;   // visible, and not owned by another window
      var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
      uint pid; GetWindowThreadProcessId(h, out pid);
      if(sb.Length > 0) list.Add(new object[]{ h, (int)pid, sb.ToString() });
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@
  $browserNames = $Browsers -split ',' | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ }
  $keepWords = $Keep -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ }
  $pname = @{}
  foreach($w in [SlhWin]::Top()){
    $procId = $w[1]
    if(-not $pname.ContainsKey($procId)){ $p = Get-Process -Id $procId -ErrorAction SilentlyContinue; $pname[$procId] = if($p){ $p.ProcessName.ToLower() } else { '' } }
    if($browserNames -notcontains $pname[$procId]){ continue }
    $title = [string]$w[2]
    $keepIt = $false
    foreach($k in $keepWords){ if($title.IndexOf($k, [StringComparison]::OrdinalIgnoreCase) -ge 0){ $keepIt = $true; break } }
    if($keepIt){ continue }
    if(-not $DryRun){ [void][SlhWin]::PostMessage([IntPtr]$w[0], 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }   # WM_CLOSE: as if the X was clicked
    $windows++
    Write-Output (J @{ t='closed'; what='window'; name=$pname[$procId]; title=$title; dry=[bool]$DryRun })
  }
}
Write-Output (J @{ t='tidy'; programs=$closed; windows=$windows; dry=[bool]$DryRun })
