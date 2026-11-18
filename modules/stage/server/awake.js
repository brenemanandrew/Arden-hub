'use strict';
/* Keeping the host PC awake, because a sleeping PC pulls nothing.

   Over the weekend of 25 Oct 2026 the host's screen went off, the machine
   went to sleep behind it, and the pull simply stopped. Waking it and
   logging back in started it again - so nothing was broken, it was just
   not running, which is the worst kind of outage: everything reports
   healthy right up until the moment somebody looks at the board.

   Two levers, because one of them is not enough on its own:

     - a request to Windows, for as long as this service is running:
       SetThreadExecutionState with ES_CONTINUOUS, so "do not sleep the
       system" and "do not blank the display" hold until the service exits
       and are not left behind if it crashes. This is per thread, so it is
       held by a small PowerShell process that does nothing else; if that
       process dies it is started again.

     - the power scheme itself, so the machine behaves between the service
       stopping and starting again, and while somebody is logging in.
       powercfg on the active scheme, AC only: a laptop on battery should
       still be allowed to sleep, and this PC is never on battery.

   Both are re-applied on a timer, because a Windows update or a policy
   refresh can put the old scheme back and nothing announces when it does.

   What this cannot do: a machine whose lock screen is enforced by group
   policy will still lock, and a policy that forces sleep outranks anything
   here. Those need IT. So the other half of this is noticing: a timer that
   should fire every thirty seconds and fires an hour late means the
   machine was asleep for that hour, whatever it was told, and the board
   says so rather than quietly showing an old number. */
const { spawn, execFile } = require('child_process');
const os = require('os');

const HOLD_MS = 30000;          // the heartbeat, and how a sleep is noticed
const REAPPLY_MS = 3600000;     // put the power scheme back, in case something moved it
/* A heartbeat this far behind cannot be lateness. A busy PC is seconds
   late; a PC that was asleep is minutes or hours late. */
const SLEPT_MS = 120000;
/* how long the service gets to finish coming up before this competes
   with it for the CPU */
const SETTLE_MS = 4000;

/* Held by its own process because SetThreadExecutionState is per thread and
   ES_CONTINUOUS lasts until that thread calls it again or goes away. Node's
   own threads are not ours to sit on, and tying the request to a process we
   start means Windows takes it back the moment the service stops - which is
   what we want, rather than a PC that can never sleep again because the
   board crashed once in March. */
const HOLD_PS = [
  "Add-Type -Name Slh -Namespace Awake -MemberDefinition '[DllImport(\"kernel32.dll\", SetLastError=true)] public static extern uint SetThreadExecutionState(uint f);'",
  // ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
  "$r = [Awake.Slh]::SetThreadExecutionState(0x80000000 -bor 0x00000001 -bor 0x00000002)",
  "if($r -eq 0){ Write-Output 'refused'; exit 1 }",
  "Write-Output 'held'",
  /* Dies with the service. stop() kills it on the way out, but a service
     killed hard - Task Manager, a crash, an update that does not ask -
     would otherwise leave this sitting here keeping the PC awake for ever
     with nothing running, which is the opposite of the point. */
  "while($true){ Start-Sleep -Seconds 20; if(-not (Get-Process -Id $PARENT -ErrorAction SilentlyContinue)){ break } }"
].join('; ');

/* AC only. 0 means never. The display is included because the screen going
   off is what was seen before the pull stopped, and because a dark screen
   is the one symptom somebody walking past would notice. */
const SCHEME = [
  ['standby-timeout-ac', '0'],
  ['hibernate-timeout-ac', '0'],
  ['monitor-timeout-ac', '0'],
  ['disk-timeout-ac', '0']
];

function psExe(){
  const win = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return win + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
}

class Awake {
  constructor(app, log){
    this.app = app;
    this.log = log || (() => {});
    this.child = null;
    this.timer = null;
    this.beat = null;
    this.st = {
      holding: false,          // Windows has accepted the request
      scheme: null,            // what powercfg said, or why it could not
      slept: null,             // { at, forMin } of the last gap this noticed
      sleptCount: 0,
      startedAt: Date.now(),
      why: ''
    };
  }

  cfg(){
    /* beside pull.recover: both are about keeping this PC pulling */
    const c = ((this.app.cfg.get().pull || {}).awake) || {};
    return { enabled: c.enabled !== false, display: c.display !== false, scheme: c.scheme !== false };
  }

