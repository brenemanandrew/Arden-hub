/* Replen report: who is doing the replenishments, how fast, and into which
   racks. Built from the same warehouse task export the pick side reads
   (Activity REPL), so nothing new is pulled from SAP.

   A replen is two confirmed steps (pull down, then put into the rack), and
   the two steps can be two different people. Each step is credited to
   whoever confirmed it. Where the export carries Destination Storage Type,
   a step whose destination is a known pick area (Flow, Static, P007...) is
   the put into the rack, which is one replen done; the other step is the
   pull down. Without that column the area falls back to the source storage
   type and replens are steps / 2, and the report says so.

   Time:
   - rate: steps an hour of active time, the picker report's method (a
     confirmation owns the clock until the next one, capped at the active
     window, so a break is not counted as work).
   - minutes per replen: active minutes / replens credited. */
const model = require('./model');
const { activeHours } = require('./pickers');

const s = v => String(v == null ? '' : v).trim();

function areaRules(text){
  return String(text || '').split('\n').map(l => l.split('=')).filter(p => p.length === 2)
    .map(p => ({ prefix: p[0].trim().toUpperCase(), area: p[1].trim() })).filter(r => r.prefix)
    .sort((a, b) => b.prefix.length - a.prefix.length);
}

function build(rows, opts){
  const o = opts || {};
  const todayKey = o.todayKey;
  const windowMin = o.windowMin || 30;
  const hIdx = model.headerIndex(rows, ['warehouse task'], 12);
  if(hIdx < 0) throw new Error('no Warehouse Task header');
  const H = model.norm(rows[hIdx]);
  const find = model.makeFinder(H);
  const c = {
    act: find('activity'), stat: find('warehouse task status'), who: find('confirmed by'),
    date: find('confirmation date'), time: find('confirmation time'),
    dType: find('destination storage type'), dBin: find('destination storage bin'),
    sType: find('source storage type'), sBin: find('source storage bin'),
    prod: find('product'), qty: find('source target qty') >= 0 ? find('source target qty') : find('quantity')
  };
  const derived = c.stat < 0 && c.date >= 0;
  if(c.act < 0 || (c.stat < 0 && !derived)) throw new Error('missing Activity / Warehouse Task Status');
  if(c.who < 0 || c.time < 0) throw new Error('missing Confirmed By or Confirmation Time');
  const haveDest = c.dType >= 0;
  const rules = areaRules(o.areaMap);
  const areaOf = st => { const r = rules.find(x => st.indexOf(x.prefix) === 0); return r ? r.area : ''; };
  /* a rack a replen fills: any mapped area except reserve stock, which is
     where the stock comes from, not where it goes */
  const rackOf = st => { const a = areaOf(st); return /warehouse stock|reserve/i.test(a) ? '' : a; };

  const people = {}, areas = {}, hours = {}, recent = [];
  let steps = 0, puts = 0, open = 0;
  for(let i = hIdx + 1; i < rows.length; i++){
    const r = rows[i] || [];
    if(s(r[c.act]).toUpperCase() !== 'REPL') continue;
    const dType = haveDest ? s(r[c.dType]).toUpperCase() : '', sType = c.sType >= 0 ? s(r[c.sType]).toUpperCase() : '';
    const dArea = haveDest ? rackOf(dType) : '';
    /* the area a replen belongs to: the rack it fills, else where it came from */
    const area = dArea || (haveDest ? (dType ? 'Other (' + dType + ')' : 'Other') : (areaOf(sType) || 'Other'));
    const status = derived ? (s(r[c.date]) ? 'C' : '') : s(r[c.stat]).toUpperCase();
    const a = areas[area] = areas[area] || { area, done: 0, steps: 0, open: 0 };
    if(!status){ if(!haveDest || dArea){ open++; a.open++; } continue; }
    if(status !== 'C') continue;
    if(c.date >= 0){ const d = model.parseExcelDate(r[c.date]); if(d && model.dayKey(d) !== todayKey) continue; }
    const ms = model.parseExcelTime(r[c.time]);
    if(!ms) continue;
    const h = ms / 3600000, who = s(r[c.who]) || '(no name)';
    const isPut = haveDest ? !!dArea : null;
    steps++; a.steps++;
    if(isPut){ puts++; a.done++; }
    const p = people[who] = people[who] || { name: who, steps: 0, puts: 0, pulls: 0, times: [], areas: {}, first: h, last: h };
    p.steps++; p.times.push(h);
    if(isPut === true){ p.puts++; p.areas[area] = (p.areas[area] || 0) + 1; }
    else if(isPut === false) p.pulls++;
    else p.areas[area] = (p.areas[area] || 0) + 1;
    p.first = Math.min(p.first, h); p.last = Math.max(p.last, h);
    const hk = Math.floor(h); hours[hk] = (hours[hk] || 0) + (isPut === false ? 0 : 1);
    recent.push({ h, who, area, put: isPut, product: c.prod >= 0 ? s(r[c.prod]) : '', qty: c.qty >= 0 ? s(r[c.qty]) : '',
      from: c.sBin >= 0 ? s(r[c.sBin]) : sType, to: c.dBin >= 0 ? s(r[c.dBin]) : dType });
  }
  /* without the destination column every step counts half a replen */
  /* each step is half a replen to whoever confirmed it, so the person who
     pulls down and the person who puts away share the credit */
  const credit = p => p.steps / 2;
  const list = Object.values(people).map(p => {
    const act = activeHours(p.times, windowMin);
    const done = credit(p);
    return { name: p.name, replens: Math.round(done * 10) / 10, steps: p.steps, puts: haveDest ? p.puts : null, pulls: haveDest ? p.pulls : null,
      activeH: Math.round(act * 100) / 100, stepsPerHour: act > 0 ? Math.round(p.steps / act * 10) / 10 : null,
      replensPerHour: act > 0 ? Math.round(done / act * 10) / 10 : null,
      minPerReplen: done > 0 ? Math.round(act * 60 / done * 10) / 10 : null,
      first: p.first, last: p.last,
      areas: Object.keys(p.areas).map(k => ({ area: k, n: haveDest ? p.areas[k] : p.areas[k] / 2 })).sort((x, y) => y.n - x.n) };
  }).sort((x, y) => y.replens - x.replens || y.steps - x.steps);
  const done = haveDest ? puts : steps / 2;
  if(!haveDest) Object.keys(hours).forEach(k => { hours[k] = hours[k] / 2; });
  const totalAct = list.reduce((t, p) => t + p.activeH, 0);
  return {
    day: todayKey, haveDest,
    method: haveDest ? 'Destination Storage Type is in the export: a step into a rack is one replen done, the other step is the pull down. Each step is half a replen to whoever confirmed it.'
                     : 'Destination Storage Type is not in the export: area is the source storage type and replens are steps / 2. Add Destination Storage Type to the task layout to split by rack.',
    summary: { replens: Math.round(done), steps, open, people: list.length, activeH: Math.round(totalAct * 10) / 10,
      replensPerHour: totalAct > 0 ? Math.round(steps / 2 / totalAct * 10) / 10 : null,
      minPerReplen: steps > 0 ? Math.round(totalAct * 60 / (steps / 2) * 10) / 10 : null },
    areas: Object.values(areas).map(a => ({ area: a.area, replens: haveDest ? a.done : Math.round(a.steps / 2), steps: a.steps, open: a.open }))
      .filter(a => a.replens || a.open || (!haveDest && a.steps)).sort((x, y) => (y.replens + y.open) - (x.replens + x.open)),
    people: list, hours,
    recent: recent.sort((x, y) => y.h - x.h).slice(0, 40)
  };
}

module.exports = { build };
