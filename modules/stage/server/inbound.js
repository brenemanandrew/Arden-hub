'use strict';
/* SAP inbound deliveries for the Receiving page (14 Dec 2026).

   Two EWM exports, each brought in from the page's import card:

   - /SCWM/PRDI, the inbound delivery list: one row per delivery, with its
     ASN, goods receipt, unloading, put away and transit statuses and when
     it was created. Three kinds turn up at Arden:
       "Inbound Delivery"                   vendor and container freight (SAP door DOR1)
       "Inbound Delivery GR Production"     made in the plant, received on DOR2
       "Inbound Delivery for Goods Movement" stock moves, no door
     DOR1/DOR2 are SAP's door codes, not the 9 dock doors.
   - /SCWM/MON Inbound Delivery Item: one row per line, with the product,
     quantity, unit and its own statuses.

   Each export is a snapshot: the newest one replaces the last. Nothing
   here posts anything to SAP.

   A truck on the schedule is linked to its deliveries by its trailer or
   reference number, found in the ASN. Container freight from HAL carries it
   as HAL26-00712(CCLU7875120), so both parts are tried. Most Vega and
   Seaport containers do not carry it, so they stay unlinked. */
const s = v => String(v == null ? '' : v).trim();
const norm = v => s(v).toUpperCase().replace(/[^A-Z0-9]/g, '');
const DAY = 86400000;
const KEEP_DAYS = 120;
const MAX_LINES = 80;

/* an Excel serial date (plus an optional time fraction cell) as ms, local time */
function serialAt(d, t){
  const f = parseFloat(s(d));
  if(!isFinite(f) || f < 20000) return null;
  const u = new Date(Date.UTC(1899, 11, 30) + Math.floor(f) * DAY);
  let ms = new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate()).getTime();
  const tf = parseFloat(s(t));
  if(isFinite(tf) && tf > 0 && tf < 1) ms += Math.round(tf * 86400) * 1000;
  return ms;
}

function headerAt(rows, need){
  for(let i = 0; i < Math.min(rows.length, 10); i++){
    const h = (rows[i] || []).map(x => s(x).toLowerCase());
    if(need.every(n => h.indexOf(n) >= 0)) return { i, col: n => h.indexOf(n) };
  }
  return null;
}

const kindOf = t => /production/i.test(t) ? 'production' : /goods movement/i.test(t) ? 'move' : 'vendor';

/* the PRDI delivery list, or null when the sheet is not one */
function parseDeliveries(rows){
  const h = headerAt(rows || [], ['document', 'advanced shipping notification', 'goods receipt status']);
  /* the item export has those columns too; a line has an item number */
  if(!h || h.col('item number') >= 0) return null;
  const c = n => h.col(n);
  const C = { doc: c('document'), type: c('document type description'), asn: c('advanced shipping notification'), door: c('warehouse door'),
    gr: c('goods receipt status'), unload: c('unloading'), pa: c('putaway status'), transit: c('transit status'),
    con: c('created on'), cat: c('created at'), chon: c('changed on'), chat: c('changed at') };
  const g = (r, k) => C[k] >= 0 ? s(r[C[k]]) : '';
  const out = [];
  for(let i = h.i + 1; i < rows.length; i++){
    const r = rows[i] || [];
    const doc = g(r, 'doc');
    if(!doc) continue;
    out.push({ doc, kind: kindOf(g(r, 'type')), asn: g(r, 'asn'), sapDoor: g(r, 'door'), gr: g(r, 'gr'), unload: g(r, 'unload'),
      pa: g(r, 'pa'), transit: g(r, 'transit'),
      created: serialAt(C.con >= 0 ? r[C.con] : '', C.cat >= 0 ? r[C.cat] : ''),
      changed: serialAt(C.chon >= 0 ? r[C.chon] : '', C.chat >= 0 ? r[C.chat] : '') });
  }
  return out;
}