  start(){
    if(process.platform !== 'win32'){ this.st.why = 'only Windows can be asked to stay awake'; return this; }
    if(!this.cfg().enabled){ this.st.why = 'turned off in Settings'; return this; }
    /* Both of these are slow and neither is urgent: the holder compiles a
       little C# on the way up, and powercfg is four processes. Doing them
       while the service is still binding its port put the board behind a
       compile on a shared PC. A few seconds later is soon enough - nothing
       sleeps in that window - and the board answers first, which is what
       anybody waiting is actually waiting for. */
    setTimeout(() => { this.hold(); this.applyScheme(); }, SETTLE_MS).unref();
    this.timer = setInterval(() => { this.hold(); this.applyScheme(); }, REAPPLY_MS);
    this.timer.unref();
    /* The heartbeat is the sleep detector. A timer that should fire every
       thirty seconds and fires an hour late was not slow - the clock went
       on without it, which is what sleeping looks like from in here. */
    this.last = Date.now();
    this.beat = setInterval(() => {
      const now = Date.now(), gap = now - this.last;
      this.last = now;
      if(gap > HOLD_MS + SLEPT_MS){
        const forMin = Math.round(gap / 60000);
        this.st.slept = { at: now, forMin };
        this.st.sleptCount++;
        this.log('the PC was asleep or suspended for about ' + forMin + ' minutes and pulled nothing in that time', 'warn');
        /* whatever was holding it awake did not survive, so ask again */
        this.hold(true);
        this.applyScheme();
        if(this.app.puller && this.app.puller.pullNow) this.app.puller.pullNow();
      }
    }, HOLD_MS);
    this.beat.unref();
    return this;
  }

  stop(){
    if(this.timer) clearInterval(this.timer);
    if(this.beat) clearInterval(this.beat);
    this.timer = this.beat = null;
    if(this.child){ try{ this.child.kill(); }catch(e){} this.child = null; }
    this.st.holding = false;
  }

  /* the standing request. `again` tears down a holder that is still there
     but evidently was not believed - after a sleep, say. */
  hold(again){
    if(again && this.child){ try{ this.child.kill(); }catch(e){} this.child = null; }
    if(this.child) return;
    let ch;
    try{
      ch = spawn(psExe(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', HOLD_PS.replace('$PARENT', String(process.pid))],
                 { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      /* A holder that never exits must not be the reason the service cannot.
         Node counts a child and its pipes as work in hand, so without this a
         stop waits for a process whose whole job is to sit there - the
         service would hang on the way out and a restart would find the old
         copy still holding the port. */
      ch.unref();
      if(ch.stdout && ch.stdout.unref) ch.stdout.unref();
    }catch(e){ this.st.holding = false; this.st.why = e.message; return; }
    this.child = ch;
    ch.stdout.on('data', d => {
      const s = String(d).trim();
      if(s.indexOf('held') >= 0 && !this.st.holding){
        this.st.holding = true; this.st.why = '';
        this.log('Windows has been asked to keep this PC awake for as long as the service runs');
      }
      if(s.indexOf('refused') >= 0){ this.st.holding = false; this.st.why = 'Windows refused the request'; }
    });
    ch.on('exit', () => {
      if(this.child === ch){ this.child = null; this.st.holding = false; }
    });
    ch.on('error', e => { this.st.holding = false; this.st.why = e.message; });
  }

  /* the power scheme, so the machine behaves when the service is not
     running. Failures are reported, not thrown: a PC where IT has locked
     powercfg down still gets the standing request above, and the board
     still says which of the two it has. */
  applyScheme(){
    if(!this.cfg().scheme){ this.st.scheme = 'left alone, by the setting'; return; }
    const todo = SCHEME.filter(s => this.cfg().display || s[0] !== 'monitor-timeout-ac');
    let left = todo.length, bad = null;
    todo.forEach(([k, v]) => {
      execFile('powercfg', ['/change', k, v], { windowsHide: true }, err => {
        if(err && !bad) bad = err.message;
        if(--left === 0){
          const now = bad ? ('could not be set: ' + bad.split('\n')[0]) : 'set to never sleep on mains power';
          if(this.st.scheme !== now){
            this.st.scheme = now;
            this.log(bad ? ('the power scheme could not be set (' + bad.split('\n')[0] + '); IT may have it locked down. The service still holds its own request while it runs.')
                         : 'the power scheme is set to never sleep, hibernate or blank the screen on mains power', bad ? 'warn' : 'info');
          }
        }
      });
    });
  }

  /* What the board and the Admin page show. `asleepRecently` is the one the
     board acts on: a gap in the last day is worth a warning, because the
     numbers on screen have a hole in them that nothing else will mention. */
  status(){
    const s = this.st;
    const recent = s.slept && (Date.now() - s.slept.at) < 86400000 ? s.slept : null;
    return {
      enabled: this.cfg().enabled, holding: s.holding, scheme: s.scheme,
      why: s.why, host: os.hostname(),
      slept: s.slept, sleptCount: s.sleptCount, asleepRecently: recent
    };
  }
}

module.exports = { Awake, SLEPT_MS, HOLD_MS };
