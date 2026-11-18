'use strict';
/* Delivery lines picked today, remembered rather than re-counted.

   The order export is a snapshot of the orders still open. A line picked
   at nine shows up in the next read with today's Actual Pick Date; when
   its order ships at eleven the whole order leaves the report and takes
   that line with it. So "lines picked today" counted off the snapshot
   peaks mid-morning and erodes all afternoon - 867 at noon, 473 an hour
   later, with nothing unpicked in between. On 23 Oct 2026 the floor had
   1,056 lines picked and the board said 480.

   Picked is an event. Once a line has been picked today it stays picked
   today, whatever the report does next. So this remembers every line it
   has ever seen carrying today's date, and the day's figure is the size of
   that memory, not the size of the latest file. The pull runs every minute
   or two and an order ships hours after its last pick, so every line is
   seen at least once before it goes.

   A line has no item number in this export, so its identity is the stable
   columns together. Two rows that are the same on all of them are kept as
   two: each key remembers the most copies of itself any single snapshot
   showed, and the day's count is the sum of those. That is exact for the
   real duplicate and never double-counts a line that merely came round
   again in the next read.

   Kept on disk, a fortnight at a time, so a restart in the afternoon does
   not forget the morning. Sent up to the cloud copy with everything else,
   because the copy only ever sees the latest snapshot and would erode on
   its own. */
const fs = require('fs');
const path = require('path');
const model = require('./model');

const KEEP_DAYS = 14;

class LinesSeen {
  constructor(cfg, log){
    this.cfg = cfg;
    this.log = log || (() => {});
    this.dir = path.join(cfg.dataDir, 'lines');
    this.file = path.join(this.dir, 'seen.json');
    this.days = {};    // dayKey -> { key -> most copies seen in one snapshot }
    this.version = 0;
    try{ fs.mkdirSync(this.dir, { recursive: true }); }catch(e){}
    try{
      const t = fs.readFileSync(this.file, 'utf8');
      this.days = JSON.parse(t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t) || {};
    }catch(e){ this.days = {}; }
  }

  /* One read of the order export. Returns true when the memory grew. */
  observe(rows, now){
    if(!rows || !rows.length) return false;
    const hIdx = model.headerIndex(rows, ['consolidation', 'picking', 'document'], 8);
    if(hIdx < 0) return false;
    const find = model.makeFinder(model.norm(rows[hIdx]));
    const cCg = find('consolidation group', 'consolidation grp', 'consolidation');
    const cPDate = find('actual pick date', 'actual pick');
    if(cCg < 0 || cPDate < 0) return false;
    /* everything that tells one line from another, in this export */
    const ident = ['erp document', 'sales order', 'product', 'quantity', 'storage bin', 'item type']
      .map(n => find(n)).filter(i => i >= 0);
    const cell = (r, i) => String(r[i] == null ? '' : r[i]).trim();

    // what this one snapshot shows, before it is merged into the memory
    const snap = {};
    for(let i = hIdx + 1; i < rows.length; i++){
      const r = rows[i] || [];
      const cg = model.normCg(r[cCg]); if(!cg) continue;
      const pd = model.parseExcelDate(cell(r, cPDate)); if(!pd) continue;
      const day = model.dayKey(pd);
      const key = cg + '|' + ident.map(i => cell(r, i)).join('|');
      const d = snap[day] = snap[day] || {};
      d[key] = (d[key] || 0) + 1;
    }
    let grew = false;
    for(const day in snap){
      const have = this.days[day] = this.days[day] || {};
      for(const key in snap[day]){
        if(!(have[key] >= snap[day][key])){ have[key] = snap[day][key]; grew = true; }
      }
    }
    if(grew){ this.prune(now || Date.now()); this.version++; this.save(); }
    return grew;
  }

  count(day){
    const d = this.days[day]; if(!d) return 0;
    let n = 0; for(const k in d) n += d[k];
    return n;
  }

  /* the recent days as counts only - the keys stay here */
  payload(){
    const out = {};
    Object.keys(this.days).sort().slice(-3).forEach(k => { out[k] = this.count(k); });
    return { days: out };
  }

  prune(now){
    const cut = model.dayKey(new Date(now - KEEP_DAYS * 86400000));
    for(const k in this.days) if(k < cut) delete this.days[k];
  }

  save(){
    try{
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.days));
      fs.renameSync(tmp, this.file);
    }catch(e){ this.log('lines: could not save what was seen: ' + e.message); }
  }
}

module.exports = { LinesSeen };
