'use strict';
/* Watches the report folder, parses the three SAP exports once on the host,
   and holds the reduced rows every viewer gets. Re-reads only when a file's
   size or modified time changes, so idle polling costs nothing. */
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { rowsFromBuffer } = require('./xlsx');
const model = require('./model');

/* Columns forwarded to viewers. The board matches by header name, so the
   original header text is kept; everything else is dropped to keep the
   payload small (the HU export is 63 columns wide, seven matter). */
const KEEP = {
  stage: ['handling unit', 'packaging material', 'storage bin', 'changed by', 'changed on', 'changed at',
          'created by', 'created on', 'created at', 'consolidation group'],
  orders: ['consolidation group', 'erp document', 'picking status', 'actual pick date', 'goods issue status', 'sales order'],
  wh: null      // every column: the line-identifying one differs by system
};

function reduce(rows, keep, hIdx){
  if(!keep || hIdx < 0) return rows;
  const H = model.norm(rows[hIdx]);
  const idx = [];
  H.forEach((h, i) => { if(keep.some(k => h === k || h.indexOf(k) === 0)) idx.push(i); });
  if(!idx.length) return rows;
  const out = [];
  for(let i = hIdx; i < rows.length; i++){
    const r = rows[i] || [];
    out.push(idx.map(j => (r[j] == null ? '' : r[j])));
  }
  return out;
}

