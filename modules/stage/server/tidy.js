'use strict';
/* Keeping the SAP host PC clear, and a key to reset it (Dec 2026).

   The host is a PC that does nothing but run this. Every tidy.everyMin it
   runs server/sap/tidy.ps1: the programs on tidy.kill (Teams unless set)
   are closed, and so is every browser window that is not the dashboard,
   Okta or SAP. Windows, SAP, Excel, Node and the pull scripts are refused
   whatever the list says.

   It also starts server/sap/hotkeys.ps1, which sits hidden and outlives
   this process on purpose:
     Ctrl+Alt+Shift+R  stop everything, tidy, start the dashboard again
     Ctrl+Alt+Shift+K  stop everything and leave it stopped

   Both only ever run on the PC that pulls SAP and feeds the cloud copy -
   tidy.enabled 'host' (the default) means exactly that - so a copy of this
   build on somebody's own PC never closes their Teams. true / false force
   it either way. Never while SAP is being restarted: that signs in through
   a browser window. */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const DEFAULTS = { enabled: 'host', everyMin: 15, kill: ['ms-teams', 'Teams'], keep: ['Arden Ops', 'Hubbell', 'Okta', 'SAP', 'localhost'], browsers: true, hotkeys: true };
const SAP_DIR = path.join(__dirname, 'sap');

class Tidy {
  constructor(app, log){
    this.app = app;
    this.log = log || (() => {});
    this.timer = null;
    this.busy = false;
    this.st = { last: null, programs: 0, windows: 0, lastError: '', hotkeys: false };
  }
  cfg(){ return Object.assign({}, DEFAULTS, this.app.cfg.get().tidy || {}); }
  /* this PC is the host: it drives SAP and pushes to the cloud copy */
  isHost(){
    const c = this.app.cfg.get();
    return process.platform === 'win32' && !!(c.pull && c.pull.enabled) && !!(c.cloud && c.cloud.enabled);
  }
  on(){
    const e = this.cfg().enabled;
    if(e === true || e === 'true') return process.platform === 'win32';
    if(e === false || e === 'false') return false;
    return this.isHost();
  }
  status(){ return Object.assign({ on: this.on() }, this.cfg(), this.st); }
  start(){
    if(!this.on()) return this;
    const c = this.cfg();
    if(c.hotkeys !== false) this.startHotkeys();
    this.timer = setInterval(() => this.run('every ' + this.cfg().everyMin + ' minutes'), Math.max(1, +c.everyMin || 15) * 60000);
    if(this.timer.unref) this.timer.unref();
    setTimeout(() => this.run('at start'), 60000).unref();
    return this;
  }
  stop(){ if(this.timer){ clearInterval(this.timer); this.timer = null; } }
  ps(){ const w = process.env.SystemRoot || 'C:\\Windows'; const p = path.join(w, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'); return fs.existsSync(p) ? p : 'powershell.exe'; }
  run(why){
    if(this.busy || !this.on()) return;
    const a = this.app;
    if(a.sapwatch && (a.sapwatch.busy || (a.sapwatch.status && a.sapwatch.status().running))) return;
    const c = this.cfg();
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(SAP_DIR, 'tidy.ps1'),
      '-Kill', (c.kill || []).join(','), '-Keep', (c.keep || []).join(',')];
    if(c.browsers === false) args.push('-NoBrowsers');
    this.busy = true;
    let out = '';
    let child;
    try{ child = spawn(this.ps(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch(e){ this.busy = false; this.st.lastError = e.message; return; }
    child.stdout.on('data', d => { out += d.toString('utf8'); });
    const t = setTimeout(() => { try{ child.kill(); }catch(e){} }, 60000);
    child.on('exit', () => {
      clearTimeout(t);
      this.busy = false;
      this.st.last = Date.now();
      const closed = [];
      out.split(/\r?\n/).forEach(l => {
        let o = null; try{ o = JSON.parse(l); }catch(e){ return; }
        if(o.t === 'closed') closed.push(o.what === 'program' ? (o.name + (o.count > 1 ? ' x' + o.count : '')) : ('window "' + String(o.title || '').slice(0, 50) + '"'));
        if(o.t === 'tidy'){ this.st.programs = o.programs; this.st.windows = o.windows; }
        if(o.t === 'log') this.log('[tidy] ' + o.msg, o.level);
      });
      if(closed.length) this.log('[tidy] ' + why + ': closed ' + closed.join(', '));
    });
  }
  /* one listener at a time: any older one (an earlier build, an earlier
     start) is ended first, then this build's is started, detached, so it
     is still there when this process is not */
  startHotkeys(){
    if(process.platform !== 'win32') return;
    const { APP_ROOT } = require('./config');
    const c = this.cfg();
    try{
      spawnSync(this.ps(), ['-NoProfile', '-NonInteractive', '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*hotkeys.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"],
        { windowsHide: true, timeout: 20000, stdio: 'ignore' });
      spawn(this.ps(), ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', path.join(SAP_DIR, 'hotkeys.ps1'),
        '-Root', APP_ROOT, '-DataDir', this.app.cfg.dataDir, '-Kill', (c.kill || []).join(','), '-Keep', (c.keep || []).join(',')],
        { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      this.st.hotkeys = true;
      this.log('reset keys ready: Ctrl+Alt+Shift+R restarts the dashboard clean, Ctrl+Alt+Shift+K stops it');
    }catch(e){ this.st.lastError = 'hotkeys: ' + e.message; this.log('reset keys could not start: ' + e.message, 'warn'); }
  }
}

module.exports = { Tidy, DEFAULTS };
