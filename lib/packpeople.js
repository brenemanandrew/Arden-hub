'use strict';
/* ============================================================
   Packers over time: the picker "People" view, for packers.

   Staging Lane Health keeps one block per shift per day for the pack
   benches (server/packlines.js, pushed up from the host PC with the
   picker rollup). Its own /packers page reads them a day at a time. This
   folds the same blocks into one row per person over a week, a month or
   a quarter, the way /people does for pickers, so the two crews are read
   the same way: how much, how fast, how much of the shift was spent
   packing, and the trend.

   Nothing is recomputed from raw rows. Lines, hours and productive time
   are the module's own figures per shift; this only adds them up.
   ============================================================ */

function r1(v) { return Math.round(v * 10) / 10; }

/* one report from /stage/api/packers?days=N -> rows per person */
function summarise(rep, opts) {
  const o = opts || {};
  const shifts = (rep && rep.shifts) || {};
  const keys = Object.keys(shifts).sort();
  const shiftNames = Array.from(new Set(keys.map(k => shifts[k].name).filter(Boolean)));
  const wantShift = o.shift && o.shift !== 'all' ? o.shift : null;
  const people = {};
  const team = { lines: 0, hours: 0, worth: 0, cartons: 0, pieces: 0, out: 0, lb: 0, shifts: 0 };
  const byDay = {};
  const days = new Set();
  let from = null, to = null;
  for (const k of keys) {
    const S = shifts[k];
    if (wantShift && S.name !== wantShift) continue;
    if (!S.packers || !Object.keys(S.packers).length) continue;
    days.add(S.day); if (!from || S.day < from) from = S.day; if (!to || S.day > to) to = S.day;
    team.shifts++;
    const worth = S.dayHours > 0 ? S.dayHours : 6.5;
    const D = byDay[S.day] || (byDay[S.day] = { day: S.day, lines: 0, hours: 0, people: new Set() });
    for (const who in S.packers) {
      const P = S.packers[who];
      if (!P || !(P.lines > 0 || P.scans > 0)) continue;
      const row = people[who] || (people[who] = { who, lines: 0, scans: 0, pieces: 0, cartons: 0, pallets: 0, out: 0, lb: 0, vol: 0, hours: 0, worth: 0, shifts: 0, days: new Set(), benches: {}, lane: { truck: 0, parcel: 0 }, byShift: {}, series: {} });
      row.lines += P.lines || 0; row.scans += P.scans || 0; row.pieces += P.pieces || 0; row.cartons += P.cartons || 0; row.pallets += P.pallets || 0;
      row.out += P.out || 0; row.lb += P.lb || 0; row.vol += P.vol || 0; row.hours += P.hours || 0; row.worth += worth; row.shifts++;
      row.days.add(S.day); row.byShift[S.name] = (row.byShift[S.name] || 0) + (P.lines || 0);
      for (const b in (P.benches || {})) row.benches[b] = (row.benches[b] || 0) + P.benches[b];
      if (P.lane) { row.lane.truck += P.lane.truck || 0; row.lane.parcel += P.lane.parcel || 0; }
      const sd = row.series[S.day] || (row.series[S.day] = { day: S.day, lines: 0, hours: 0, worth: 0, shifts: [] });
      sd.lines += P.lines || 0; sd.hours += P.hours || 0; sd.worth += worth;
      sd.shifts.push({ shift: S.name, lines: P.lines || 0, hours: r1(P.hours || 0), rate: P.rate != null ? r1(P.rate) : (P.hours > 0.2 ? r1(P.lines / P.hours) : null), prod: P.prodPct == null ? null : P.prodPct, cartons: P.cartons || 0, pieces: P.pieces || 0, first: P.first || 0, last: P.last || 0 });
      team.lines += P.lines || 0; team.hours += P.hours || 0; team.worth += worth; team.cartons += P.cartons || 0; team.pieces += P.pieces || 0; team.out += P.out || 0; team.lb += P.lb || 0;
      D.lines += P.lines || 0; D.hours += P.hours || 0; D.people.add(who);
    }
  }
  const dayList = Array.from(days).sort();
  const rows = Object.keys(people).map(who => {
    const p = people[who];
    const prodVals = Object.keys(p.series).map(d => p.series[d]).filter(s => s.worth > 0).map(s => Math.min(100, Math.round(s.hours / s.worth * 100)));
    const lane = p.lane.truck || p.lane.parcel ? (p.lane.truck > p.lane.parcel * 2 ? 'truck' : p.lane.parcel > p.lane.truck * 2 ? 'parcel' : 'both') : '';
    return {
      who, lines: p.lines, scans: p.scans, pieces: p.pieces, cartons: p.cartons, pallets: p.pallets, out: p.out,
      lb: Math.round(p.lb), vol: r1(p.vol), hours: r1(p.hours), worth: r1(p.worth), shifts: p.shifts, days: p.days.size,
      rate: p.hours > 0.2 ? r1(p.lines / p.hours) : null,
      linesPerDay: p.days.size ? Math.round(p.lines / p.days.size) : null,
      productive: p.worth > 0.5 ? Math.min(100, Math.round(p.hours / p.worth * 100)) : null,
      prodMedian: prodVals.length ? prodVals.sort((a, b) => a - b)[prodVals.length >> 1] : null,
      lane, benches: Object.keys(p.benches).sort(), shiftMix: p.byShift,
      /* one point per day in the window, blank where the person was off,
         so the sparkline keeps everyone on the same time axis */
      spark: dayList.map(d => p.series[d] ? r1(p.series[d].hours > 0.2 ? p.series[d].lines / p.series[d].hours : 0) : null),
      detail: dayList.filter(d => p.series[d]).map(d => { const s = p.series[d]; return { day: d, lines: s.lines, hours: r1(s.hours), rate: s.hours > 0.2 ? r1(s.lines / s.hours) : null, productive: s.worth > 0 ? Math.min(100, Math.round(s.hours / s.worth * 100)) : null, shifts: s.shifts }; })
    };
  }).sort((a, b) => (b.rate || 0) - (a.rate || 0) || b.lines - a.lines);
  const rates = rows.filter(x => x.rate != null && x.lines >= 20).map(x => x.rate).sort((a, b) => a - b);
  const prods = rows.filter(x => x.productive != null && x.lines >= 20).map(x => x.productive).sort((a, b) => a - b);
  return {
    ok: true, days: rep ? rep.days : null, from, to, dayCount: dayList.length, shiftNames, shift: wantShift || 'all',
    team: {
      people: rows.length, lines: team.lines, hours: r1(team.hours), cartons: team.cartons, pieces: team.pieces, out: team.out, lb: Math.round(team.lb), shifts: team.shifts,
      rate: team.hours > 0.2 ? r1(team.lines / team.hours) : null,
      medianRate: rates.length ? rates[rates.length >> 1] : null,
      medianProductive: prods.length ? prods[prods.length >> 1] : null,
      linesPerPackerDay: rows.length ? Math.round(team.lines / rows.reduce((a, x) => a + x.days, 0) || 0) : null
    },
    byDay: dayList.map(d => ({ day: d, lines: byDay[d].lines, hours: r1(byDay[d].hours), people: byDay[d].people.size, rate: byDay[d].hours > 0.2 ? r1(byDay[d].lines / byDay[d].hours) : null })),
    people: rows,
    options: rep ? rep.options || null : null, units: rep ? rep.units || null : null,
    notes: rep && Array.isArray(rep.notes) ? rep.notes : [],
    cloud: !!(rep && rep.cloud), v: rep ? rep.v : null
  };
}

/* the report for today only: lines and lines an hour on the shift that is
   running, for the Shift card. shiftName null = whole day. */
function today(rep, todayKey, shiftName) {
  const shifts = (rep && rep.shifts) || {};
  const sum = (name) => {
    let lines = 0, hours = 0; const who = new Set(); let any = false;
    for (const k in shifts) {
      const S = shifts[k];
      if (S.day !== todayKey) continue;
      if (name && S.name !== name) continue;
      any = true;
      for (const w in S.packers || {}) { const P = S.packers[w]; if (!P || !P.lines) continue; lines += P.lines; hours += P.hours || 0; who.add(w); }
    }
    return { available: any && lines > 0, lines, hours: r1(hours), packers: who.size, rate: hours > 0.2 ? r1(lines / hours) : null };
  };
  /* the block for the shift that is running is filed a little after the
     shift starts; until then the day so far is the honest figure */
  if (shiftName) { const s = sum(shiftName); if (s.available) return Object.assign(s, { scope: shiftName }); }
  return Object.assign(sum(null), { scope: 'today' });
}

module.exports = { summarise, today };