/* the item lines, or null when the sheet is not one */
function parseItems(rows){
  const h = headerAt(rows || [], ['document', 'item number', 'product']);
  if(!h) return null;
  const c = n => h.col(n);
  const C = { doc: c('document'), item: c('item number'), product: c('product'), desc: c('product short description'), qty: c('quantity'),
    uom: c('unit of measure'), gr: c('goods receipt status'), pa: c('putaway status'), planned: c('planned goods receipt date'), erp: c('erp document') };
  const g = (r, k) => C[k] >= 0 ? s(r[C[k]]) : '';
  const out = [];
  for(let i = h.i + 1; i < rows.length; i++){
    const r = rows[i] || [];
    const doc = g(r, 'doc');
    if(!doc || !g(r, 'product')) continue;
    out.push({ doc, item: g(r, 'item'), product: g(r, 'product'), desc: g(r, 'desc'), qty: parseFloat(g(r, 'qty')) || 0, uom: g(r, 'uom'),
      gr: g(r, 'gr'), pa: g(r, 'pa'), planned: serialAt(C.planned >= 0 ? r[C.planned] : ''), erp: g(r, 'erp') });
  }
  return out;
}

/* where a delivery stands, in words people on the dock use */
function stateOf(d){
  const done = x => /^completed$/i.test(x);
  const started = x => x && !/not (started|relevant)/i.test(x);
  if(done(d.pa)) return 'done';
  if(done(d.gr)) return 'putaway';            // received, not put away
  if(started(d.gr) || started(d.unload)) return 'receiving';
  if(/yard/i.test(d.transit)) return 'yard';
  return 'transit';
}
const STATE_LABEL = { transit: 'In transit', yard: 'In the yard', receiving: 'Receiving', putaway: 'Received, not put away', done: 'Put away' };

/* the keys a delivery can be found by: the whole ASN, the part before a
   bracket and the part inside it */
function asnKeys(asn){
  const a = s(asn).toUpperCase();
  const keys = new Set([norm(a), norm(a.split('(')[0])]);
  const m = /\(([^)]*)\)/.exec(a);
  if(m) keys.add(norm(m[1]));
  keys.delete('');
  return Array.from(keys).filter(k => k.length >= 5);
}

