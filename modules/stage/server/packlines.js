'use strict';
/* Packer performance: lines per packer, and what flows into each bench,
   from the warehouse task export this service already pulls.

   Nothing in EWM is called "a packed line", so this is built from what the
   pack station actually writes. When a packer moves product out of a pick
   tote into a shipping carton at a bench, EWM creates a product warehouse
   task (process type 3040 at Arden) whose source bin and destination bin
   are the SAME bench (PK13 -> PK13), confirmed by the packer, with the
   carton in "Dest. Handling Unit". One of those rows is one product packed
   into one carton: a PACK LINE.

   The same export carries the rest:

     the UNPACK side   the same bench-to-bench move with the tote in
                       "Source Handling Unit" and no destination unit -
                       the tote being opened.
     ARRIVALS          a handling-unit task (HU Warehouse Task = X) landing
                       on a bench from somewhere that is not a bench: a
                       tote, carton or pallet of work arriving. It carries
                       its own weight and unit type on the row.
     the PICK rows     a pick into a tote carries the outbound delivery
                       order and its item. tote + product -> delivery line.
     ZLOD              the finished carton or pallet leaving the bench for
                       LOADING, confirmed by whoever moved it.

   Trace: pack line (packer, product, time) -> unpack row by the same packer
   for the same product within a few minutes -> that tote -> the picks that
   filled it -> delivery line. The pull covers a few days of CREATED tasks,
   so picks older than that are missing and those lines show "delivery
   unknown". Lines and lines per hour never depend on the trace.

   Shifts come from the same schedule the picker page uses. Active time is
   the pack-station rule: every gap between one person's confirmations
   counts up to windowMin, capped at shiftHours a shift.

   The shift blocks are kept in <dataDir>/packlines/history.json, the way
   the picker rollup is, so the page can show a week; the cloud copy is
   sent the recent blocks in the push. */
const fs = require('fs');
const path = require('path');
const schedule = require('./schedule');

const DEFAULTS = {
  benchPattern: '^PK\\d{2}$',   // a pack bench bin. PK110201 is a picking bin and does not match.
  hideBins: '',                 // benches to leave out, comma separated
  truckBins: 'PK01-PK06',       // truck pack benches; everything else is parcel
  windowMin: 30,                // a gap longer than this between scans is not working time
  shiftHours: 6.5,              // the most one person is credited with in one shift
  traceMin: 15,                 // pack line -> unpack row match window, minutes
  heavyLb: 200,                 // an arriving unit this heavy is truck-pack work
  schedule: schedule.DEFAULT_SCHEDULE
};
const HISTORY_KEEP = 400;       // shift blocks kept on disk
/* The people page wants a year, and a year of whole shift blocks (every
   bench, every hour, every activity window) is tens of megabytes rewritten
   on every pull. So beside the blocks there is a slim rollup: one line a
   packer a shift, kept for this many days, which is all a week, a month or
   a year of "who packed how much, how fast" needs. */
const PEOPLE_DAYS = 400;
const PEOPLE_PUSH_DAYS = 45;    // what goes up to the cloud copy on an ordinary push

