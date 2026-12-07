'use strict';
/* The front page's pick/pack chart, from this time yesterday to now
   (7 Dec 2026).

   One slot a clock hour, the last 24 of them, with the hours the building is
   closed left out rather than drawn as hours where nothing happened. Each
   slot's pick lines and pack lines are split by the shift that did them, so
   last night's 2nd shift and this morning's 1st sit side by side.

   Pick lines come from the picker history (today's entry is rewritten on
   every pull, yesterday's is kept), so this is the same count the picker
   page and the front page header use. Pack lines come from the pack report
   over the task export. Both are read in calendar hours: the shift a pack
   line belongs to is filed under the day the shift began, so a 2nd-shift
   line at 00:15 is moved onto the next calendar day here. */
const model = require('./model');
const schedule = require('./schedule');
const board = require('./board');

const HOUR = 3600000;
function hourStart(ms){ const d = new Date(ms); d.setMinutes(0, 0, 0); return d.getTime(); }
function day0Of(key){ const p = String(key).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]).getTime(); }

function build(app, now){
  now = now || Date.now();
  const sched = board.schedOf(app);
  const clk = schedule.clock(sched);
  const cur = hourStart(now);
  const slots = [], byAt = {};
  for(let i = 23; i >= 0; i--){
    const at = cur - i * HOUR;
    if(i > 0 && !clk.workMs(at, at + HOUR)) continue;          // closed: not drawn
    const s = { at, key: model.dayKey(new Date(at)), h: new Date(at).getHours(), now: i === 0, pick: {}, pack: {} };
    slots.push(s); byAt[at] = s;
  }
  const add = (map, k, n) => { if(n > 0) map[k] = (map[k] || 0) + n; };

  /* pick: every picker's lines in that hour, under the shift that did them */
  const hist = (app.pickers && app.pickers.history) || {};
  slots.forEach(s => {
    const entry = hist[s.key];
    if(!entry || !entry.pickers) return;
    for(const who in entry.pickers){
      const r = entry.pickers[who];
      const lines = b => b ? (b.lines != null ? b.lines : (b.n || 0)) : 0;
      if(r.shifts && Object.keys(r.shifts).length){
        for(const k in r.shifts) add(s.pick, k, lines((r.shifts[k].byHour || {})[s.h]));
      } else {
        add(s.pick, schedule.shiftAt(sched, s.key, s.h).name, lines((r.byHour || {})[s.h]));
      }
    }
  });

  /* pack: lines into cartons, per shift, moved back onto the clock */
  let packOk = false;
  if(app.packhist){
    try{
      const rep = app.packhist.report(2, app.ingest.fullRows('wh'));
      packOk = true;
      Object.values(rep.shifts || {}).forEach(S => {
        const def = schedule.shiftsOn(sched, S.day).find(x => x.name === S.name);
        const startH = def ? def.start : 0, crosses = def ? def.end > 24 : false;
        for(const h in (S.hr || {})){
          const hh = +h, next = crosses && hh < Math.floor(startH);
          const at = day0Of(S.day) + (next ? 24 : 0) * HOUR + hh * HOUR;
          /* the day's start moved by daylight saving is not worth a wrong hour */
          const slot = byAt[hourStart(at)];
          if(slot) add(slot.pack, S.name, S.hr[h]);
        }
      });
    }catch(e){ packOk = false; }
  }

  /* shifts in the schedule's own order, so a colour always means one shift */
  const names = schedule.names(sched);
  slots.forEach(s => Object.keys(s.pick).concat(Object.keys(s.pack)).forEach(k => { if(names.indexOf(k) < 0) names.push(k); }));
  const total = { pick: {}, pack: {} };
  slots.forEach(s => { for(const k in s.pick) add(total.pick, k, s.pick[k]); for(const k in s.pack) add(total.pack, k, s.pack[k]); });
  return { now, from: cur - 23 * HOUR, shifts: names, slots, total, packOk, closedSkipped: 24 - slots.length };
}

module.exports = { build };
