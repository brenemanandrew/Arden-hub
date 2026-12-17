'use strict';
/* The fast lane (Dec 2026).

   Next Up on the area TVs is only as fresh as the staging lane export, and
   the main cycle takes that once per pass through HU staging, orders and the
   slow task exports. This is a second, small loop on the host: it drives its
   OWN SAP window (opened once on the same login, SAP allows six), asks only
   for the staging lanes (fast.bins, E* unless set) and the orders, saves them
   as plain text - SAP's own "local file", so no Excel is started and the main
   cycle's Excel export is never in its way - and goes again a few seconds
   later.

   The two loops keep out of each other's windows: the id of the fast window
   is kept in <data>/fastlane.json and handed to the main cycle as
   /AvoidSession, and to this loop as /FastSession.

   ingest.js lays the fast files over the main ones (the fast rows win while
   the loop is alive), so the board, the dwell log and the cloud copy all
   still read one staging file. If this loop stops, its files go stale after
   fast.maxAgeMin and the lanes come from the main export again, exactly as
   before. Off unless pull.fast.enabled. */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DEFAULTS = { enabled: false, intervalSec: 10, bins: ['E*'], orders: true, maxAgeMin: 3, recycleEvery: 0, timeoutSec: 150 };
const FILES = { stage: 'HU STAGING fast.txt', orders: 'Orders fast.txt' };