/* ---------- dates: the export's own clock, kept as UTC so no PC time zone touches it ---------- */
const EPOCH = Date.UTC(1899, 11, 30);
const DAY = 86400000;
function parseTextDate(s) {
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s);
  if (m) { let y = +m[3]; if (y < 100) y += 2000; return Date.UTC(y, +m[1] - 1, +m[2]); }
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1]);
  return null;
}
function parseTextTime(s) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/.exec(s);
  if (!m) return null;
  let h = +m[1]; const mi = +m[2], se = +(m[3] || 0);
  if (m[4]) { const pm = /p/i.test(m[4]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  return ((h * 60 + mi) * 60 + se) * 1000;
}
function msOf(dateCell, timeCell) {
  const d = String(dateCell == null ? '' : dateCell).trim();
  const t = String(timeCell == null ? '' : timeCell).trim();
  if (!d) return null;
  let day;
  if (/^\d+(\.\d+)?$/.test(d)) { const n = Number(d); if (n < 20000) return null; day = EPOCH + Math.round(n) * DAY; }
  else { day = parseTextDate(d); if (day == null) return null; }
  let frac = 0;
  if (/^\d*\.\d+$/.test(t) || /^0$/.test(t)) frac = Math.round(Number(t) * DAY);
  else if (t) { const p = parseTextTime(t); frac = p == null ? 0 : p; }
  return day + frac;
}
const dayKey = ms => { const d = new Date(ms); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0'); };
const hourOf = ms => { const d = new Date(ms); return d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600; };
const clock = ms => { const d = new Date(ms); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
const num = v => { const n = Number(String(v == null ? '' : v).replace(/[^0-9.+-]/g, '')); return isFinite(n) ? n : 0; };
const norm = s => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/* which shift a timestamp belongs to, off the service's own schedule: a
   2nd-shift scan at 00:20 belongs to the shift that started the day
   before. shiftAt already hands the nearest shift to a scan in a gap. */
function shiftOf(sched, ms) {
  const h = hourOf(ms), dk = dayKey(ms);
  const s = schedule.shiftAt(sched, dk, h);
  if (!s) return { day: dk, name: 'Day' };
  return { day: s.fromPrev ? schedule.prevKey(dk) : dk, name: s.name };
}

/* ---------- active time: the picker page's rule, so the two pages agree ----------
   Every confirmation counts the person as working for the next windowMin
   minutes; overlapping windows merge; breaks and closed time from the
   schedule are taken out. Hours are hours of the SHIFT'S day, so a 2nd
   shift scan at 00:20 is hour 24.33 of the day the shift started. */
const round3 = n => Math.round(n * 1000) / 1000;
function activeWindows(times, windowMin) {
  if (!times || !times.length) return [];
  const w = Math.max(1, windowMin || 30) / 60;
  const t = times.slice().sort((a, b) => a - b);
  const out = [];
  let start = null, end = null;
  for (const x of t) {
    if (start === null) { start = x; end = x + w; }
    else if (x <= end) { end = Math.max(end, x + w); }
    else { out.push([start, end]); start = x; end = x + w; }
  }
  if (start !== null) out.push([start, end]);
  return out.map(([a, b]) => [round3(a), round3(b)]);
}
function subtractBlocked(wins, blocked) {
  if (!blocked || !blocked.length) return wins;
  const out = [];
  wins.forEach(([a, b]) => {
    let cur = a;
    for (const [x, y] of blocked) {
      if (y <= cur || x >= b) continue;
      if (x > cur) out.push([cur, x]);
      cur = Math.max(cur, y);
      if (cur >= b) break;
    }
    if (cur < b) out.push([cur, b]);
  });
  return out.map(([a, b]) => [round3(a), round3(b)]).filter(([a, b]) => b - a > 0.001);
}
const sumWin = wins => wins.reduce((t, [a, b]) => t + (b - a), 0);
const dayMs = key => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : 0; };
/* The shift's own window and what is blocked inside it, in hours of the
   shift's day (past 24 for a shift that runs over midnight). The next
   day's breaks and closed time are carried in for that tail. */
function shiftShape(sched, day, name) {
  const d0 = schedule.dayShape(sched, day);
  const next = (function () { const d = new Date(dayMs(day) + DAY); return dayKey(d.getTime()); }());
  const d1 = schedule.dayShape(sched, next);
  const s = schedule.shiftsOn(sched, day).find(x => x.name === name);
  const start = s ? s.start : 0, end = s ? s.end : 24;
  const lift = list => (list || []).map(([a, b]) => [a + 24, b + 24]);
  const inside = ([a, b]) => b > start - 1 && a < end + 1;
  const blocked = d0.blocked.concat(lift(d1.blocked)).filter(inside);
  const breaks = d0.breaks.concat(lift(d1.breaks)).filter(inside);
  return { start, end, blocked, breaks, working: [[start, end]] };
}

/* ---------- the table ---------- */
const NEED = ['warehouse task', 'activity', 'confirmed by', 'confirmation date', 'confirmation time', 'source storage bin', 'dest stor bin', 'hu warehouse task', 'source handling unit', 'dest handling unit', 'product'];
function headerIndex(rows) {
  for (let i = 0; i < Math.min(15, rows.length); i++) {
    const cells = (rows[i] || []).map(norm);
    if (cells.indexOf('warehouse task') >= 0 && cells.some(c => c.indexOf('confirmed by') === 0)) return i;
  }
  return -1;
}
function columnMap(header) {
  const keyed = header.map(norm);
  const at = (name) => {
    const n = norm(name);
    let i = keyed.indexOf(n);
    if (i < 0) i = keyed.findIndex(k => k.indexOf(n) === 0);
    return i;
  };
  return {
    doc: at('document'), wt: at('warehouse task'), item: at('wt item'), proc: at('whse proc type'),
    srcBin: at('source storage bin'), dstBin: at('dest stor bin'),
    qty: at('act qty dest buom'), who: at('confirmed by'), cDate: at('confirmation date'), cTime: at('confirmation time'),
    huWt: at('hu warehouse task'), activity: at('activity'), status: at('warehouse task status'),
    product: at('product'), desc: at('product short description'), docItem: at('document item'),
    huType: at('handling unit type'), lb: at('loading weight'), lbUnit: at('weight unit'),
    vol: at('loading volume'), volUnit: at('volume unit'), srcHu: at('source handling unit'), dstHu: at('dest handling unit')
  };
}
/* which of the columns the model leans on are missing, for the page to say */
function missingColumns(rows) {
  const h = headerIndex(rows);
  if (h < 0) return NEED.slice();
  const keyed = rows[h].map(norm);
  return NEED.filter(n => !keyed.some(k => k === n || k.indexOf(n) === 0));
}

/* rows: the export as array-of-arrays with its header row in it (or a list
   of such sets). Several pulls overlap, so tasks are deduplicated on task
   number + item before anything is counted. */
function build(rowSets, options) {
  const opt = Object.assign({}, DEFAULTS, options || {});
  const bench = new RegExp(opt.benchPattern, 'i');
  const hidden = new Set(String(opt.hideBins || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean));
  const isBench = b => bench.test(b) && !hidden.has(b);
  const truck = (function () {
    const m = /^PK(\d{2})\s*-\s*PK(\d{2})$/i.exec(String(opt.truckBins || '').trim());
    if (!m) return () => false;
    const a = +m[1], b = +m[2];
    return bin => { const x = /^PK(\d{2})$/i.exec(bin); return !!x && +x[1] >= a && +x[1] <= b; };
  }());
  const sched = schedule.parseSchedule(schedule.effectiveText(opt.schedule));
  const out = {
    builtAt: Date.now(), options: opt,
    rowsRead: 0, rowsUsed: 0, dupes: 0, missing: [],
    units: { lb: '', vol: '' },
    packLines: [], unpacks: [], loads: [], arrivals: [], picks: 0, shifts: {}, benches: {},
    notes: []
  };
  const sets = Array.isArray(rowSets) && rowSets.length && Array.isArray(rowSets[0]) && rowSets[0].length && !Array.isArray(rowSets[0][0]) ? [rowSets] : (rowSets || []);
  const seen = new Set();
  const rows = [];
  for (const list of sets) {
    if (!list || !list.length) continue;
    const h = headerIndex(list);
    if (h < 0) { out.missing = NEED.slice(); continue; }
    const miss = missingColumns(list);
    if (miss.length) out.missing = miss;
    const c = columnMap(list[h]);
    for (let i = h + 1; i < list.length; i++) {
      const r = list[i];
      if (!r || !r.length) continue;
      const get = k => (c[k] < 0 ? '' : String(r[c[k]] == null ? '' : r[c[k]]).trim());
      const wt = get('wt');
      if (!wt) continue;
      out.rowsRead++;
      const key = wt + '|' + get('item');
      if (seen.has(key)) { out.dupes++; continue; }
      seen.add(key);
      const rec = {
        wt, doc: get('doc'), docItem: get('docItem'), proc: get('proc'),
        activity: get('activity').toUpperCase(), status: get('status').toUpperCase(),
        srcBin: get('srcBin').toUpperCase(), dstBin: get('dstBin').toUpperCase(),
        qty: num(get('qty')), who: get('who').toUpperCase(), at: msOf(get('cDate'), get('cTime')),
        huWt: !!get('huWt'), srcHu: get('srcHu'), dstHu: get('dstHu'), huType: get('huType').toUpperCase(),
        product: get('product'), desc: get('desc'), lb: num(get('lb')), vol: num(get('vol'))
      };
      if (!out.units.lb && get('lbUnit')) out.units.lb = get('lbUnit');
      if (!out.units.vol && get('volUnit')) out.units.vol = get('volUnit');
      rows.push(rec);
    }
  }
  out.rowsUsed = rows.length;

  /* ---------- classify ---------- */
  const toteLines = new Map();           // tote HU -> Map(product -> Set('delivery|item'))
  const cartonType = new Map();          // carton HU -> CRTN / PAL, from the ZLOD row
  const cartonOut = new Map();           // carton HU -> ms it left the bench
  const stamps = new Map();              // who -> [ms] every confirmation they made
  for (const r of rows) {
    if (!r.at || !r.who) continue;
    (stamps.get(r.who) || stamps.set(r.who, []).get(r.who)).push(r.at);
    if (r.activity === 'PICK') {
      out.picks++;
      if (r.dstHu && r.doc) {
        let m = toteLines.get(r.dstHu);
        if (!m) { m = new Map(); toteLines.set(r.dstHu, m); }
        if (!m.has(r.product)) m.set(r.product, new Set());
        m.get(r.product).add(r.doc + '|' + r.docItem);
      }
      continue;
    }
    if (r.activity === 'ZLOD') {
      out.loads.push(r);
      if (r.srcHu) { cartonType.set(r.srcHu, r.huType || 'CRTN'); cartonOut.set(r.srcHu, r.at); }
      continue;
    }
    if (r.activity !== 'INTL') continue;
    /* the pack station move: same bench both sides, a product task */
    if (!r.huWt && r.srcBin && r.srcBin === r.dstBin && isBench(r.srcBin)) {
      if (r.dstHu) out.packLines.push(r);
      else if (r.srcHu) out.unpacks.push(r);
      continue;
    }
    /* work arriving: a whole unit landing on a bench from off the bench */
    if (r.huWt && isBench(r.dstBin) && !isBench(r.srcBin) && r.srcHu) out.arrivals.push(r);
  }
  if (!out.packLines.length) {
    out.notes.push('No pack-station moves found in the export. A pack line is an INTL product task whose source bin and destination bin are the same PKnn bench, with a destination handling unit.');
  }

  /* ---------- trace pack lines to delivery lines ---------- */
  const unpackBy = new Map();            // who|product -> [{at, hu}]
  const toteProducts = new Map();        // tote HU -> Set(product) unpacked from it, for the arrival classes
  for (const u of out.unpacks) {
    const k = u.who + '|' + u.product;
    (unpackBy.get(k) || unpackBy.set(k, []).get(k)).push({ at: u.at, hu: u.srcHu });
    (toteProducts.get(u.srcHu) || toteProducts.set(u.srcHu, new Set()).get(u.srcHu)).add(u.product);
  }
  for (const v of unpackBy.values()) v.sort((a, b) => a.at - b.at);
  const traceWin = (opt.traceMin > 0 ? opt.traceMin : DEFAULTS.traceMin) * 60000;
  for (const p of out.packLines) {
    p.lines = []; p.tote = '';
    const cands = unpackBy.get(p.who + '|' + p.product) || [];
    let best = null, bd = Infinity;
    for (const c of cands) { const d = Math.abs(c.at - p.at); if (d <= traceWin && d < bd) { bd = d; best = c; } }
    if (best) {
      p.tote = best.hu;
      const m = toteLines.get(best.hu);
      const s = m && m.get(p.product);
      if (s) p.lines = Array.from(s);
    }
    p.carton = p.dstHu;
    p.cartonType = cartonType.get(p.dstHu) || '';
    p.shipped = cartonOut.has(p.dstHu);
    const sh = shiftOf(sched, p.at);
    p.day = sh.day; p.shift = sh.name; p.bench = p.srcBin; p.lane = truck(p.srcBin) ? 'truck' : 'parcel';
  }
  for (const l of out.loads) { const sh = shiftOf(sched, l.at); l.day = sh.day; l.shift = sh.name; l.bench = l.srcBin; }
  /* what each arriving unit is: heavy by its own weight, else by how many
     products came out of it at the bench. Nothing out of it yet is a unit
     still waiting. */
  const heavy = opt.heavyLb > 0 ? opt.heavyLb : DEFAULTS.heavyLb;
  for (const a of out.arrivals) {
    const sh = shiftOf(sched, a.at);
    a.day = sh.day; a.shift = sh.name; a.bench = a.dstBin;
    const n = toteProducts.has(a.srcHu) ? toteProducts.get(a.srcHu).size : 0;
    a.products = n;
    a.cls = a.lb >= heavy ? 'heavy' : (a.huType === 'CRTN' || a.huType === 'PAL') ? 'carton' : n >= 2 ? 'multi' : n === 1 ? 'single' : 'waiting';
  }

  /* ---------- roll up: shift x packer, shift x bench ---------- */
  const shiftKey = (day, name) => day + ' ' + name;
  function personBlank() {
    return { lines: 0, scans: 0, pieces: 0, cartons: 0, pallets: 0, out: 0, lb: 0, vol: 0,
             delivLines: 0, orders: 0, traced: 0, known: 0, hours: 0, span: 0, first: 0, last: 0,
             benches: {}, hr: {}, lane: { truck: 0, parcel: 0 }, moves: 0, rate: 0,
             /* productive time, the picker page's measure: active hours as a
                share of what a shift is worth, held at 100 */
             windows: [], prodPct: 0 };
  }
  const CLASSES = ['heavy', 'multi', 'single', 'carton', 'waiting'];
  const inflowBlank = () => { const o = { units: 0, lb: 0, products: 0, by: {} }; CLASSES.forEach(c => { o.by[c] = 0; }); return o; };
  function shiftBlank(day, name) {
    return { key: shiftKey(day, name), day, name, lines: 0, scans: 0, pieces: 0, cartons: 0, out: 0, lb: 0, vol: 0,
             delivLines: 0, orders: 0, traced: 0, known: 0, hours: 0, people: 0, rate: 0, median: 0, prod: 0,
             dayHours: opt.shiftHours > 0 ? opt.shiftHours : DEFAULTS.shiftHours, prodFloor: opt.prodFloor > 0 ? opt.prodFloor : 75,
             shape: shiftShape(sched, day, name),
             packers: {}, benches: {}, hr: {}, inflow: {}, inflowAll: inflowBlank() };
  }
  const add = (map, k, v) => { let s = map.get(k); if (!s) { s = new Set(); map.set(k, s); } s.add(v); };
  const lineKeys = new Map(), delivKeys = new Map(), orderKeys = new Map(), cartonKeys = new Map();
  const shiftLineKeys = new Map(), shiftDelivKeys = new Map(), shiftOrderKeys = new Map(), shiftCartonKeys = new Map();
  const whoShift = new Map();
  for (const p of out.packLines) {
    const sk = shiftKey(p.day, p.shift);
    const S = out.shifts[sk] || (out.shifts[sk] = shiftBlank(p.day, p.shift));
    const P = S.packers[p.who] || (S.packers[p.who] = personBlank());
    const pk = sk + '|' + p.who;
    const isNew = !(lineKeys.get(pk) && lineKeys.get(pk).has(p.carton + '|' + p.product));
    add(lineKeys, pk, p.carton + '|' + p.product); add(shiftLineKeys, sk, p.carton + '|' + p.product);
    add(cartonKeys, pk, p.carton); add(shiftCartonKeys, sk, p.carton);
    P.scans++; S.scans++;
    P.pieces += p.qty; S.pieces += p.qty; P.lb += p.lb; S.lb += p.lb; P.vol += p.vol; S.vol += p.vol;
    if (isNew) {
      P.lines++; S.lines++;
      P.benches[p.bench] = (P.benches[p.bench] || 0) + 1;
      const B = S.benches[p.bench] || (S.benches[p.bench] = { lines: 0, people: {} });
      B.lines++; B.people[p.who] = (B.people[p.who] || 0) + 1;
      const h = Math.floor(hourOf(p.at));
      P.hr[h] = (P.hr[h] || 0) + 1; S.hr[h] = (S.hr[h] || 0) + 1;
      P.lane[p.lane]++;
      if (p.tote) P.traced++;
      if (p.lines.length) P.known++;
    }
    p.lines.forEach(l => { add(delivKeys, pk, l); add(shiftDelivKeys, sk, l); add(orderKeys, pk, l.split('|')[0]); add(shiftOrderKeys, sk, l.split('|')[0]); });
    if (!P.first || p.at < P.first) P.first = p.at;
    if (p.at > P.last) P.last = p.at;
    let m = whoShift.get(p.who); if (!m) { m = new Map(); whoShift.set(p.who, m); }
    if (!m.has(sk)) m.set(sk, []);
  }
  for (const l of out.loads) {
    const sk = shiftKey(l.day, l.shift);
    const S = out.shifts[sk]; if (!S) continue;
    const P = S.packers[l.who]; if (!P) continue;
    P.out++; S.out++;
    if (l.huType === 'PAL') P.pallets++;
  }
  for (const a of out.arrivals) {
    const sk = shiftKey(a.day, a.shift);
    const S = out.shifts[sk] || (out.shifts[sk] = shiftBlank(a.day, a.shift));
    const I = S.inflow[a.bench] || (S.inflow[a.bench] = inflowBlank());
    for (const x of [I, S.inflowAll]) { x.units++; x.lb += a.lb; x.products += a.products; x.by[a.cls]++; }
  }
  for (const [who, m] of whoShift) {
    const all = stamps.get(who) || [];
    for (const [sk, arr] of m) {
      const S = out.shifts[sk];
      for (const ms of all) { const sh = shiftOf(sched, ms); if (shiftKey(sh.day, sh.name) === sk) arr.push(ms); }
      const P = S.packers[who];
      /* the windows, in hours of the shift's day, less breaks and closed
         time - unless that cut would erase most of a real day's work, in
         which case the schedule is wrong for this person and the raw
         windows stand (the picker page's rule) */
      const base = dayMs(S.day);
      const raw = activeWindows(arr.map(ms => (ms - base) / 3600000), opt.windowMin);
      let win = subtractBlocked(raw, S.shape.blocked);
      if (P.lines >= 10 && sumWin(win) < sumWin(raw) * 0.25) win = raw;
      P.windows = win;
      P.hours = round3(sumWin(win));
      /* active minutes inside each clock hour, so the page can draw lines
         an hour in each hour the way the picker page draws picks */
      P.hrActive = {};
      win.forEach(([a, b]) => {
        for (let h = Math.floor(a); h < b; h++) {
          const lo = Math.max(a, h), hi = Math.min(b, h + 1);
          if (hi > lo) { const k = ((h % 24) + 24) % 24; P.hrActive[k] = round3((P.hrActive[k] || 0) + (hi - lo)); }
        }
      });
      P.prodPct = Math.min(100, Math.round(100 * P.hours / S.dayHours));
      P.span = P.last > P.first ? (P.last - P.first) / 3600000 : 0;
      P.cartons = (cartonKeys.get(sk + '|' + who) || new Set()).size;
      P.delivLines = (delivKeys.get(sk + '|' + who) || new Set()).size;
      P.orders = (orderKeys.get(sk + '|' + who) || new Set()).size;
      P.moves = Math.max(0, arr.length - P.scans);
      /* a floor under the hours, so three lines in five minutes cannot
         read as a wild rate */
      P.rate = P.hours > 0 ? P.lines / Math.max(0.25, P.hours) : 0;
      S.hours += P.hours;
    }
  }
  for (const sk in out.shifts) {
    const S = out.shifts[sk];
    S.cartons = (shiftCartonKeys.get(sk) || new Set()).size;
    S.delivLines = (shiftDelivKeys.get(sk) || new Set()).size;
    S.orders = (shiftOrderKeys.get(sk) || new Set()).size;
    S.traced = Object.values(S.packers).reduce((a, p) => a + p.traced, 0);
    S.known = Object.values(S.packers).reduce((a, p) => a + p.known, 0);
    S.people = Object.keys(S.packers).length;
    S.rate = S.hours > 0 ? S.lines / S.hours : 0;
    S.prod = S.people ? Math.min(100, Math.round(100 * S.hours / (S.people * S.dayHours))) : 0;
    const rates = Object.values(S.packers).filter(p => p.hours >= 0.5).map(p => p.rate).sort((a, b) => a - b);
    S.median = rates.length ? rates[rates.length >> 1] : 0;
    S.at = Date.now();
    for (const b in S.benches) {
      const B = out.benches[b] || (out.benches[b] = { lines: 0, people: {} });
      B.lines += S.benches[b].lines;
      for (const w in S.benches[b].people) B.people[w] = (B.people[w] || 0) + S.benches[b].people[w];
    }
  }
  out.totals = {
    lines: Object.values(out.shifts).reduce((a, s) => a + s.lines, 0),
    scans: out.packLines.length, cartons: new Set(out.packLines.map(p => p.carton)).size,
    out: out.loads.length, arrivals: out.arrivals.length,
    traced: out.packLines.filter(p => p.tote).length,
    known: out.packLines.filter(p => p.lines.length).length,
    delivLines: new Set(out.packLines.flatMap(p => p.lines)).size,
    orders: new Set(out.packLines.flatMap(p => p.lines.map(l => l.split('|')[0]))).size
  };
  /* the share of lines whose delivery is known rides on the Orders tile;
     it is not worth a banner */
  if (out.missing.length) out.notes.push('The task export is missing these columns: ' + out.missing.join(', ') + '. Add them to the SAP layout (Change Layout on the warehouse task grid).');
  return out;
}

/* the drill-down rows the page keeps: compact, one array per pack line */
const LINE_COLS = ['day', 'shift', 'at', 'who', 'bench', 'carton', 'cartonType', 'shipped', 'product', 'desc', 'qty', 'lb', 'delivLines', 'traced'];
/* one shift block cut down to what the people page reads: per packer
   [lines, active hours, cartons, pieces, scans, lb, first, last, main bench] */
function slimShift(S) {
  const p = {};
  for (const w in (S.packers || {})) {
    const P = S.packers[w];
    let mb = '', n = -1;
    for (const b in (P.benches || {})) { const v = P.benches[b]; const c = typeof v === 'number' ? v : ((v && v.lines) || 0); if (c > n) { n = c; mb = b; } }
    p[w] = [P.lines || 0, round3(P.hours || 0), P.cartons || 0, P.pieces || 0, P.scans || 0, Math.round(P.lb || 0), P.first || 0, P.last || 0, mb];
  }
  return { day: S.day, name: S.name, dayHours: S.dayHours || DEFAULTS.shiftHours, lines: S.lines || 0, p };
}
const slimLines = B => { let n = 0; for (const w in (B.p || {})) n += B.p[w][0] || 0; return n; };

function compactLines(m) {
  return m.packLines.map(p => [p.day, p.shift, p.at, p.who, p.bench, p.carton, p.cartonType, p.shipped ? 1 : 0, p.product, p.desc, p.qty, Math.round(p.lb * 100) / 100, p.lines.length, p.tote ? 1 : 0]);
}

/* ---------- history: shift blocks kept across pulls ---------- */
class PackHist {
  constructor(cfg, log) {
    this.cfg = cfg;
    this.log = log || (() => {});
    this.dir = path.join(cfg.dataDir, 'packlines');
    this.file = path.join(this.dir, 'history.json');
    this.history = {};           // shiftKey -> block
    this.version = 0;
    this.override = null;        // settings pushed from the host, on the cloud copy
    this.last = null;            // the model built from the newest export, for the drill-down
    try { fs.mkdirSync(this.dir, { recursive: true }); } catch (e) { /* read-only is fine */ }
    try { const t = fs.readFileSync(this.file, 'utf8'); this.history = JSON.parse(t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t) || {}; } catch (e) { this.history = {}; }
    /* the slim per-person rollup; a PC that has blocks but no rollup yet
       (every PC, the first time this runs) builds it from the blocks */
    this.peopleFile = path.join(this.dir, 'people.json');
    this.people = {};            // shiftKey -> slim shift
    this.peopleOldDirty = 0;     // pushes left that should carry the whole rollup, not just the recent days
    try { const t = fs.readFileSync(this.peopleFile, 'utf8'); this.people = JSON.parse(t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t) || {}; } catch (e) { this.people = {}; }
    let seeded = false;
    for (const k in this.history) if (!this.people[k]) { this.people[k] = slimShift(this.history[k]); seeded = true; }
    if (seeded) this.savePeople();
  }
  /* file a shift in the slim rollup under the same rule as the blocks: a
     newer day is taken as read, an older one only when it holds more */
  keepPeople(k, S, taken) {
    const cur = this.people[k];
    if (cur && !taken && slimLines(cur) >= (S.lines || 0)) return false;
    this.people[k] = slimShift(S);
    if (S.day < dayKey(Date.now() - PEOPLE_PUSH_DAYS * DAY)) this.peopleOldDirty = 3;
    return true;
  }
  trimPeople() {
    const cut = dayKey(Date.now() - PEOPLE_DAYS * DAY);
    for (const k in this.people) if (k.slice(0, 10) < cut) delete this.people[k];
  }
  savePeople() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.peopleFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.people));
      fs.renameSync(tmp, this.peopleFile);
    } catch (e) { this.log('packlines: could not save the people rollup: ' + e.message); }
  }
  /* what a push carries: the recent days, or the whole rollup for a few
     pushes after an older day changed (a backfill), so the copy gets the
     year without every push carrying it */
  peoplePush() {
    const whole = this.peopleOldDirty > 0;
    if (whole) this.peopleOldDirty--;
    if (whole) return this.people;
    const cut = dayKey(Date.now() - PEOPLE_PUSH_DAYS * DAY), out = {};
    for (const k in this.people) if (k.slice(0, 10) >= cut) out[k] = this.people[k];
    return out;
  }
  mergePeople(blocks) {
    if (!blocks || typeof blocks !== 'object') return false;
    let changed = false;
    for (const k in blocks) { const b = blocks[k]; if (b && b.p) { this.people[k] = b; changed = true; } }
    if (changed) { this.trimPeople(); this.savePeople(); this.version++; }
    return changed;
  }
  peopleCoverage() {
    const days = Array.from(new Set(Object.keys(this.people).map(k => k.slice(0, 10)))).sort();
    return { days: days.length, from: days[0] || null, to: days[days.length - 1] || null };
  }
  /* What a carton and a line are worth, in minutes, worked out from the
     floor's own last six weeks.

     Lines an hour alone is not a fair rate, and neither is cartons an hour.
     Measured here over 226 packer-shifts: people whose cartons held one
     line packed 18 lines and 16 cartons an hour; people whose cartons held
     four or more packed 38 lines and 7 cartons an hour. Same effort, a
     different kind of work. Every carton costs something whatever is in it
     (build it, label it, close it, send it) and every line costs a bit more
     (find it, scan it, put it in), so a shift's work is worth
         minutes = perCarton x cartons + perLine x lines
     and a packer is read as the minutes their work was worth against the
     active minutes it took. 100% is the usual pace for the mix they had.

     The two numbers are a least-squares fit of active hours on cartons and
     lines over every packer-shift of three hours or more, then fitted again
     with the fastest quarter of those shifts set aside, so the standard is
     the regular pace and not pulled up by the best days. A fit that comes
     out senseless (too little history, or a negative) falls back to the
     figures the first six weeks gave. Both can be pinned in the settings
     (packlines.minPerCarton / minPerLine). */
  standard() {
    if (this._std && this._std.v === this.version) return this._std;
    const c = (this.override || this.cfg.get().packlines || {});
    const FALL = { perCarton: 2.6, perLine: 1.05 };
    let out = null;
    if (c.minPerCarton > 0 && c.minPerLine > 0) out = { perCarton: +c.minPerCarton, perLine: +c.minPerLine, basis: 'set', shifts: 0 };
    if (!out) {
      const cut = dayKey(Date.now() - 45 * DAY), rows = [];
      for (const k in this.people) { if (k.slice(0, 10) < cut) continue; const B = this.people[k]; for (const w in B.p) { const r = B.p[w]; if (r[1] >= 3 && r[2] > 0 && r[0] > 0) rows.push([r[2], r[0], r[1]]); } }
      const fit = list => {
        let s11 = 0, s12 = 0, s22 = 0, s1y = 0, s2y = 0;
        list.forEach(([C, L, H]) => { s11 += C * C; s12 += C * L; s22 += L * L; s1y += C * H; s2y += L * H; });
        const det = s11 * s22 - s12 * s12;
        if (!(det > 1e-6)) return null;
        const a = (s1y * s22 - s2y * s12) / det * 60, b = (s11 * s2y - s12 * s1y) / det * 60;
        return (a > 0.3 && b > 0.1 && a < 30 && b < 30) ? { a, b } : null;
      };
      let f = rows.length >= 30 ? fit(rows) : null;
      if (f) {
        /* again without the fastest quarter: the regular pace */
        const scored = rows.map(r => [r, (f.a * r[0] + f.b * r[1]) / 60 / r[2]]).sort((x, y) => x[1] - y[1]);
        const f2 = fit(scored.slice(0, Math.floor(scored.length * 0.75)).map(x => x[0]));
        if (f2) f = f2;
      }
      out = f ? { perCarton: Math.round(f.a * 100) / 100, perLine: Math.round(f.b * 100) / 100, basis: 'fit', shifts: rows.length }
              : Object.assign({ basis: 'default', shifts: rows.length }, FALL);
    }
    out.v = this.version;
    this._std = out;
    return out;
  }
  /* Everyone who packed over a week, a month or a year: one row each, with
     the day-by-day rate behind it for the trend. Rates are lines per active
     hour; the yardstick is the median packer of the same period, because
     there is no pack standard to hold anyone to. */
  peopleReport(days, shiftName) {
    const st = this.settings();
    const want = Math.max(1, Math.min(PEOPLE_DAYS, +days || 7));
    const cut = dayKey(Date.now() - (want - 1) * DAY);
    const keys = Object.keys(this.people).filter(k => k.slice(0, 10) >= cut).sort();
    const names = Array.from(new Set(Object.keys(this.people).map(k => this.people[k].name))).sort();
    const by = {}, dayRate = {}, daySet = new Set();
    const std = this.standard(), worthH = (C, L) => (std.perCarton * C + std.perLine * L) / 60;
    let lines = 0, hours = 0, cartons = 0, pieces = 0;
    keys.forEach(k => {
      const B = this.people[k];
      if (shiftName && B.name !== shiftName) return;
      for (const w in B.p) {
        const r = B.p[w];
        if (!r[0]) continue;
        const P = by[w] || (by[w] = { who: w, days: new Set(), shifts: 0, lines: 0, hours: 0, cartons: 0, pieces: 0, scans: 0, lb: 0, worth: 0, benches: {}, first: null, last: null });
        P.days.add(B.day); P.shifts++; P.lines += r[0]; P.hours += r[1]; P.cartons += r[2]; P.pieces += r[3]; P.scans += r[4]; P.lb += r[5];
        P.worth += B.dayHours || st.shiftHours;
        if (r[8]) P.benches[r[8]] = (P.benches[r[8]] || 0) + r[0];
        if (!P.first || B.day < P.first) P.first = B.day;
        if (!P.last || B.day > P.last) P.last = B.day;
        const d = (dayRate[w] || (dayRate[w] = {}))[B.day] || (dayRate[w][B.day] = { lines: 0, hours: 0, cartons: 0 });
        d.lines += r[0]; d.hours += r[1]; d.cartons += r[2];
        daySet.add(B.day);
        lines += r[0]; hours += r[1]; cartons += r[2]; pieces += r[3];
      }
    });
    const x = Array.from(daySet).sort();
    const people = Object.values(by).map(P => {
      let bench = '', n = -1; for (const b in P.benches) if (P.benches[b] > n) { n = P.benches[b]; bench = b; }
      return { who: P.who, days: P.days.size, shifts: P.shifts, lines: P.lines, hours: round3(P.hours), cartons: P.cartons, pieces: P.pieces, scans: P.scans, lb: P.lb,
               rate: P.hours > 0 ? Math.round(P.lines / Math.max(0.25, P.hours) * 10) / 10 : 0,
               cartonRate: P.hours > 0 ? Math.round(P.cartons / Math.max(0.25, P.hours) * 10) / 10 : 0,
               lpc: P.cartons > 0 ? Math.round(P.lines / P.cartons * 100) / 100 : null,
               /* the work's worth against the time it took: 100 is the usual pace for this mix */
               pct: P.hours > 0 ? Math.round(worthH(P.cartons, P.lines) / Math.max(0.25, P.hours) * 100) : null,
               prod: P.worth > 0 && P.hours > 0 ? Math.min(100, Math.round(P.hours / P.worth * 100)) : null,
               bench, benches: Object.keys(P.benches).length, first: P.first, last: P.last };
    });
    /* The yardstick: the average packer, with the high performers left out.
       Packing has no standard, and the middle of the whole field is pulled
       about by whoever had a run of easy work, so the bar people are read
       against is the plain average rate of the regular packers once the
       top quarter is set aside. Regular means real time in the period (a
       shift's worth for a month or a year, two hours for a week) and at
       least two active hours a day worked, which keeps a lead who packs
       the odd line out of it. */
    const need = want >= 30 ? 8 : 2;
    let field = people.filter(p => p.hours >= need && p.hours / Math.max(1, p.days) >= 2);
    if (field.length < 4) field = people.filter(p => p.hours >= 1);
    field = field.map(p => p.rate).sort((a, b) => a - b);
    const dropped = field.length >= 4 ? Math.ceil(field.length * 0.25) : 0;
    const kept = field.slice(0, field.length - dropped);
    const avg = kept.length ? Math.round(kept.reduce((t, v) => t + v, 0) / kept.length * 10) / 10 : null;
    people.forEach(p => { p.vsAvg = avg ? Math.round(p.rate / avg * 100) : null; });
    const series = { x, people: {} };
    people.forEach(p => { series.people[p.who] = x.map(d => { const v = (dayRate[p.who] || {})[d]; return v && v.hours > 0 ? Math.round(worthH(v.cartons, v.lines) / Math.max(0.25, v.hours) * 100) : null; }); });
    const crewPct = hours > 0 ? Math.round(worthH(cartons, lines) / hours * 100) : null;
    return { v: this.version, days: want, shiftName: shiftName || null, shiftNames: names, daysWithData: x.length, from: x[0] || null, to: x[x.length - 1] || null,
             dayHours: st.shiftHours, prodFloor: st.prodFloor, windowMin: st.windowMin, avg, avgOf: kept.length, avgLeftOut: dropped,
             standard: { perCarton: std.perCarton, perLine: std.perLine, basis: std.basis, shifts: std.shifts }, crewPct,
             summary: { packers: people.length, lines, hours: Math.round(hours * 10) / 10, cartons, pieces, rate: hours > 0 ? Math.round(lines / hours * 10) / 10 : 0 },
             people, series, coverage: this.peopleCoverage() };
  }
  /* one packer: every shift in the period, and every month on file */
  person(who, days, shiftName) {
    const id = String(who || '').trim().toUpperCase();
    const st = this.settings();
    const want = Math.max(1, Math.min(PEOPLE_DAYS, +days || 30));
    const cut = dayKey(Date.now() - (want - 1) * DAY);
    const rows = [], months = {};
    const std = this.standard(), worthH = (C, L) => (std.perCarton * C + std.perLine * L) / 60;
    Object.keys(this.people).sort().forEach(k => {
      const B = this.people[k], r = B.p && B.p[id];
      if (!r || !r[0]) return;
      if (shiftName && B.name !== shiftName) return;
      const M = months[B.day.slice(0, 7)] || (months[B.day.slice(0, 7)] = { month: B.day.slice(0, 7), days: new Set(), lines: 0, hours: 0, cartons: 0, worth: 0 });
      M.days.add(B.day); M.lines += r[0]; M.hours += r[1]; M.cartons += r[2]; M.worth += B.dayHours || st.shiftHours;
      if (B.day >= cut) rows.push({ day: B.day, shift: B.name, lines: r[0], hours: r[1], cartons: r[2], pieces: r[3], lb: r[5], first: r[6], last: r[7], bench: r[8],
                                    rate: r[1] > 0 ? Math.round(r[0] / Math.max(0.25, r[1]) * 10) / 10 : 0,
                                    pct: r[1] > 0 ? Math.round(worthH(r[2], r[0]) / Math.max(0.25, r[1]) * 100) : null,
                                    prod: Math.min(100, Math.round(r[1] / (B.dayHours || st.shiftHours) * 100)) });
    });
    return { who: id, days: want, rows: rows.reverse(),
             months: Object.values(months).map(M => ({ month: M.month, days: M.days.size, lines: M.lines, hours: Math.round(M.hours * 10) / 10, cartons: M.cartons,
               rate: M.hours > 0 ? Math.round(M.lines / Math.max(0.25, M.hours) * 10) / 10 : 0,
               pct: M.hours > 0 ? Math.round(worthH(M.cartons, M.lines) / Math.max(0.25, M.hours) * 100) : null, prod: M.worth > 0 ? Math.min(100, Math.round(M.hours / M.worth * 100)) : null })) };
  }
  /* The year for the people page. The first backfill for this page reached
     back two months; the people page offers a year, the same as the picker
     one. The windows an earlier picker backfill collected kept no pack
     lines, so they are read again.

     A backfill holds the live pull for as long as it runs, and a year at
     this floor's volume is hours of SAP, not minutes. So it is done at
     night and in instalments: started only when no shift is on the clock,
     told to start no new window after three quarters of an hour before the
     next shift, and picked up the following night from where it stopped
     (newest windows first, so the recent months land first). The marker
     records how far back it has reached; a fortnight of nights is the
     most it will spend. */
  autoYear(app, now) {
    if (!app || !app.backfill || app.cloudMode) return false;
    const marker = path.join(this.dir, 'backfill-year.json');
    let mk = null;
    try { mk = JSON.parse(fs.readFileSync(marker, 'utf8')); } catch (e) { mk = null; }
    if (mk && (mk.done || mk.skipped)) return false;
    const put = o => { try { fs.writeFileSync(marker, JSON.stringify(o)); } catch (e) { /* fine */ } };
    /* the two-month run goes first, and has to be finished */
    if (!fs.existsSync(path.join(this.dir, 'backfill.json'))) return false;
    const st = app.backfill.status();
    if (st && st.running) return false;
    const t = now || new Date();
    if (!mk && this.peopleCoverage().days >= 250) { put({ at: t.getTime(), skipped: 'the rollup already held ' + this.peopleCoverage().days + ' days' }); return false; }
    /* how far back the nights so far have reached: the oldest window that
       landed since the first night began */
    let reached = (mk && mk.reached) || null;
    if (mk) {
      const sl = (app.backfill.mem && app.backfill.mem.slices) || {};
      for (const id in sl) { const x = sl[id]; if (!x || x.failed || !(x.at >= mk.at)) continue; const from = id.slice(0, 10); if (!reached || from < reached) reached = from; }
    }
    if (mk && ((reached && reached <= dayKey(t.getTime() - 351 * DAY)) || mk.nights >= 14)) {
      put(Object.assign({}, mk, { reached, done: t.getTime(), gaveUp: !(reached && reached <= dayKey(t.getTime() - 351 * DAY)) }));
      this.log('packlines: the year backfill for the packer people page is finished' + (reached ? ' (back to ' + reached + ')' : ''));
      return false;
    }
    /* one instalment a night */
    if (mk && t.getTime() - (mk.lastAt || 0) < 12 * 3600000) return false;
    let pu = null;
    try { pu = app.puller && app.puller.status ? app.puller.status() : null; } catch (e) { pu = null; }
    if (!pu || !pu.enabled || pu.stopped || !(pu.sap && pu.sap.ok) || pu.lastOk === false) return false;
    /* off the clock, with at least two hours before anybody is back on it */
    const sched = schedule.parseSchedule(this.settings().schedule);
    const working = ms => { const d = new Date(ms), h = d.getHours() + d.getMinutes() / 60; return (schedule.dayShape(sched, dayKey(ms)).working || []).some(([a, b]) => h >= a && h < b); };
    if (working(t.getTime())) return false;
    let free = 1;
    while (free < 24 * 4 && !working(t.getTime() + free * 15 * 60000)) free++;
    const until = t.getTime() + free * 15 * 60000 - 45 * 60000;
    if (until - t.getTime() < 75 * 60000) return false;
    const r = app.backfill.start({ days: 365, chunk: 14, force: true, redo: true, until, skip: s => !!reached && s.from >= reached });
    put({ at: mk ? mk.at : t.getTime(), lastAt: t.getTime(), nights: ((mk && mk.nights) || 0) + 1, reached, started: !!r.ok, why: r.ok ? '' : (r.error || '') });
    this.log('packlines: ' + (r.ok ? ('year backfill for the packer people page, night ' + (((mk && mk.nights) || 0) + 1) + (reached ? ', carrying on from ' + reached : '') +
      '; no new window after ' + new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' (the live pull waits while it runs)') : ('could not start the year backfill: ' + (r.error || ''))));
    return !!r.ok;
  }
  /* the pack settings, with the schedule the picker page uses so both pages
     agree on which shift a scan belongs to */
  settings() {
    const c = this.cfg.get();
    const s = this.override || c.packlines || {};
    const pk = c.pickers || {};
    return Object.assign({}, DEFAULTS, {
      schedule: schedule.effectiveText(pk.schedule),
      windowMin: s.windowMin > 0 ? +s.windowMin : DEFAULTS.windowMin,
      shiftHours: s.shiftHours > 0 ? +s.shiftHours : (pk.dayHours > 0 ? +pk.dayHours : DEFAULTS.shiftHours),
      /* productive time reads green from here, the picker page's floor */
      prodFloor: (pk.prodFloor != null && isFinite(+pk.prodFloor)) ? Math.max(0, Math.min(100, +pk.prodFloor)) : 75,
      hideBins: s.hideBins || '',
      truckBins: s.truckBins || DEFAULTS.truckBins,
      heavyLb: s.heavyLb > 0 ? +s.heavyLb : DEFAULTS.heavyLb,
      traceMin: s.traceMin > 0 ? +s.traceMin : DEFAULTS.traceMin
    });
  }
  /* a fresh export: build, then keep every shift in it. A shift already on
     file is replaced when the new reading holds at least as many lines, or
     when it is one of the two newest days (the export is the full picture
     of those). */
  observe(rows, todayKey, opts) {
    if (!rows || !rows.length) return false;
    let m;
    try { m = build(rows, this.settings()); } catch (e) { this.log('packlines: ' + e.message); return false; }
    const keepFuller = !!(opts && opts.keepFuller);
    if (!keepFuller) { m.rowsRef = rows; this.last = m; }
    const days = Array.from(new Set(Object.values(m.shifts).map(S => S.day))).sort();
    const recent = keepFuller ? [] : days.slice(-2);
    let changed = false, pchanged = false;
    for (const k in m.shifts) {
      const S = m.shifts[k];
      const cur = this.history[k];
      if (!cur || recent.indexOf(S.day) >= 0 || S.lines > cur.lines || (S.lines === cur.lines && S.scans >= cur.scans)) { this.history[k] = S; changed = true; }
      if (this.keepPeople(k, S, recent.indexOf(S.day) >= 0)) pchanged = true;
    }
    if (pchanged) { this.trimPeople(); this.savePeople(); if (!changed) this.version++; }
    if (changed) {
      const keys = Object.keys(this.history).sort();
      while (keys.length > HISTORY_KEEP) delete this.history[keys.shift()];
      this.version++;
      this.save();
    }
    return changed;
  }
  /* The one-time 60-day backfill for this page. Runs once per PC, after the
     live pull has read a task export (so SAP is known to be answering),
     and only when the history holds fewer than a week of shifts - a PC
     restored from a backup already has its history. The marker is written
     before the run starts, so a run that fails is not retried for ever;
     the Admin page's own backfill button covers that. */
  autoBackfill(app) {
    if (!app || !app.backfill || app.cloudMode) return false;
    const marker = path.join(this.dir, 'backfill.json');
    if (fs.existsSync(marker)) return false;
    const days = new Set(Object.keys(this.history).map(k => k.slice(0, 10)));
    if (days.size >= 7) {
      try { fs.writeFileSync(marker, JSON.stringify({ at: Date.now(), skipped: 'history already held ' + days.size + ' days' })); } catch (e) { /* fine */ }
      return false;
    }
    const st = app.backfill.status();
    if (st && st.running) return false;
    /* only once the live pull is on and SAP has answered it: a PC reading
       a folder, or one whose SAP is down, is not the moment to drive it */
    let pu = null;
    try { pu = app.puller && app.puller.status ? app.puller.status() : null; } catch (e) { pu = null; }
    if (!pu || !pu.enabled || pu.stopped || !(pu.sap && pu.sap.ok) || pu.lastOk === false) return false;
    const want = Math.max(1, Math.min(120, +((this.cfg.get().packlines || {}).backfillDays) || 60));
    const r = app.backfill.start({ days: want, chunk: 7 });
    try { fs.writeFileSync(marker, JSON.stringify({ at: Date.now(), days: want, started: !!r.ok, why: r.ok ? '' : (r.error || '') })); } catch (e) { /* fine */ }
    this.log('packlines: ' + (r.ok ? ('started the one-time ' + want + '-day backfill for the packer page') : ('could not start the packer backfill: ' + (r.error || ''))));
    return !!r.ok;
  }
  /* blocks pushed from the host, on the cloud copy */
  merge(blocks) {
    if (!blocks || typeof blocks !== 'object') return false;
    let changed = false;
    for (const k in blocks) { this.history[k] = blocks[k]; this.people[k] = slimShift(blocks[k]); changed = true; }
    if (changed) { this.version++; this.save(); this.trimPeople(); this.savePeople(); }
    return changed;
  }
  save() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.history));
      fs.renameSync(tmp, this.file);
    } catch (e) { this.log('packlines: could not save history: ' + e.message); }
  }
  /* the last N days of shift blocks, for the push and the page */
  recent(days) {
    const cut = dayKey(Date.now() - (days || 14) * DAY);
    const out = {};
    for (const k of Object.keys(this.history).sort()) if (k.slice(0, 10) >= cut) out[k] = this.history[k];
    return out;
  }
  /* what the page asks for: the recent blocks, this export's pack lines for
     the drill-down, and the notes */
  report(days, rows) {
    let m = this.last;
    if (rows && (!m || m.rowsRef !== rows)) {
      try { m = build(rows, this.settings()); m.rowsRef = rows; this.last = m; } catch (e) { m = null; }
    }
    const shifts = this.recent(days);
    if (m) for (const k in m.shifts) if (!shifts[k]) shifts[k] = m.shifts[k];
    const benches = {};
    for (const k in shifts) for (const b in shifts[k].benches) {
      const B = benches[b] || (benches[b] = { lines: 0, people: {} });
      B.lines += shifts[k].benches[b].lines;
      for (const w in shifts[k].benches[b].people) B.people[w] = (B.people[w] || 0) + shifts[k].benches[b].people[w];
    }
    return {
      v: this.version, days: days, shifts, benches,
      packLines: m ? compactLines(m) : [], packLineCols: LINE_COLS,
      units: m ? m.units : { lb: 'LB', vol: 'FT3' },
      options: this.settings(),
      notes: m ? m.notes : ['No task export has been read yet.'],
      exportRows: m ? m.rowsUsed : 0, exportDupes: m ? m.dupes : 0, builtAt: m ? m.builtAt : null
    };
  }
}