class Ingest extends EventEmitter {
  constructor(cfg, log){
    super();
    this.cfg = cfg;
    this.log = log || (() => {});
    this.version = 0;
    this.files = { stage: blank(), orders: blank(), wh: blank() };
    /* What the main cycle's own files hold, before the fast lane is laid
       over them. this.files.stage and .orders are what everyone reads; for
       those two kinds they are built from main + fast (compose). */
    this.main = {};
    this.fast = { stage: null, orders: null };
    this.derived = { lanes: null, orders: null, at: null };
    this.timer = null;
    this.watcher = null;
    this.reading = false;
    this.pending = false;
  }
  get reportDir(){ return this.cfg.get().reportDir; }
  fileName(kind){ return this.cfg.get().files[kind]; }
  start(){
    this.refresh();
    this.armWatch();
    this.timer = setInterval(() => this.refresh(), 10000);
  }
  stop(){
    if(this.timer) clearInterval(this.timer);
    if(this.watcher){ try{ this.watcher.close(); }catch(e){} }
  }
  armWatch(){
    if(this.watcher){ try{ this.watcher.close(); }catch(e){} this.watcher = null; }
    try{
      let t = null;
      this.watcher = fs.watch(this.reportDir, { persistent: false }, () => {
        if(t) clearTimeout(t);
        t = setTimeout(() => this.refresh(), 1500);
      });
      this.watcher.on('error', () => { this.watcher = null; });
    }catch(e){ this.watcher = null; }
  }
  /* Find the file for a kind: exact name first, then a loose match so a
     renamed export still works. */
  locate(kind){
    const dir = this.reportDir;
    const want = this.fileName(kind);
    const exact = path.join(dir, want);
    try{ const st = fs.statSync(exact); if(st.isFile()) return { path: exact, name: want, st }; }catch(e){}
    let names = [];
    try{ names = fs.readdirSync(dir); }catch(e){ return null; }
    const pat = kind === 'stage' ? /staging/i : kind === 'orders' ? /order/i : /^(wh ?task|whse ?task|warehouse ?task)/i;
    /* the confirmed-today export starts the same way and is never the task export itself */
    const cands = names.filter(n => pat.test(n) && !(kind === 'wh' && /confirm/i.test(n)) && /\.(xlsx|xls|csv|txt)$/i.test(n) && !/^~\$/.test(n))
      .sort((a, b) => (/\.xlsx?$/i.test(a) ? 0 : 1) - (/\.xlsx?$/i.test(b) ? 0 : 1));
    for(const n of cands){
      try{ const p = path.join(dir, n); const st = fs.statSync(p); if(st.isFile()) return { path: p, name: n, st }; }catch(e){}
    }
    return null;
  }
  async refresh(){
    if(this.reading){ this.pending = true; return; }
    this.reading = true;
    let changed = false;
    try{
      if(!fs.existsSync(this.reportDir)){
        for(const k of Object.keys(this.files)){
          if(this.files[k].status !== 'no folder'){ this.files[k] = Object.assign(blank(), { status: 'no folder', name: this.fileName(k) }); changed = true; }
        }
      } else {
        if(!this.watcher) this.armWatch();
        for(const kind of ['stage', 'orders', 'wh']){
          if(this.readOne(kind)) changed = true;
        }
        for(const kind of ['stage', 'orders']){
          if(this.readFast(kind)) changed = true;
        }
        /* a fast loop that has stopped hands the lanes back to the main files */
        const lapsed = (this.files.stage && this.files.stage.fast && !this.fastLive('stage')) || (this.files.orders && this.files.orders.fast && !this.fastLive('orders'));
        if(lapsed){ changed = true; this.log('fast lane: no fresh file for ' + (((this.cfg.get().pull || {}).fast || {}).maxAgeMin || 3) + ' minutes; the lanes come from the main export again'); }
        if(changed) this.compose();
        if(this.readConfirmed()) changed = true;
      }
    }catch(e){ this.log('ingest error: ' + (e && e.message)); }
    this.reading = false;
    if(changed){
      /* The task export is handed back with the confirmations a narrow
         window has lost put back in, before anything reads it - the
         rollup, the board, the quad, the shift report and the cloud copy
         all take their rows from here, so none of them has to know. */
      const w = this.files.wh;
      if(this.augment && w && w.status === 'ok' && w.full){
        try{
          const out = this.augment(w.full);
          if(out && out !== w.full){ w.full = out; w.rows = out; w.rowCount = out.length - 1; }
        }catch(e){ this.log('tasks: could not put the missing confirmations back: ' + e.message); }
      }
      this.version++;
      this.derive();
      this.emit('change', this.version);
    }
    if(this.pending){ this.pending = false; setImmediate(() => this.refresh()); }
  }
  readOne(kind){
    const cur = this.main[kind] || this.files[kind];
    const loc = this.locate(kind);
    if(!loc){
      if(cur.status === 'not found') return false;
      this.setMain(kind, Object.assign(blank(), { status: 'not found', name: this.fileName(kind) }));
      return true;
    }
    const mtime = loc.st.mtimeMs, size = loc.st.size;
    if(cur.name === loc.name && cur.mtime === mtime && cur.size === size) return false;   // unchanged
    const rec = Object.assign(blank(), { name: loc.name, path: loc.path, mtime, size, readAt: Date.now() });
    if(size === 0){ rec.status = 'empty file'; this.setMain(kind, rec); return true; }
    let buf;
    try{ buf = fs.readFileSync(loc.path); }
    catch(e){
      // being written or locked: keep the last good read, try again on the next tick
      if(cur.status === 'ok'){ this.log(kind + ': ' + loc.name + ' locked, keeping last good read'); return false; }
      rec.status = 'unreadable'; rec.error = e.message; this.setMain(kind, rec); return true;
    }
    try{
      const rows = rowsFromBuffer(buf, loc.name);
      const cls = model.classifyHeader(rows);
      if(cls !== 'unknown' && cls !== kind){
        rec.status = 'wrong file';
        rec.error = 'this is the ' + label(cls) + ' export saved under the ' + label(kind) + ' name';
        rec.rows = null;
        this.log(kind + ': ' + rec.error + ' - board keeps the previous ' + label(kind) + ' data');
        // keep serving the previous good rows, report the problem
        if(cur.status === 'ok' && cur.rows){ rec.rows = cur.rows; rec.hIdx = cur.hIdx; rec.rowCount = cur.rowCount; rec.status = 'wrong file'; }
        this.setMain(kind, rec); return true;
      }
      const hIdx = kind === 'stage' ? model.headerIndex(rows, ['handling unit', 'storage bin'], 6)
                 : kind === 'orders' ? model.headerIndex(rows, ['consolidation', 'picking', 'document'], 8)
                 : model.headerIndex(rows, ['warehouse task'], 12);
      rec.rowCount = Math.max(0, rows.length - (hIdx >= 0 ? hIdx + 1 : 0));
      rec.rows = reduce(rows, KEEP[kind], hIdx);
      rec.hIdx = hIdx >= 0 ? 0 : -1;
      rec.status = 'ok';
      rec.full = rows;    // kept for CSV export and server side derivation
      this.log(kind + ': read ' + loc.name + ' (' + rec.rowCount + ' rows)');
    }catch(e){
      rec.status = 'parse failed'; rec.error = e.message;
      if(cur.status === 'ok' && cur.rows){ rec.rows = cur.rows; rec.full = cur.full; rec.rowCount = cur.rowCount; rec.hIdx = cur.hIdx; }
      this.log(kind + ': parse failed for ' + loc.name + ': ' + e.message);
    }
    this.setMain(kind, rec);
    return true;
  }
  setMain(kind, rec){ this.main[kind] = rec; this.files[kind] = rec; }
  /* The fast lane (server/fastlane.js) keeps the staging lanes and the
     orders fresh from a second SAP window, as plain text files beside the
     main exports. Read the same way, kept apart, and laid over the main
     files by compose(). While the fast loop is alive its rows always win:
     a file's time is when it was saved, not when SAP was asked, and the
     main export's snapshot is a good half minute older than its file - a
     newer-file-wins rule would flick totes off and back on, and log a clear
     that never happened. A fast file older than fast.maxAgeMin (3) is a
     loop that has stopped, and the main files speak for themselves. */
  fastName(kind){ const f = this.cfg.get().files || {}; return kind === 'stage' ? (f.stageFast || 'HU STAGING fast.txt') : (f.ordersFast || 'Orders fast.txt'); }
  readFast(kind){
    const name = this.fastName(kind);
    const p = path.join(this.reportDir, name);
    const cur = this.fast[kind];
    let st; try{ st = fs.statSync(p); }catch(e){ if(cur){ this.fast[kind] = null; return true; } return false; }
    if(!st.isFile() || !st.size) return false;
    if(cur && cur.mtime === st.mtimeMs && cur.size === st.size) return false;
    let rows;
    try{ rows = rowsFromBuffer(fs.readFileSync(p), name); }
    catch(e){ this.fast[kind] = Object.assign({}, cur || {}, { readError: e.message }); return false; }     // still being written: the next tick has it
    /* SAP's text save puts a title line above the header ("Handling units
       ..."), so the header is the first row where every one of these is a
       column of its own, not the first line that mentions one */
    const top = rows.slice(0, 4).map(r => (r || []).map(c => String(c == null ? '' : c)).join(' | ').slice(0, 300));
    const look = rows.slice(0, 12).map(r => (r || []).map(canonHead));     // only for finding the header
    const hIdx = headerRow(look, kind === 'stage' ? ['handling unit', 'storage bin', 'consolidation group'] : ['consolidation group', 'picking status'], 12);
    if(hIdx >= 0){ rows = rows.slice(); rows[hIdx] = look[hIdx]; }
    if(hIdx < 0){
      this.fastTop = Object.assign(this.fastTop || {}, { [kind]: top });
      if(!cur || cur.error !== 'no header') this.log('fast lane: ' + name + ' has no ' + (kind === 'stage' ? 'Handling Unit / Storage Bin' : 'order') + ' header; ignored');
      this.fast[kind] = { name, mtime: st.mtimeMs, size: st.size, rows: null, error: 'no header' };
      return !!(cur && cur.rows);
    }
    const full = rows.slice(hIdx);
    this.fastTop = Object.assign(this.fastTop || {}, { [kind]: top.slice(hIdx, hIdx + 1) });
    this.fast[kind] = { name, mtime: st.mtimeMs, size: st.size, rows: full, rowCount: full.length - 1, error: '' };
    return true;
  }
  /* what became of the fast files, for the Admin page and the cloud copy */
  fastDiag(){
    const out = {};
    for(const k of ['stage', 'orders']){
      const f = this.fast[k], used = !!(this.files[k] && this.files[k].fast) || (k === 'orders' && this.files.orders && this.files.orders.name === (f && f.name));
      out[k] = f ? { name: f.name, mtime: f.mtime, size: f.size, rows: f.rowCount == null ? null : f.rowCount, error: f.error || f.readError || '', live: !!this.fastLive(k), used,
                     top: (this.fastTop || {})[k] || [] } : { error: 'no file ' + this.fastName(k) + ' in ' + this.reportDir };
    }
    return out;
  }
  fastLive(kind){
    const f = this.fast[kind];
    if(!f || !f.rows) return null;
    const maxMin = +((this.cfg.get().pull || {}).fast || {}).maxAgeMin || 3;
    return Date.now() - f.mtime <= maxMin * 60000 ? f : null;
  }
  /* What everyone reads for the lanes and the orders: the main export, with
     the fast lane's rows put in wherever they are newer. The lanes the fast
     loop asks for (fast.bins, E* unless set) are taken from its file whole;
     every other bin - the pick faces, the induct, the problem solve lanes
     it does not ask for - still comes from the main export. The orders are
     the same report either way, so the fast one is used while it is alive. */
  compose(){
    const m = this.main.stage, fs_ = this.fastLive('stage');
    if(fs_ && m && m.status === 'ok' && m.full){
      const bins = ((this.cfg.get().pull || {}).fast || {}).bins || ['E*'];
      const merged = mergeStage(m.full, fs_.rows, bins);
      if(merged){
        this.files.stage = Object.assign({}, m, { full: merged, rows: reduce(merged, KEEP.stage, 0), hIdx: 0, rowCount: merged.length - 1,
          mtime: fs_.mtime, fast: { name: fs_.name, mtime: fs_.mtime, rows: fs_.rowCount, mainMtime: m.mtime } });
      } else this.files.stage = m;
    } else if(m) this.files.stage = m;
    const o = this.main.orders, fo = this.fastLive('orders');
    if(fo){
      this.files.orders = Object.assign(blank(), { status: 'ok', name: fo.name, path: path.join(this.reportDir, fo.name), mtime: fo.mtime, size: fo.size,
        rowCount: fo.rowCount, rows: reduce(fo.rows, KEEP.orders, 0), full: fo.rows, hIdx: 0, readAt: Date.now(), fast: { name: fo.name, mtime: fo.mtime } });
    } else if(o) this.files.orders = o;
  }
  /* The second task export: what was confirmed today, whatever day the task
     was created. It is not a file of its own to any reader. Its rows go into
     the memory of confirmations (tasks.js) and come out again through the
     same augment every read of the task export already goes through, so the
     board, the picker page, the shift report and the cloud copy see one task
     export with them in. True when it added something. */
  readConfirmed(){
    const name = (this.cfg.get().files || {}).whc || 'WHTask Confirmed.XLSX';
    const p = path.join(this.reportDir, name);
    let st; try{ st = fs.statSync(p); }catch(e){ return false; }
    const c = this.confirmed || (this.confirmed = { mtime: null, size: null, rows: 0, added: 0, at: null });
    if(c.mtime === st.mtimeMs && c.size === st.size) return false;
    c.mtime = st.mtimeMs; c.size = st.size; c.at = Date.now();
    if(!st.size || !this.observeConfirmed) return false;
    let rows;
    try{ rows = rowsFromBuffer(fs.readFileSync(p), name); }
    catch(e){ c.mtime = null; this.log('confirmed tasks: could not read ' + name + ' yet: ' + e.message); return false; }
    if(model.classifyHeader(rows) !== 'wh' && model.headerIndex(rows, ['warehouse task'], 12) < 0){ this.log('confirmed tasks: ' + name + ' is not a warehouse task export; ignored'); return false; }
    c.rows = Math.max(0, rows.length - 1);
    const grew = !!this.observeConfirmed(rows);
    this.log('confirmed tasks: read ' + name + ' (' + c.rows + ' rows)' + (grew ? ', some of them new to the task export' : ''));
    return grew;
  }
  derive(){
    const d = { at: Date.now(), lanes: null, orders: null, errors: {} };
    const s = this.files.stage;
    if(s.full){ try{ d.lanes = model.computeLanes(s.full); }catch(e){ d.errors.stage = e.message; } }
    const o = this.files.orders;
    if(o.full){ try{ d.orders = model.computeOrders(o.full); }catch(e){ d.errors.orders = e.message; } }
    this.derived = d;
  }
  /* What the board asks for. */
  payload(){
    const out = { v: this.version, serverNow: Date.now(), reportDir: this.reportDir, files: {} };
    for(const k of Object.keys(this.files)){
      const f = this.files[k];
      out.files[k] = { status: f.status, name: f.name, mtime: f.mtime, size: f.size, rows: f.rowCount, error: f.error || '', readAt: f.readAt,
                       fast: f.fast || undefined, data: f.rows || null };
    }
    return out;
  }
  diag(){
    const out = {};
    for(const k of Object.keys(this.files)){
      const f = this.files[k];
      out[k] = { status: f.status, name: f.name, mtime: f.mtime, size: f.size, rows: f.rowCount, error: f.error || '', readAt: f.readAt, fast: f.fast || undefined };
    }
    return out;
  }
  fullRows(kind){ const f = this.files[kind]; return f && f.full ? f.full : null; }
  newestMtime(){
    let m = 0;
    for(const k of Object.keys(this.files)){ const f = this.files[k]; if(f.status === 'ok' && f.mtime > m) m = f.mtime; }
    return m || null;
  }
}