class FastLane {
  constructor(app, log){
    this.app = app;
    this.log = log || (() => {});
    this.timer = null;
    this.child = null;
    this.stateFile = path.join(app.cfg.dataDir, 'fastlane.json');
    let saved = {};
    try{ saved = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) || {}; }catch(e){}
    this.session = saved.session || '';
    this.st = { running: false, phase: '', cycles: 0, failures: 0, lastStart: null, lastEnd: null, lastOk: null, lastOkAt: null,
                lastError: '', lastSec: null, hu: null, orders: null, why: '' };
    /* the main cycle asks this for the window to stay out of */
    if(app.puller){
      app.puller.fastSession = () => (this.cfg().enabled ? this.session : '');
      app.puller.fastStatus = () => this.status();
    }
  }
  cfg(){ return Object.assign({}, DEFAULTS, ((this.app.cfg.get().pull || {}).fast) || {}); }
  status(){
    const c = this.cfg(), ing = this.app.ingest;
    let files; try{ files = ing && ing.fastDiag ? ing.fastDiag() : undefined; }catch(e){ files = { error: e.message }; }
    return Object.assign({ enabled: !!c.enabled, intervalSec: c.intervalSec, bins: c.bins, session: this.session, files }, this.st);
  }
  start(){ this.stopped = false; this.schedule(5000); return this; }
  /* stopped stays stopped: a pass still finishing must not book the next */
  stop(){
    this.stopped = true;
    if(this.timer){ clearTimeout(this.timer); this.timer = null; }
    if(this.child){ try{ this.child.kill(); }catch(e){} this.child = null; }
  }
  schedule(ms){
    if(this.stopped) return;
    if(this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.tick(); }, ms);
    if(this.timer.unref) this.timer.unref();
  }
  remember(id){
    if(!id || id === this.session) return;
    this.session = id;
    try{ fs.writeFileSync(this.stateFile, JSON.stringify({ session: id, at: Date.now() })); }catch(e){}
  }
  /* Why the loop should sit this one out, or '' to go. */
  blocked(){
    const c = this.cfg(), a = this.app, p = a.puller;
    const pc = a.cfg.get().pull || {};
    if(!c.enabled) return 'off';
    if(!pc.enabled) return 'the SAP pull is off on this PC';
    if((pc.driver || 'vbs') !== 'vbs') return 'needs the vbs driver';
    if(!p) return 'no puller';
    const ps = p.status();
    if(ps.stopped) return 'the SAP pull is stopped';
    if(ps.standby) return 'another PC is feeding the cloud copy';
    if(ps.held || p.oneOff) return 'a one-time SAP job is running';
    if(ps.idle) return 'nobody is watching';
    if(a.sapwatch && (a.sapwatch.busy || (a.sapwatch.status && a.sapwatch.status().running))) return 'SAP is being restarted';
    if(a.backfill && a.backfill.status && a.backfill.status().running) return 'the backfill is running';
    return '';
  }
  tick(){
    const c = this.cfg();
    const why = this.blocked();
    if(why){
      if(this.st.why !== why && why !== 'off') this.log('[fast] waiting: ' + why);
      this.st.why = why;
      this.schedule(why === 'off' ? 30000 : 10000);
      return;
    }
    this.st.why = '';
    this.run(c);
  }
  /* what one pass asks the driver for */
  command(c){
    const p = this.app.puller, rc = this.app.cfg.get();
    const recycle = c.recycleEvery > 0 && this.st.cycles > 0 && this.st.cycles % c.recycleEvery === 0;
    return p.driverCmd('fast', {
      ExportMode: 'text', StageFile: (rc.files || {}).stageFast || FILES.stage, OrdersFile: (rc.files || {}).ordersFast || FILES.orders,
      BinPatterns: (c.bins && c.bins.length ? c.bins : DEFAULTS.bins).join(','), FastSession: this.session, AvoidSession: '',
      FastOrders: c.orders === false ? 0 : 1, Recycle: recycle ? 1 : 0, Tasks: 0, SwitchMs: 1500, SettleMs: 1500
    });
  }
  run(c){
    const a = this.app;
    let cmd;
    try{ cmd = this.command(c); }
    catch(e){ this.fail('could not build the command: ' + e.message, 60000); return; }
    this.st.running = true; this.st.phase = 'starting'; this.st.lastStart = Date.now(); this.st.lastError = '';
    let child;
    try{ child = spawn(cmd.exe, cmd.args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch(e){ this.st.running = false; this.fail('could not start the driver: ' + e.message, 60000); return; }
    this.child = child;
    let buf = '', lastErr = '';
    const got = { hu: false, orders: false };
    child.stdout.on('data', d => {
      buf += d.toString('utf8');
      let i;
      while((i = buf.indexOf('\n')) >= 0){
        const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
        let o = null; try{ o = JSON.parse(line); }catch(e){ continue; }
        if(o.t === 'fastsession') this.remember(o.id);
        else if(o.t === 'phase') this.st.phase = o.phase || '';
        else if(o.t === 'fastdone'){ got.hu = !!o.hu; got.orders = !!o.orders; }
        else if(o.t === 'log' && (o.level === 'error' || o.level === 'warn')){ lastErr = o.msg || ''; this.log('[fast] ' + o.msg, o.level); }
        else if(o.t === 'log' && /^fast:/.test(o.msg || '')) this.log('[fast] ' + o.msg);
      }
    });
    child.stderr.on('data', () => {});
    const killer = setTimeout(() => { this.log('[fast] a pass ran past ' + c.timeoutSec + ' s; stopping it', 'warn'); try{ child.kill(); }catch(e){} }, c.timeoutSec * 1000);
    child.on('exit', code => {
      clearTimeout(killer);
      this.child = null;
      this.st.running = false; this.st.phase = ''; this.st.lastEnd = Date.now(); this.st.cycles++;
      this.st.lastSec = Math.round((this.st.lastEnd - this.st.lastStart) / 100) / 10;
      if(got.hu) this.st.hu = this.st.lastEnd;
      if(got.orders) this.st.orders = this.st.lastEnd;
      if(code === 0){
        this.st.lastOk = true; this.st.lastOkAt = Date.now();
        /* the files just landed; read them now rather than on the next tick */
        try{ a.ingest.refresh(); }catch(e){}
        this.schedule(Math.max(2, +c.intervalSec || DEFAULTS.intervalSec) * 1000);
        return;
      }
      this.st.lastOk = false;
      const msg = code === 6 ? (lastErr || 'could not get an SAP window of its own')
                : code === 2 ? 'SAP GUI not reachable' : code === 3 ? 'SAP session not ready'
                : code === 4 ? 'could not reach the warehouse monitor' : (lastErr || ('driver exited with code ' + code));
      /* a window that will not open waits a while; SAP being down is the
         main cycle's to sort out, so this just keeps out of the way */
      this.fail(msg, code === 6 ? 300000 : 30000);
    });
  }
  fail(msg, waitMs){
    this.st.failures++; this.st.lastError = msg;
    this.log('[fast] ' + msg + '; trying again in ' + Math.round(waitMs / 1000) + ' s', 'warn');
    this.schedule(waitMs);
  }
}

module.exports = { FastLane, DEFAULTS };