function toCsv(rows) {
  const cell = v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
function summaryRows(shifts) {
  const head = ['Day', 'Shift', 'Packer', 'Lines', 'Scans', 'Pieces', 'Cartons', 'Pallets', 'Units to loading', 'Weight', 'Cube', 'Active hours', 'Productive %', 'Lines per hour', 'First', 'Last', 'Benches', 'Delivery lines (traced)', 'Orders (traced)', 'Lines with known delivery'];
  const body = [];
  Object.keys(shifts).sort().forEach(sk => {
    const S = shifts[sk];
    Object.keys(S.packers).sort((a, b) => S.packers[b].lines - S.packers[a].lines).forEach(who => {
      const P = S.packers[who];
      body.push([S.day, S.name, who, P.lines, P.scans, P.pieces, P.cartons, P.pallets, P.out, Math.round(P.lb * 10) / 10, Math.round(P.vol * 100) / 100,
        Math.round(P.hours * 100) / 100, P.prodPct == null ? '' : P.prodPct, Math.round(P.rate * 10) / 10, P.first ? clock(P.first) : '', P.last ? clock(P.last) : '',
        Object.keys(P.benches).sort().join(' '), P.delivLines, P.orders, P.lines ? Math.round(100 * P.known / P.lines) + '%' : '']);
    });
  });
  return [head].concat(body);
}

module.exports = { slimShift, PEOPLE_DAYS, DEFAULTS, build, PackHist, compactLines, LINE_COLS, summaryRows, toCsv, msOf, dayKey, clock, missingColumns, activeWindows, subtractBlocked, shiftShape };