class SapInbound {
  constructor(data){
    this.d = Object.assign({ deliveries: [], lines: {}, asOf: {}, imports: [] }, data || {});
    this.reindex();
  }
  reindex(){
    this.byKey = new Map();
    for(const d of this.d.deliveries) for(const k of asnKeys(d.asn)){
      const l = this.byKey.get(k) || [];
      l.push(d);
      this.byKey.set(k, l);
    }
  }
  /* sheets from one workbook: whichever export(s) it turns out to hold.
     Returns null when it holds neither. */
  importSheets(sheets, name, by, now){
    now = now || Date.now();
    let dels = null, items = null;
    for(const sh of sheets){
      if(!dels){ const x = parseDeliveries(sh.rows); if(x) dels = x; }
      if(!items){ const x = parseItems(sh.rows); if(x) items = x; }
    }
    if(!dels && !items) return null;
    const cut = now - KEEP_DAYS * DAY;
    const rec = { at: now, name: s(name), by: s(by), kind: [] };
    if(dels){
      this.d.deliveries = dels.filter(d => !d.created || d.created >= cut);
      this.d.asOf.deliveries = now;
      rec.kind.push('deliveries');
      rec.deliveries = this.d.deliveries.length;
    }
    if(items){
      const lines = {};
      for(const it of items){
        const l = lines[it.doc] = lines[it.doc] || { n: 0, open: 0, rows: [] };
        l.n++;
        if(!/^(completed|not relevant)$/i.test(it.pa)) l.open++;
        if(l.rows.length < MAX_LINES) l.rows.push([it.item, it.product, it.desc, it.qty, it.uom, it.gr, it.pa, it.erp]);
      }
      this.d.lines = lines;
      this.d.asOf.items = now;
      rec.kind.push('item lines');
      rec.lines = items.length;
    }
    /* drop lines for deliveries no longer kept */
    if(this.d.deliveries.length){
      const keep = new Set(this.d.deliveries.map(d => d.doc));
      for(const k of Object.keys(this.d.lines)) if(!keep.has(k)) delete this.d.lines[k];
    }
    this.d.imports = [rec].concat(this.d.imports || []).slice(0, 10);
    this.reindex();
    return rec;
  }
  /* the deliveries a truck's reference points to */
  forRef(ref){
    const k = norm(ref);
    if(k.length < 5) return [];
    return this.byKey.get(k) || [];
  }
  brief(d, now){
    const l = this.d.lines[d.doc];
    return { doc: d.doc, asn: d.asn, kind: d.kind, state: stateOf(d), stateLabel: STATE_LABEL[stateOf(d)],
      created: d.created, ageDays: d.created ? Math.floor((now - d.created) / DAY) : null,
      lines: l ? l.n : null, openLines: l ? l.open : null };
  }
  detail(doc){
    const l = this.d.lines[doc];
    if(!l) return [];
    /* the lines still to put away first, then the rest in item order */
    const done = r => /^(completed|not relevant)$/i.test(r[6]);
    return l.rows.map((r, i) => [r, i]).sort((a, b) => (done(a[0]) - done(b[0])) || (a[1] - b[1]))
      .map(([r]) => ({ item: r[0], product: r[1], desc: r[2], qty: r[3], uom: r[4], gr: r[5], pa: r[6], erp: r[7] }));
  }
  /* the page's SAP card: counts by state for vendor freight, the oldest
     still open, and production receipts on their own */
  summary(now, linked){
    if(!this.d.deliveries.length) return null;
    const vend = this.d.deliveries.filter(d => d.kind === 'vendor');
    const open = vend.filter(d => stateOf(d) !== 'done');
    const count = st => open.filter(d => stateOf(d) === st).length;
    const lineSum = list => list.reduce((a, d) => a + ((this.d.lines[d.doc] || {}).open || 0), 0);
    const prod = this.d.deliveries.filter(d => d.kind === 'production');
    const prodOpen = prod.filter(d => stateOf(d) !== 'done');
    /* received in the last 7 days: put away complete, by the day SAP last changed it */
    const days = {};
    for(const d of vend) if(stateOf(d) === 'done' && d.changed && now - d.changed < 7 * DAY){
      const k = new Date(d.changed); k.setHours(0, 0, 0, 0);
      days[k.getTime()] = (days[k.getTime()] || 0) + 1;
    }
    const order = { putaway: 0, receiving: 1, yard: 2, transit: 3 };
    const list = open.slice().sort((a, b) => (order[stateOf(a)] - order[stateOf(b)]) || ((a.created || 0) - (b.created || 0)))
      .slice(0, 300).map(d => Object.assign(this.brief(d, now), { truck: linked ? linked(d) : null }));
    return {
      asOf: this.d.asOf, imports: (this.d.imports || []).slice(0, 3), hasLines: !!this.d.asOf.items,
      vendor: { total: vend.length, open: open.length, transit: count('transit'), yard: count('yard'), receiving: count('receiving'),
        putaway: count('putaway'), openLines: lineSum(open), yardLines: lineSum(open.filter(d => stateOf(d) === 'yard' || stateOf(d) === 'receiving')),
        putawayLines: lineSum(open.filter(d => stateOf(d) === 'putaway')) },
      production: { total: prod.length, open: prodOpen.length, putaway: prodOpen.filter(d => stateOf(d) === 'putaway').length },
      doneByDay: Object.keys(days).sort().map(k => ({ day: +k, n: days[k] })),
      list
    };
  }
}

module.exports = { SapInbound, parseDeliveries, parseItems, stateOf, asnKeys, STATE_LABEL };