/* The main HU export with the fast lane's bins swapped in. Columns are
   matched by header name, so the two files need not be laid out alike;
   null when the fast file lacks a column the lanes cannot do without. */
/* SAP's text save heads its columns with the short field labels the grid
   shows ("Stor. Bin", "Cons. Group"), where the Excel export spells them
   out. Every heading in a fast file is put into the Excel spelling before
   anything reads it, so the merge and the order parser see one language. */
const ALIASES = {
  'handling unit': ['hu', 'handling unit id', 'handling unit identification', 'hndlg unit', 'handling un.'],
  'storage bin': ['stor. bin', 'stor.bin', 'stor bin', 'bin', 'storage bin id', 'strg bin'],
  'consolidation group': ['cons. group', 'cons.group', 'cons group', 'cons. grp', 'cons.grp', 'consolidation grp', 'consol. group', 'consolid. group', 'cons. grp.'],
  'picking status': ['pick status', 'pick. status', 'pickg status', 'picking st.', 'picking stat.', 'pick. stat.', 'picking st'],
  'goods issue status': ['gi status', 'goods issue st.', 'goods iss. status', 'gds issue status', 'gi stat.'],
  'erp document': ['erp doc.', 'erp doc', 'erp docum.', 'erp document no.'],
  'actual pick date': ['act. pick date', 'actual pick dt', 'act. pick dt'],
  'sales order': ['sls order', 'sales ord.', 'sales doc.'],
  'changed by': ['chngd by', 'changed b.'], 'changed on': ['chngd on', 'changed o.'], 'changed at': ['chngd at', 'changed a.'],
  'created by': ['crtd by'], 'created on': ['crtd on'], 'created at': ['crtd at'],
  'packaging material': ['pack. material', 'packaging mat.', 'pack.mat.', 'pkg material'],
  /* as the host's SAP writes them (Dec 17 2026) */
  'handling unit type': ['hu type'], 'open hu wt': ['open wt'],
  'planned goods issue date': ['pl.gi date', 'pl. gi date'], 'manufacturing order': ['man. ord.'],
  'whse proc. type': ['whseprctpe'], 'sold-to': ['sold'], 'unit of measure': ['unit'],
  'item type': ['item type']
};
['picking'].forEach(a => ALIASES['picking status'].push(a));
['goods iss.', 'goods iss'].forEach(a => ALIASES['goods issue status'].push(a));
['pick dt.a.', 'pick dt.a'].forEach(a => ALIASES['actual pick date'].push(a));
['salesorder'].forEach(a => ALIASES['sales order'].push(a));
const CANON = {};
for(const k of Object.keys(ALIASES)){ CANON[k] = k; ALIASES[k].forEach(a => { CANON[a] = k; }); }
function canonHead(h){
  const t = String(h == null ? '' : h).trim().toLowerCase().replace(/\s+/g, ' ');
  return CANON[t] || CANON[t.replace(/\.$/, '')] || t;
}
function headerRow(rows, names, within){
  for(let i = 0; i < Math.min(rows.length, within); i++){
    const H = model.norm(rows[i] || []);
    if(names.every(n => H.some(h => h === n || h.indexOf(n) === 0))) return i;
  }
  return -1;
}
function binMatcher(bins){
  const parts = (bins || []).map(b => String(b).trim()).filter(Boolean)
    .map(b => b.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*'));
  return parts.length ? new RegExp('^(' + parts.join('|') + ')$', 'i') : null;
}
function mergeStage(mainRows, fastRows, bins){
  const re = binMatcher(bins);
  if(!re) return null;
  const hm = model.headerIndex(mainRows, ['handling unit', 'storage bin'], 8);
  if(hm < 0) return null;
  const HM = model.norm(mainRows[hm]), HF = (fastRows[0] || []).map(canonHead);
  const binM = HM.indexOf('storage bin'), binF = HF.indexOf('storage bin');
  const need = ['handling unit', 'storage bin', 'consolidation group'];
  if(binM < 0 || binF < 0 || need.some(n => HF.indexOf(n) < 0 && !HF.some(h => h.indexOf(n) === 0))) return null;
  /* for every main column, where the same heading sits in the fast file */
  /* exact headings only (the fast ones are in the Excel spelling already):
     a loose match put the handling unit into "Handling Unit Type" */
  const map = HM.map(h => h ? HF.indexOf(canonHead(h)) : -1);
  const out = [mainRows[hm]];
  for(let i = hm + 1; i < mainRows.length; i++){
    const r = mainRows[i] || [];
    if(re.test(String(r[binM] == null ? '' : r[binM]).trim())) continue;
    out.push(r);
  }
  for(let i = 1; i < fastRows.length; i++){
    const r = fastRows[i] || [];
    const bin = String(r[binF] == null ? '' : r[binF]).trim();
    if(!bin || !re.test(bin)) continue;    // a total line, a blank, or a bin it was not asked for
    out.push(map.map(j => (j >= 0 && r[j] != null ? r[j] : '')));
  }
  return out;
}

function blank(){ return { status: 'not read', name: '', path: '', mtime: null, size: null, rowCount: null, rows: null, full: null, hIdx: -1, error: '', readAt: null }; }
function label(k){ return k === 'stage' ? 'HU staging' : k === 'orders' ? 'order' : k === 'wh' ? 'warehouse task' : k; }

module.exports = { Ingest, mergeStage, binMatcher, canonHead };
