'use strict';
/* Receiving: the inbound trucks, the doors they go to, and how long it takes
   from a trailer arriving to its stock being put away (14 Dec 2026).

   The first version is not tied into SAP. Its trucks come from two places:

   - the truck schedule workbook receiving already keeps (a sheet a month:
     appointment, carrier, ship from, trailer, live/drop, then the dates it
     arrived, was received and was put away), imported as it is;
   - taps on the page: a truck checked in, sent to a door, unloading,
     received, put away. Each tap saves the real time, which the workbook
     has not had since about June (it holds dates only).

   A tap always wins over the workbook: importing the workbook again fills in
   and adds, but never overwrites a step somebody tapped.

   Days, not hours, for the targets: most of the history is dates only, so
   "within 2 days" is counted in calendar days, the way the workbook's own
   ARRIVE / PUTAWAY columns were. Hours are shown where both ends were tapped. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const model = require('./model');
const { SapInbound } = require('./inbound');

const DAY = 86400000;
const STEPS = ['arrived', 'door', 'unload', 'received', 'putaway'];
const STEP_LABEL = { arrived: 'Checked in', door: 'At door', unload: 'Unloading', received: 'Received', putaway: 'Put away' };
const DOORS = 9;
const DEFAULT_AREAS = [{ id: 'unload', name: 'Unloading' }, { id: 'putaway', name: 'Put away' }, { id: 'replen', name: 'Replen' }, { id: 'clerical', name: 'Clerical', jobs: true }];
/* Clerical is one column, not one per desk: each person in it carries the
   job they are on. The list starts with these and grows as people type new
   ones in. */
const DEFAULT_JOBS = ['Receiving clerk', 'Inventory control', 'Cycle counts', 'Returns'];
/* a board saved before Clerical existed gets it once; removed after that, it stays removed */
const clericalIn = (areas, L) => L.clericalOk || areas.some(a => a.jobs) ? areas : areas.concat(DEFAULT_AREAS.filter(a => a.jobs));
const usualOf = v => typeof v === 'string' ? { area: v, job: '' } : (v || {});
const STALE_DAYS = 30;

/* The targets, best guesses from Jan-Dec 2026 (Sep-Dec in brackets), set
   with Andrew on 14 Dec 2026. Each is a share of trucks in the window, or
   a count right now, with the side that is good. */
const TARGETS = [
  { key: 'fastPut',  label: 'Air & live loads put away by the next day', target: 90, unit: '%' },
  { key: 'dropRec',  label: 'Drop containers received within 1 day of arriving', target: 75, unit: '%' },
  { key: 'd2s',      label: 'Arrival to put away within 2 days', target: 75, stretch: 85, unit: '%' },
  { key: 'onDay',    label: 'Trucks arriving on their appointment day', target: 90, unit: '%' },
  { key: 'waiting',  label: 'Loads not put away 2+ days after arriving', target: 2, unit: 'now', lowerBetter: true }
];

const s = v => String(v == null ? '' : v).trim();
const day0 = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
/* calendar days between two moments, the way the workbook counts */
const calDays = (a, b) => Math.round((day0(b) - day0(a)) / DAY);

/* ---- reading the workbook ---- */

/* A date cell: an Excel serial (with a time when it has a fraction), or
   text such as 12/1/1026 (a typo for 2026, more than once) or
   "1/23/26  4:00PM". Returns { at, dayOnly } or null. */
function when(v){
  const t = s(v);
  if(!t) return null;
  if(/^\d{5}(\.\d+)?$/.test(t)){
    const f = parseFloat(t), whole = Math.floor(f), frac = f - whole;
    const u = new Date(Date.UTC(1899, 11, 30) + whole * DAY);
    const d = new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate());
    const ms = Math.round(frac * 1440) * 60000;
    return { at: d.getTime() + ms, dayOnly: ms === 0 };
  }
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2}):(\d{2})\s*(AM|PM)?)?/i.exec(t);
  if(!m) return null;
  let y = +m[3];
  if(y < 100) y += 2000;
  else if(y >= 1000 && y < 1100) y += 1000;          // 1026 for 2026
  const d = new Date(y, +m[1] - 1, +m[2]);
  if(isNaN(d) || y < 2000 || y > 2100) return null;
  if(m[4]){
    let h = +m[4]; const pm = /pm/i.test(m[6] || '');
    if(m[6]){ if(pm && h < 12) h += 12; if(!pm && h === 12) h = 0; }
    return { at: d.getTime() + (h * 60 + +m[5]) * 60000, dayOnly: false };
  }
  return { at: d.getTime(), dayOnly: true };
}
/* a time-of-day cell: a fraction of a day, or 10:00 / 4:00 PM */
function timeOf(v){
  const t = s(v);
  if(!t) return null;
  if(/^0?\.\d+$|^0$/.test(t)) return Math.round(parseFloat(t) * 1440) * 60000;
  const ms = model.parseExcelTime(t);
  return ms || null;
}

