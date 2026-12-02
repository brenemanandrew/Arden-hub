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
    /* SAP's own export abbreviates these two headers; both spellings are looked for */
    dType: find('destination storage type', 'dest. storage type'), dBin: find('destination storage bin', 'dest. stor. bin', 'dest. storage bin'),
    sType: find('source storage type'), sBin: find('source storage bin'),
    prod: find('product'), qty: find('source target qty', 'src trgt qty buom', 'act. qty dest. buom') >= 0 ? find('source target qty', 'src trgt qty buom', 'act. qty dest. buom') : find('quantity')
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
  const standard = haveDest ? againstStandard(Object.values(people), list, o.targets) : null;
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
    people: list, hours, standard,
    recent: recent.sort((x, y) => y.h - x.h).slice(0, 40)
  };
}

/* The crew against the replen standard.

   The floor's rates are a replen an hour by where the stock goes: twelve
   into the flow and static racks (forward pick), eight into P007 (pallet
   land). A replen there is the whole job, the pull down and the put away.

   So a put into a rack is worth 1/rate hours of work, and a person's
   percent of standard is the work their replens were worth over the hours
   they were active. A person who only pulled has no rack of their own in
   the export (a pull's destination is blank), so their half replens are
   valued at the crew's mix of racks.

   Each rack type's own rate needs hours, and nobody clocks into a rack:
   a person's active hours are shared between the rack types in proportion
   to the work they did in each. That makes the two rates add back up to
   the crew figure rather than being two unrelated guesses.

   Somebody who confirmed a handful of steps in passing is not the replen
   crew, and their half hour of "active" time would drag the rate down, so
   the rates are over people with at least `minSteps` steps. */
const GROUPS = { fp: { label: 'Forward pick', hint: 'flow and static racks' }, pl: { label: 'P007', hint: 'pallet land' } };
function groupOf(area){ return /^p007$/i.test(area) ? 'pl' : (/^(flow|static)$/i.test(area) ? 'fp' : ''); }
function againstStandard(raw, list, targets){
  const t = targets || {};
  const rate = { fp: +t.fpPerHour > 0 ? +t.fpPerHour : 12, pl: +t.plPerHour > 0 ? +t.plPerHour : 8 };
  const minSteps = t.minSteps != null && +t.minSteps >= 0 ? +t.minSteps : 10;
  const byName = {}; list.forEach(p => { byName[p.name] = p; });
  const crew = raw.filter(p => p.steps >= minSteps);
  /* the crew's mix of racks, for people with no puts of their own */
  const mix = { fp: 0, pl: 0 };
  crew.forEach(p => { for(const a in p.areas){ const g = groupOf(a); if(g) mix[g] += p.areas[a]; } });
  const mixTot = mix.fp + mix.pl;
  const G = { fp: { done: 0, hours: 0, work: 0 }, pl: { done: 0, hours: 0, work: 0 } };
  let work = 0, hours = 0;
  const one = p => {
    const own = { fp: 0, pl: 0 };
    for(const a in p.areas){ const g = groupOf(a); if(g) own[g] += p.areas[a]; }
    const ownTot = own.fp + own.pl;
    const share = ownTot ? { fp: own.fp / ownTot, pl: own.pl / ownTot } : (mixTot ? { fp: mix.fp / mixTot, pl: mix.pl / mixTot } : null);
    if(!share) return null;
    const replens = p.steps / 2;
    const w = { fp: replens * share.fp / rate.fp, pl: replens * share.pl / rate.pl };
    return { replens: { fp: replens * share.fp, pl: replens * share.pl }, work: w, total: w.fp + w.pl };
  };
  raw.forEach(p => {
    const rec = byName[p.name], v = one(p);
    if(rec) rec.pct = v && rec.activeH > 0 ? Math.round(v.total / rec.activeH * 100) : null;
    if(!v || !rec || p.steps < minSteps || !(rec.activeH > 0)) return;
    work += v.total; hours += rec.activeH;
    for(const g of ['fp', 'pl']){
      G[g].done += v.replens[g]; G[g].work += v.work[g];
      G[g].hours += v.total > 0 ? rec.activeH * v.work[g] / v.total : 0;
    }
  });
  const r1 = n => Math.round(n * 10) / 10;
  const groups = {};
  for(const g of ['fp', 'pl']){
    const x = G[g], actual = x.hours > 0 ? x.done / x.hours : null;
    groups[g] = { label: GROUPS[g].label, hint: GROUPS[g].hint, target: rate[g], replens: r1(x.done), hours: r1(x.hours),
      rate: actual == null ? null : r1(actual), pct: actual == null ? null : Math.round(actual / rate[g] * 100) };
  }
  return { groups, pct: hours > 0 ? Math.round(work / hours * 100) : null, workHours: r1(work), activeHours: r1(hours),
    crew: crew.length, minSteps, basis: 'active hours' };
}

module.exports = { build, againstStandard };
