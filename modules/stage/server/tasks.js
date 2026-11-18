'use strict';
/* Task confirmations seen today, so a narrow export can never lose them.

   SAP hands warehouse tasks over by CREATION date, and the scheduled pull
   can only ask for as many days of it as fit under the row ceiling. On
   23 Oct 2026 that window collapsed to a single day, and every pick
   confirmed that day against a wave released earlier simply was not in the
   file. The floor had 1,056 lines picked; the picker page said 194. Then
   the row ceiling was raised, the window widened to two days, and the gap
   closed to about a tenth - the picks against waves older than that.

   A backfill reads a wide window and finds them. But the live pull wrote
   today's record outright on every read, so two minutes after the backfill
   the narrow file had replaced the wide one and the picks were gone again.

   A confirmation is an event. Once a task has been confirmed today it stays
   confirmed today, whatever the next export happens to contain. So this
   keeps every confirmed row it has seen for today and yesterday, keyed by
   the task number, and hands the live file back with whatever it is
   missing put back in. Every reader - the picker page, the classic board,
   the quad, the shift report, the cloud copy - gets the file as it would be
   if the window were always wide enough, and never has to know.

   Open rows are not kept: they are the live file's business, and a task
   that is open in this read and gone in the next was cancelled, not lost.
   Only today and yesterday are kept; earlier days belong to the rollup and
   are written by the backfill alone, which nothing overwrites. */
const fs = require('fs');
const path = require('path');
const model = require('./model');

const DAY = 86400000;

/* column positions by name, the way the rest of the model finds them */
function columns(header){
  const find = model.makeFinder(model.norm(header));
  return {
    task: find('warehouse task'),
    item: find('wt item'),
    cdate: find('confirmation date'),
    ctime: find('confirmation time'),
    doc: find('document'), ditem: find('document item'), who: find('confirmed by')
  };
}
const cell = (r, i) => i < 0 ? '' : String(r[i] == null ? '' : r[i]).trim();

/* What tells one confirmed row from another. The task number alone would
   do in EWM; the item rides along because one task can carry several. When
   a layout has no task column at all, the line and the moment of
   confirmation stand in. */
function keyOf(r, c){
  if(c.task >= 0) return cell(r, c.task).replace(/^0+/, '') + '|' + cell(r, c.item);
  return cell(r, c.doc) + '|' + cell(r, c.ditem) + '|' + cell(r, c.who) + '|' + cell(r, c.cdate) + '|' + cell(r, c.ctime);
}

class TasksSeen {
  constructor(cfg, log){
    this.cfg = cfg;
    this.log = log || (() => {});
    this.dir = path.join(cfg.dataDir, 'tasks');
    this.days = {};        // dayKey -> { header: [...], rows: { key -> row } }
    this.version = 0;
    try{ fs.mkdirSync(this.dir, { recursive: true }); }catch(e){}
    this.load();
  }

  /* Put the confirmed rows of an export into the memory. `now` decides
     which days are still today and yesterday. Returns true when it grew. */
  observe(rows, now){
    if(!rows || rows.length < 2) return false;
    const hIdx = model.headerIndex(rows, ['warehouse task', 'activity', 'confirm'], 8);
    if(hIdx < 0) return false;
    const header = rows[hIdx];
    const c = columns(header);
    if(c.cdate < 0) return false;
    const today = model.dayKey(new Date(now)), yest = model.dayKey(new Date(now - DAY));
    let grew = false;
    for(let i = hIdx + 1; i < rows.length; i++){
      const r = rows[i]; if(!r) continue;
      const d = model.parseExcelDate(cell(r, c.cdate)); if(!d) continue;
      const k = model.dayKey(d);
      if(k !== today && k !== yest) continue;
      const day = this.dayFor(k, header);
      const key = keyOf(this.realign(r, header, day.header), columns(day.header));
      if(!(key in day.rows)){ day.rows[key] = this.realign(r, header, day.header); grew = true; }
    }
    if(grew){ this.prune(now); this.version++; this.save(); }
    return grew;
  }

  /* The export with everything it is missing put back: its own rows, then
     every remembered confirmation for today and yesterday that it does not
     carry, each in this export's column order. Open rows pass through
     untouched. */
  augment(rows, now){
    if(!rows || rows.length < 2) return rows;
    const hIdx = model.headerIndex(rows, ['warehouse task', 'activity', 'confirm'], 8);
    if(hIdx < 0) return rows;
    const header = rows[hIdx];
    const c = columns(header);
    if(c.cdate < 0) return rows;
    const have = new Set();
    for(let i = hIdx + 1; i < rows.length; i++){ const r = rows[i]; if(r) have.add(keyOf(r, c)); }
    const extra = [];
    const today = model.dayKey(new Date(now || Date.now())), yest = model.dayKey(new Date((now || Date.now()) - DAY));
    for(const k of [yest, today]){
      const day = this.days[k]; if(!day) continue;
      for(const key in day.rows){
        if(have.has(key)) continue;
        extra.push(this.realign(day.rows[key], day.header, header));
      }
    }
    if(!extra.length) return rows;
    this.added = extra.length;
    return rows.concat(extra);
  }

  /* a day's rows as an export of their own, header first - what the
     backfill files and what a test reads back */
  rowsFor(k){
    const day = this.days[k]; if(!day) return null;
    return [day.header].concat(Object.keys(day.rows).map(key => day.rows[key]));
  }
  count(k){ const day = this.days[k]; return day ? Object.keys(day.rows).length : 0; }

  dayFor(k, header){
    if(!this.days[k]) this.days[k] = { header: header.slice(), rows: {} };
    return this.days[k];
  }
  /* a row from one layout, in another's column order; a column the target
     does not have is dropped, one the source does not have is blank */
  realign(r, from, to){
    if(from === to) return r;
    const f = model.norm(from), t = model.norm(to);
    if(f.length === t.length && f.every((x, i) => x === t[i])) return r;
    const at = {}; f.forEach((n, i) => { if(!(n in at)) at[n] = i; });
    return t.map(n => (n in at) ? r[at[n]] : '');
  }
  prune(now){
    const keep = new Set([model.dayKey(new Date(now)), model.dayKey(new Date(now - DAY))]);
    for(const k in this.days) if(!keep.has(k)){ delete this.days[k]; try{ fs.unlinkSync(this.fileFor(k)); }catch(e){} }
  }
  fileFor(k){ return path.join(this.dir, 'seen-' + k + '.json'); }
  load(){
    let names = []; try{ names = fs.readdirSync(this.dir); }catch(e){ return; }
    for(const n of names){
      const m = /^seen-(\d{4}-\d{2}-\d{2})\.json$/.exec(n); if(!m) continue;
      try{
        const t = fs.readFileSync(path.join(this.dir, n), 'utf8');
        const d = JSON.parse(t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t);
        if(d && Array.isArray(d.header) && d.rows) this.days[m[1]] = d;
      }catch(e){}
    }
  }
  save(){
    for(const k in this.days){
      try{
        const tmp = this.fileFor(k) + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(this.days[k]));
        fs.renameSync(tmp, this.fileFor(k));
      }catch(e){ this.log('tasks: could not save what was seen for ' + k + ': ' + e.message); }
    }
  }
}

module.exports = { TasksSeen };