const CARRIERS = { CPG: 'CPG', AIR: 'Air', CHROBINSON: 'C.H. Robinson', SEAPORT: 'Seaport', TOPOCEAN: 'TOP Ocean', UCW: 'UCW' };
function carrierName(v){
  const t = s(v), k = t.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return CARRIERS[k] || t;
}
function modeOf(v){
  const t = s(v).toUpperCase();
  if(/LIVE/.test(t)) return 'LIVE';
  if(/DROP/.test(t)) return 'DROP';
  if(/AIR/.test(t)) return 'AIR';
  return '';
}
function placeName(v){
  const t = s(v);
  /* VEGA and Vega, HAL and HAL: one spelling each */
  return t.length <= 4 ? t.toUpperCase() : t.replace(/\b([A-Z])([A-Z]+)\b/g, (x, a, b) => a + b.toLowerCase());
}
const keyOf = (ref, apptAt) => s(ref).toUpperCase().replace(/\s+/g, '') + '|' + model.dayKey(new Date(apptAt));

/* One sheet's rows -> trucks. The header row is found by its first cell
   (APP'T DATE, or Date on the December sheet); the computed columns at the
   end (ARRIVE / RECEIVE ...) are left alone, they are worked out here. */
function fromRows(sheet, rows){
  const out = [];
  let H = null, c = null;
  for(const r of rows){
    const first = s(r && r[0]).toUpperCase().replace(/[’`]/g, "'");
    if(first === "APP'T DATE" || first === 'APPT DATE' || first === 'DATE'){
      H = r.map(x => s(x).toUpperCase());
      const f = (...names) => { for(const n of names){ const i = H.findIndex(h => h.indexOf(n) === 0); if(i >= 0) return i; } return -1; };
      c = { date: 0, time: f("APP'T TIME", 'APPT TIME', 'TIME'), carrier: f('CARRIER'), from: f('SHIP FROM'), ref: f('TRAILER'),
            mode: f('LIVE'), status: f('STATUS'), arrived: f('ARRIVAL'), received: f('RECEIVE DATE'), putaway: f('PUTAWAY DATE'),
            ver1: f('VERIFICATION 1'), ver2: f('VERIFICATION 2'), poOff: f('PO REMOVAL') };
      continue;
    }
    if(!c) continue;
    const d = when(r[c.date]);
    if(!d) continue;
    const tm = c.time >= 0 ? timeOf(r[c.time]) : null;
    const apptAt = day0(d.at) + (tm || 0);
    const ref = c.ref >= 0 ? s(r[c.ref]) : '';
    const carrier = c.carrier >= 0 ? carrierName(r[c.carrier]) : '';
    if(!ref && !carrier) continue;
    const status = c.status >= 0 ? s(r[c.status]) : '';
    const ev = {};
    for(const k of ['arrived', 'received', 'putaway']){
      const w = c[k] >= 0 ? when(r[c[k]]) : null;
      if(w) ev[k] = { at: w.at, dayOnly: w.dayOnly, src: 'sheet' };
    }
    const extra = {};
    for(const k of ['ver1', 'ver2', 'poOff']){ const w = c[k] >= 0 ? when(r[c[k]]) : null; if(w) extra[k] = w.at; }
    out.push({
      key: keyOf(ref || carrier, apptAt), apptAt, apptTime: tm != null, carrier, from: c.from >= 0 ? placeName(r[c.from]) : '',
      ref, mode: c.mode >= 0 ? modeOf(r[c.mode]) : '', sheetStatus: status,
      moved: /moved|resched|cancel/i.test(status), ev, extra, sheet
    });
  }
  return out;
}

/* ---- where a truck is ---- */
function stageOf(t, now){
  const e = t.ev || {};
  if(e.putaway) return 'done';
  /* a workbook row that was never finished (no put away date, months on):
     an old record, not a trailer still in the yard */
  const last = e.received || e.unload || e.door || e.arrived;
  if(last && last.src === 'sheet' && calDays(last.at, now) > STALE_DAYS) return 'unclosed';
  if(e.received) return 'received';
  if(e.unload) return 'unloading';
  if(e.door) return 'atdoor';
  if(e.arrived) return 'yard';
  if(t.moved) return 'moved';
  if(now > day0(t.apptAt) + DAY) return calDays(t.apptAt, now) <= 14 ? 'noshow' : 'nodata';
  return 'scheduled';
}
/* behind its appointment: not checked in two hours after it was due */
const isLate = (t, now) => stageOf(t, now) === 'scheduled' && t.apptTime && now > t.apptAt + 2 * 3600000;

class Receiving {
  constructor(dir, log){
    this.dir = dir;
    this.file = path.join(dir, 'trucks.json');
    this.log = log || (() => {});
    this.data = { trucks: [], doors: null, imports: [] };
    try{ fs.mkdirSync(dir, { recursive: true }); }catch(e){}
    try{ const t = fs.readFileSync(this.file, 'utf8'); this.data = Object.assign(this.data, JSON.parse(t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t)); }catch(e){}
    if(!Array.isArray(this.data.doors) || !this.data.doors.length) this.data.doors = Array.from({ length: DOORS }, (x, i) => 'Door ' + (i + 1));
    this.sapFile = path.join(dir, 'sap.json');
    let sd = null;
    try{ sd = JSON.parse(fs.readFileSync(this.sapFile, 'utf8')); }catch(e){}
    this.sap = new SapInbound(sd);
    this.version = 0;
  }
  /* a workbook that is a SAP export (PRDI deliveries or item lines), or
     null when it is not one and should go to importSheets */
  importSap(sheets, name, by){
    const rec = this.sap.importSheets(sheets, name, by);
    if(!rec) return null;
    /* reasons for stock that has left the dock go after two weeks */
    if(rec.dock != null && this.data.dockNotes){
      const keep = this.sap.dockKeys(), old = Date.now() - 14 * DAY;
      for(const k of Object.keys(this.data.dockNotes)) if(!keep.has(k) && this.data.dockNotes[k].at < old) delete this.data.dockNotes[k];
      this.save();
    }
    const tmp = this.sapFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.sap.d));
    fs.renameSync(tmp, this.sapFile);
    this.version++;
    this.log('[receiving] SAP ' + rec.kind.join(' + ') + ' from ' + rec.name);
    return rec;
  }
  /* a reason (and note) on a row of stock sitting on the dock; empty clears it */
  setDockNote(key, reason, note, by){
    key = s(key);
    if(!this.sap.dockKeys().has(key)) throw new Error('that stock is no longer on the dock');
    this.data.dockNotes = this.data.dockNotes || {};
    reason = s(reason); note = s(note).slice(0, 300);
    if(reason && this.sap.dockView(Date.now()).reasons.indexOf(reason) < 0) throw new Error('no such reason');
    if(!reason && !note) delete this.data.dockNotes[key];
    else this.data.dockNotes[key] = { reason, note, by: s(by), at: Date.now() };
    this.save();
    return { ok: true };
  }
  /* the SAP deliveries a truck links to, by its trailer/reference */
  sapFor(t, now){
    return this.sap.forRef(t.ref).slice(0, 30).map(d => this.sap.brief(d, now));
  }
  sapDelivery(doc, now){
    const d = this.sap.d.deliveries.find(x => x.doc === String(doc));
    if(!d) return null;
    const trucks = this.data.trucks.filter(t => this.sap.forRef(t.ref).indexOf(d) >= 0).map(t => ({ id: t.id, ref: t.ref, carrier: t.carrier, apptAt: t.apptAt }));
    return Object.assign(this.sap.brief(d, now), { sapDoor: d.sapDoor, gr: d.gr, pa: d.pa, unload: d.unload, transit: d.transit, changed: d.changed,
      items: this.sap.detail(d.doc), trucks });
  }
  save(){
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
    this.version++;
  }
  byId(id){ return this.data.trucks.find(t => t.id === id) || null; }

  /* the workbook, every sheet: new trucks added, the workbook's own dates
     filled in where nobody tapped, and nothing tapped ever overwritten */
  importSheets(sheets, name, by){
    const found = [];
    for(const sh of sheets) found.push(...fromRows(sh.name, sh.rows));
    const idx = new Map(this.data.trucks.map(t => [t.key, t]));
    let added = 0, updated = 0, same = 0;
    const seen = new Set();
    for(const f of found){
      if(seen.has(f.key)) continue;              // the Backlog Tracker repeats January
      seen.add(f.key);
      const t = idx.get(f.key);
      if(!t){
        this.data.trucks.push(Object.assign({ id: crypto.randomBytes(6).toString('hex'), src: 'sheet', door: '', notes: '', log: [] }, f));
        added++;
        continue;
      }
      let changed = false;
      for(const k of ['carrier', 'from', 'ref', 'mode', 'sheetStatus', 'moved', 'apptTime']){
        if(t.src === 'sheet' && JSON.stringify(t[k]) !== JSON.stringify(f[k])){ t[k] = f[k]; changed = true; }
      }
      t.ev = t.ev || {};
      for(const k in f.ev){
        const mine = t.ev[k];
        if(mine && mine.src !== 'sheet') continue;
        if(!mine || mine.at !== f.ev[k].at || mine.dayOnly !== f.ev[k].dayOnly){ t.ev[k] = f.ev[k]; changed = true; }
      }
      t.extra = f.extra;
      if(changed) updated++; else same++;
    }
    const rec = { at: Date.now(), name: String(name || 'workbook'), by: String(by || ''), rows: found.length, added, updated, same,
                  sheets: sheets.map(x => x.name) };
    this.data.imports = [rec].concat(this.data.imports || []).slice(0, 20);
    this.save();
    this.log('[receiving] imported ' + rec.name + ': ' + added + ' new, ' + updated + ' updated');
    return rec;
  }

  /* a truck made or changed on the page */
  upsert(v, by){
    const now = Date.now();
    let t = v.id ? this.byId(v.id) : null;
    if(v.id && !t) throw new Error('no such truck');
    if(v.remove){
      if(!t) throw new Error('no such truck');
      this.data.trucks = this.data.trucks.filter(x => x !== t);
      this.save();
      return { removed: true };
    }
    const apptAt = v.apptAt != null ? +v.apptAt : (t ? t.apptAt : NaN);
    if(!isFinite(apptAt)) throw new Error('an appointment date is needed');
    if(!t){
      t = { id: crypto.randomBytes(6).toString('hex'), src: 'app', ev: {}, extra: {}, log: [], door: '', notes: '', sheetStatus: '', moved: false, apptTime: true };
      this.data.trucks.push(t);
      t.log.push({ at: now, by: s(by), what: 'added' });
    } else t.log.push({ at: now, by: s(by), what: 'edited' });
    t.apptAt = apptAt;
    if(v.apptTime != null) t.apptTime = !!v.apptTime;
    for(const k of ['carrier', 'from', 'ref', 'notes', 'pallets', 'po']) if(v[k] != null) t[k] = s(v[k]).slice(0, k === 'notes' ? 2000 : 80);
    if(v.carrier != null) t.carrier = carrierName(v.carrier);
    if(v.from != null) t.from = placeName(v.from);
    if(v.mode != null) t.mode = modeOf(v.mode);
    if(v.door != null) t.door = this.data.doors.indexOf(s(v.door)) >= 0 ? s(v.door) : '';
    if(v.moved != null) t.moved = !!v.moved;
    t.key = keyOf(t.ref || t.carrier || t.id, t.apptAt);
    /* a truck typed on the page is the page's from then on */
    if(t.src === 'sheet') t.src = 'sheet+app';
    this.save();
    return { truck: this.view(t, now) };
  }

  /* one step: stamped now (or at the time given), or taken back */
  step(id, step, opts){
    const o = opts || {};
    const t = this.byId(id);
    if(!t) throw new Error('no such truck');
    if(STEPS.indexOf(step) < 0) throw new Error('no such step');
    t.ev = t.ev || {};
    const now = Date.now();
    if(o.undo){
      delete t.ev[step];
      /* back off the door: the door is free again and any call to the gate is withdrawn */
      if(step === 'door'){ t.door = ''; for(const c of this.data.calls || []) if(c.truck === t.id && !c.ack) c.ack = { at: now, by: s(o.by), withdrawn: true }; }
      t.log.push({ at: now, by: s(o.by), what: 'took back ' + STEP_LABEL[step] });
    } else {
      const at = o.at != null && isFinite(+o.at) ? Math.min(+o.at, now) : now;
      t.ev[step] = { at, dayOnly: false, src: 'app', by: s(o.by) };
      if(step === 'door' || o.door){
        const d = s(o.door);
        if(d && this.data.doors.indexOf(d) < 0) throw new Error('no such door');
        if(d) t.door = d;
      }
      t.log.push({ at: now, by: s(o.by), what: STEP_LABEL[step] + (t.door && step === 'door' ? ' (' + t.door + ')' : '') });
      /* sent to a door: the gate gets a call to tell the driver, until somebody there says the driver was told */
      if(step === 'door' && t.door){
        this.data.calls = (this.data.calls || []).filter(c => c.ack ? now - c.at < 2 * DAY : now - c.at < 7 * DAY);
        for(const c of this.data.calls) if(c.truck === t.id && !c.ack) c.ack = { at: now, by: s(o.by), withdrawn: true };
        this.data.calls.push({ id: crypto.randomBytes(5).toString('hex'), truck: t.id, ref: t.ref || '', carrier: t.carrier || '', door: t.door, at: now, by: s(o.by), ack: null });
      }
    }
    if(t.log.length > 60) t.log = t.log.slice(-60);
    this.save();
    return { truck: this.view(t, now) };
  }

  /* the gate says the driver was told where to go */
  ackCall(id, by){
    const c = (this.data.calls || []).find(x => x.id === s(id));
    if(!c) throw new Error('no such call');
    if(!c.ack){ c.ack = { at: Date.now(), by: s(by) }; this.save(); }
    return { ok: true };
  }
  /* calls to the gate: those waiting, then the last few told today */
  callsView(now){
    const all = (this.data.calls || []).slice().sort((a, b) => b.at - a.at);
    const open = all.filter(c => !c.ack).map(c => Object.assign({}, c, { mins: Math.floor((now - c.at) / 60000) }));
    const told = all.filter(c => c.ack && !c.ack.withdrawn && calDays(c.at, now) === 0).slice(0, 8);
    return { open, told };
  }
  /* The crew board (14 Dec 2026): who is working which inbound area today.
     The list of people and the areas stay from day to day. Who is where is
     for one day only, so everybody starts the morning back on the list. */
  laborView(now){
    const L = this.data.labor || {};
    const today = model.dayKey(new Date(now || Date.now()));
    const areas = clericalIn(L.areas && L.areas.length ? L.areas : DEFAULT_AREAS, L);
    const jobs = L.jobs || DEFAULT_JOBS;
    const people = (L.people || []).map(p => {
      const a = (L.assign || {})[p.id];
      const on = !!(a && a.day === today && areas.some(x => x.id === a.area));
      return { id: p.id, name: p.name, sap: p.sap || '', shift: p.shift || '', role: p.role || '', area: on ? a.area : '', job: on ? a.job || '' : '', since: on ? a.at : null, by: on ? a.by || '' : '' };
    }).sort((x, y) => x.name.localeCompare(y.name));
    /* each shift's usual crew: who goes where, saved once and put back on
       with one tap at the start of the shift */
    const usual = {};
    Object.keys(L.usual || {}).forEach(sh => {
      const u = L.usual[sh], ids = new Set(people.map(p => p.id));
      const n = Object.keys(u.map || {}).filter(id => ids.has(id) && areas.some(a => a.id === usualOf(u.map[id]).area)).length;
      usual[sh] = { n, at: u.at, by: u.by || '' };
    });
    return { areas, people, usual, jobs };
  }
  labor(op, v, by){
    const L = this.data.labor = this.data.labor || {};
    L.people = L.people || []; L.assign = L.assign || {};
    if(!L.areas || !L.areas.length) L.areas = DEFAULT_AREAS.map(a => Object.assign({}, a));
    if(!L.jobs) L.jobs = DEFAULT_JOBS.slice();
    if(!L.clericalOk){ L.areas = clericalIn(L.areas, L).map(a => Object.assign({}, a)); L.clericalOk = true; }
    const now = Date.now(), newId = () => crypto.randomBytes(4).toString('hex');
    const name = s(v.name).replace(/\s+/g, ' ').slice(0, 40);
    if(op === 'addPerson'){
      if(!name) throw new Error('type a name');
      if(L.people.length >= 200) throw new Error('the list is full (200 people)');
      if(L.people.some(p => p.name.toLowerCase() === name.toLowerCase())) throw new Error(name + ' is already on the list');
      L.people.push({ id: newId(), name, sap: s(v.sap).toUpperCase().slice(0, 20), shift: s(v.shift).slice(0, 20), role: s(v.role).slice(0, 30) });
    }else if(op === 'removePerson'){
      const id = s(v.id);
      if(!L.people.some(p => p.id === id)) throw new Error('that person is not on the list');
      L.people = L.people.filter(p => p.id !== id); delete L.assign[id];
    }else if(op === 'addArea'){
      if(!name) throw new Error('type a name for the area');
      if(L.areas.length >= 12) throw new Error('twelve areas is the most');
      if(L.areas.some(a => a.name.toLowerCase() === name.toLowerCase())) throw new Error('there is already an area called ' + name);
      L.areas.push(v.jobs ? { id: newId(), name, jobs: true } : { id: newId(), name });
    }else if(op === 'removeArea'){
      const id = s(v.id);
      if(!L.areas.some(a => a.id === id)) throw new Error('no such area');
      if(L.areas.length <= 1) throw new Error('keep at least one area');
      L.areas = L.areas.filter(a => a.id !== id);
    }else if(op === 'assign'){
      const id = s(v.id), area = s(v.area);
      if(!L.people.some(p => p.id === id)) throw new Error('that person is not on the list');
      if(area && !L.areas.some(a => a.id === area)) throw new Error('no such area');
      const ar = L.areas.find(a => a.id === area), job = ar && ar.jobs ? s(v.job).replace(/\s+/g, ' ').slice(0, 30) : '';
      if(ar && ar.jobs && !job) throw new Error('say which job');
      if(job && !L.jobs.some(j => j.toLowerCase() === job.toLowerCase())) L.jobs = L.jobs.concat(job).slice(-20);
      if(!area) delete L.assign[id];
      else L.assign[id] = { area, job, day: model.dayKey(new Date(now)), at: now, by: s(by) };
    }else if(op === 'removeJob'){
      L.jobs = L.jobs.filter(j => j !== s(v.job));
    }else if(op === 'saveUsual'){
      /* what the board shows now, for the people on that shift, becomes its usual */
      const sh = s(v.shift).slice(0, 20); if(!sh) throw new Error('pick a shift first');
      const today = model.dayKey(new Date(now)), map = {};
      L.people.filter(p => sh === 'all' || p.shift === sh).forEach(p => {
        const a = L.assign[p.id]; if(a && a.day === today && L.areas.some(x => x.id === a.area)) map[p.id] = a.job ? { area: a.area, job: a.job } : a.area;
      });
      if(!Object.keys(map).length) throw new Error('nobody on ' + (sh === 'all' ? 'the board' : sh + ' shift') + ' has a job yet; put them where they usually go first');
      L.usual = L.usual || {}; L.usual[sh] = { map, at: now, by: s(by) };
    }else if(op === 'useUsual'){
      /* puts that shift's usual crew on for today; anyone already moved today stays where they are */
      const sh = s(v.shift), u = (L.usual || {})[sh];
      if(!u) throw new Error('no usual crew saved for ' + sh + ' shift');
      const today = model.dayKey(new Date(now));
      let n = 0;
      Object.keys(u.map).forEach(id => {
        const m = usualOf(u.map[id]);
        if(!L.people.some(p => p.id === id) || !L.areas.some(a => a.id === m.area)) return;
        const cur = L.assign[id]; if(cur && cur.day === today) return;
        L.assign[id] = { area: m.area, job: m.job || '', day: today, at: now, by: s(by) }; n++;
      });
      this.save();
      return { labor: this.laborView(now), placed: n };
    }else if(op === 'forgetUsual'){
      if(L.usual) delete L.usual[s(v.shift)];
    }else throw new Error('unknown change');
    this.save();
    return { labor: this.laborView(now) };
  }
  setDoors(names){
    const list = (names || []).map(s).filter(Boolean).slice(0, 40);
    if(!list.length) throw new Error('at least one door');
    this.data.doors = list;
    this.save();
    return { doors: list };
  }

  view(t, now){
    const e = t.ev || {};
    const st = stageOf(t, now);
    const since = e.putaway ? null : (e.received || e.unload || e.door || e.arrived);
    const ev = {};
    for(const k of STEPS) if(e[k]) ev[k] = { at: e[k].at, dayOnly: !!e[k].dayOnly, by: e[k].by || '' };
    return {
      id: t.id, apptAt: t.apptAt, apptTime: !!t.apptTime, carrier: t.carrier || '', from: t.from || '', ref: t.ref || '',
      mode: t.mode || '', door: t.door || '', notes: t.notes || '', pallets: t.pallets || '', po: t.po || '',
      sheetStatus: t.sheetStatus || '', src: t.src, stage: st, late: isLate(t, now),
      /* how long it has sat in its current state, in calendar days */
      waitDays: since && st !== 'done' ? calDays(since.at, now) : null,
      sap: this.sapFor(t, now),
      ev, log: (t.log || []).slice(-12)
    };
  }

  /* the KPIs over trucks whose appointment falls in the window */
  kpis(now, days){
    const from = day0(now) - (days - 1) * DAY, to = day0(now) + DAY;
    const inWin = this.data.trucks.filter(t => t.apptAt >= from && t.apptAt < to);
    const fast = t => (t.carrier || '').toUpperCase() === 'AIR' || t.mode === 'LIVE' || t.mode === 'AIR';
    const share = (list, ok) => { const n = list.length; const g = list.filter(ok).length; return { n, good: g, pct: n ? Math.round(g / n * 100) : null }; };
    const arrPut = inWin.filter(t => t.ev && t.ev.arrived && t.ev.putaway);
    const r = {};
    r.fastPut = share(arrPut.filter(fast), t => calDays(t.ev.arrived.at, t.ev.putaway.at) <= 1);
    r.dropRec = share(inWin.filter(t => !fast(t) && t.ev && t.ev.arrived && t.ev.received), t => calDays(t.ev.arrived.at, t.ev.received.at) <= 1);
    r.d2s = share(arrPut, t => calDays(t.ev.arrived.at, t.ev.putaway.at) <= 2);
    r.onDay = share(inWin.filter(t => t.ev && t.ev.arrived), t => calDays(t.apptAt, t.ev.arrived.at) === 0);
    const waiting = this.data.trucks.filter(t => { const st = stageOf(t, now); return (st === 'yard' || st === 'atdoor' || st === 'unloading' || st === 'received') && t.ev.arrived && calDays(t.ev.arrived.at, now) > 2; });
    r.waiting = { n: waiting.length, value: waiting.length };
    const med = a => { if(!a.length) return null; const x = a.slice().sort((p, q) => p - q), m = x.length >> 1; return x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2; };
    /* hours, only where both ends were tapped (the workbook has no times) */
    const hrs = arrPut.filter(t => !t.ev.arrived.dayOnly && !t.ev.putaway.dayOnly).map(t => (t.ev.putaway.at - t.ev.arrived.at) / 3600000);
    const list = TARGETS.map(T => {
      const v = r[T.key];
      const value = T.unit === '%' ? v.pct : v.value;
      const ok = value == null ? null : T.lowerBetter ? value <= T.target : value >= T.target;
      return Object.assign({}, T, { value, n: v.n, good: v.good, ok });
    });
    /* by carrier: how many, and how long arrival to put away takes */
    const byC = {};
    for(const t of inWin){
      const c = byC[t.carrier || '(none)'] = byC[t.carrier || '(none)'] || { carrier: t.carrier || '(none)', trucks: 0, d: [], ok: 0, live: 0, drop: 0 };
      c.trucks++;
      if(t.mode === 'LIVE') c.live++; else if(t.mode === 'DROP') c.drop++;
      if(t.ev && t.ev.arrived && t.ev.putaway){ const d = calDays(t.ev.arrived.at, t.ev.putaway.at); if(d >= 0 && d < 90){ c.d.push(d); if(d <= 2) c.ok++; } }
    }
    const carriers = Object.values(byC).map(c => ({ carrier: c.carrier, trucks: c.trucks, live: c.live, drop: c.drop, measured: c.d.length,
      medianDays: med(c.d), pct2d: c.d.length ? Math.round(c.ok / c.d.length * 100) : null })).sort((a, b) => b.trucks - a.trucks);
    return { days, from, list, carriers, trucks: inWin.length, medianHours: med(hrs), tappedTrucks: hrs.length };
  }

  /* month by month, the share put away within 2 days of arriving */
  monthly(now){
    const m = {};
    for(const t of this.data.trucks){
      if(!(t.ev && t.ev.arrived && t.ev.putaway)) continue;
      const d = calDays(t.ev.arrived.at, t.ev.putaway.at);
      if(d < 0 || d > 90) continue;
      const k = model.dayKey(new Date(t.apptAt)).slice(0, 7);
      const x = m[k] = m[k] || { month: k, n: 0, ok: 0, trucks: 0 };
      x.n++; if(d <= 2) x.ok++;
    }
    for(const t of this.data.trucks){ const k = model.dayKey(new Date(t.apptAt)).slice(0, 7); if(m[k]) m[k].trucks++; }
    const cut = model.dayKey(new Date(now - 366 * DAY)).slice(0, 7);
    return Object.values(m).filter(x => x.month >= cut).sort((a, b) => a.month < b.month ? -1 : 1)
      .map(x => ({ month: x.month, measured: x.n, trucks: x.trucks, pct2d: Math.round(x.ok / x.n * 100) }));
  }

  build(opts){
    const o = opts || {};
    const now = o.now || Date.now();
    const dayKey = /^\d{4}-\d{2}-\d{2}$/.test(o.day || '') ? o.day : model.dayKey(new Date(now));
    const p = dayKey.split('-').map(Number);
    const d0 = new Date(p[0], p[1] - 1, p[2]).getTime(), d1 = d0 + DAY;
    const touched = (t, a, b) => STEPS.some(k => t.ev && t.ev[k] && !t.ev[k].dayOnly && t.ev[k].at >= a && t.ev[k].at < b);
    const all = this.data.trucks;
    const day = all.filter(t => (t.apptAt >= d0 && t.apptAt < d1) || touched(t, d0, d1))
      .sort((a, b) => a.apptAt - b.apptAt).map(t => this.view(t, now));
    /* today's trucks always, for the dock board, whichever day the schedule shows */
    const t0 = day0(now);
    const todays = dayKey === model.dayKey(new Date(now)) ? null : all.filter(t => (t.apptAt >= t0 && t.apptAt < t0 + DAY) || touched(t, t0, t0 + DAY))
      .sort((a, b) => a.apptAt - b.apptAt).map(t => this.view(t, now));
    const open = all.map(t => this.view(t, now)).filter(t => t.stage === 'yard' || t.stage === 'atdoor' || t.stage === 'unloading' || t.stage === 'received');
    const yard = open.filter(t => t.stage !== 'received').sort((a, b) => (a.ev.arrived ? a.ev.arrived.at : a.apptAt) - (b.ev.arrived ? b.ev.arrived.at : b.apptAt));
    const putaway = open.filter(t => t.stage === 'received').sort((a, b) => a.ev.received.at - b.ev.received.at);
    /* the next week at a glance */
    const week = [];
    const today0 = day0(now);
    for(let i = 0; i < 7; i++){
      const a = today0 + i * DAY, b = a + DAY;
      const list = all.filter(t => t.apptAt >= a && t.apptAt < b && !t.moved);
      week.push({ day: model.dayKey(new Date(a)), trucks: list.length, live: list.filter(t => t.mode === 'LIVE').length, drop: list.filter(t => t.mode === 'DROP').length });
    }
    const kpiDays = Math.max(7, Math.min(366, parseInt(o.kpiDays, 10) || 30));
    return {
      now, day: dayKey, today: model.dayKey(new Date(now)), doors: this.data.doors, steps: STEPS, stepLabels: STEP_LABEL,
      trucks: day, todays, yard, putaway, week, kpi: this.kpis(now, kpiDays), monthly: this.monthly(now),
      imports: (this.data.imports || []).slice(0, 3), total: all.length,
      unclosed: all.filter(t => stageOf(t, now) === 'unclosed').length,
      carriers: Array.from(new Set(all.map(t => t.carrier).filter(Boolean))).sort(),
      places: Array.from(new Set(all.map(t => t.from).filter(Boolean))).sort(),
      sap: this.sapSummary(now),
      calls: this.callsView(now),
      labor: this.laborView(now),
      dock: (this.sap.d.dock || []).length || this.sap.d.asOf.stock ? this.sap.dockView(now, this.data.dockNotes) : null
    };
  }
  sapSummary(now){
    /* which truck each linked delivery belongs to, newest appointment first */
    const byDoc = new Map();
    for(const t of this.data.trucks.slice().sort((a, b) => b.apptAt - a.apptAt)){
      for(const d of this.sap.forRef(t.ref)) if(!byDoc.has(d.doc)) byDoc.set(d.doc, { id: t.id, ref: t.ref, carrier: t.carrier || '', apptAt: t.apptAt });
    }
    return this.sap.summary(now, d => byDoc.get(d.doc) || null);
  }
}

/* Putaway out of the warehouse task export the board already pulls
   (Activity PTWY and DPUT): confirmed today, by whom, and how many are
   still open. Real SAP data, nothing new pulled. */
function putawayToday(rows, todayKey){
  if(!rows || !rows.length) return null;
  const hIdx = model.headerIndex(rows, ['warehouse task'], 12);
  if(hIdx < 0) return null;
  const find = model.makeFinder(model.norm(rows[hIdx]));
  const c = { act: find('activity'), stat: find('warehouse task status'), who: find('confirmed by'), date: find('confirmation date'), time: find('confirmation time') };
  if(c.act < 0) return null;
  const derived = c.stat < 0 && c.date >= 0;
  const people = {}, hours = {};
  let done = 0, open = 0;
  for(let i = hIdx + 1; i < rows.length; i++){
    const r = rows[i] || [];
    const act = s(r[c.act]).toUpperCase();
    if(act !== 'PTWY' && act !== 'DPUT') continue;
    const status = derived ? (s(r[c.date]) ? 'C' : '') : s(r[c.stat]).toUpperCase();
    if(!status){ open++; continue; }
    if(status !== 'C') continue;
    if(c.date >= 0){ const d = model.parseExcelDate(r[c.date]); if(!d || model.dayKey(d) !== todayKey) continue; }
    done++;
    const who = s(r[c.who]) || '(no name)';
    const p = people[who] = people[who] || { name: who, n: 0, first: null, last: null };
    p.n++;
    if(c.time >= 0){
      const h = model.parseExcelTime(r[c.time]) / 3600000;
      if(h){ p.first = p.first == null ? h : Math.min(p.first, h); p.last = p.last == null ? h : Math.max(p.last, h); hours[Math.floor(h)] = (hours[Math.floor(h)] || 0) + 1; }
    }
  }
  return { done, open, people: Object.values(people).sort((a, b) => b.n - a.n), hours };
}

module.exports = { Receiving, fromRows, when, stageOf, putawayToday, TARGETS, STEPS, calDays };
