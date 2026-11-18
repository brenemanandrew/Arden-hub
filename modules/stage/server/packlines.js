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
    let changed = false;
    for (const k in m.shifts) {
      const S = m.shifts[k];
      const cur = this.history[k];
      if (!cur || recent.indexOf(S.day) >= 0 || S.lines > cur.lines || (S.lines === cur.lines && S.scans >= cur.scans)) { this.history[k] = S; changed = true; }
    }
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
    for (const k in blocks) { this.history[k] = blocks[k]; changed = true; }
    if (changed) { this.version++; this.save(); }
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

module.exports = { DEFAULTS, build, PackHist, compactLines, LINE_COLS, summaryRows, toCsv, msOf, dayKey, clock, missingColumns, activeWindows, subtractBlocked, shiftShape };
