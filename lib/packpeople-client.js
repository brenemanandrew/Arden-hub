/* Packers over time: the browser side of /people/packers. Served inline by
   lib/sections.js; kept as its own file so it reads as plain JavaScript. */
(function () {
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var n = function (v, d) { return v == null || isNaN(v) ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d == null ? 0 : d }); };
  var $ = function (i) { return document.getElementById(i); };
  var st = { days: 30, shift: 'all', sort: 'rate', dir: -1, sel: null }, M = null;
  try { var r0 = JSON.parse(localStorage.getItem('hub-packpeople') || '{}'); if (r0.days) st.days = r0.days; if (r0.sort) st.sort = r0.sort; if (r0.dir) st.dir = r0.dir; } catch (e) { /* fine */ }
  function keep() { try { localStorage.setItem('hub-packpeople', JSON.stringify({ days: st.days, sort: st.sort, dir: st.dir })); } catch (e) { /* fine */ } }
  function prodClass(v, floor) { return v == null ? '' : v >= floor ? 'good' : v >= floor - 15 ? 'warn' : 'bad'; }
  function spark(a) {
    var v = a.filter(function (x) { return x != null; });
    if (v.length < 2) return '';
    var mx = Math.max.apply(null, v) || 1, w = 110, h = 26, cnt = a.length, pts = [];
    a.forEach(function (x, i) { if (x == null) return; pts.push([(i / (cnt - 1 || 1)) * w, h - 2 - (x / mx) * (h - 6)]); });
    return '<svg class="spark" viewBox="0 0 ' + w + ' ' + h + '"><polyline fill="none" stroke="#3b7ddd" stroke-width="2" points="' + pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ') + '"/></svg>';
  }
  var COLS = [['who', 'Packer', 0], ['lines', 'Lines', 1], ['rate', 'Lines / h', 1], ['productive', 'Productive', 1], ['hours', 'Active h', 1], ['days', 'Days', 1], ['linesPerDay', 'Lines / day', 1], ['cartons', 'Cartons', 1], ['pieces', 'Pieces', 1], ['lane', 'Lane', 0], ['spark', 'Trend', 0]];

  function render() {
    var m = M; if (!m) return;
    var floor = (m.options && m.options.prodFloor) || 75;
    $('segRange').querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', +b.dataset.d === st.days); });
    var names = m.shiftNames || [];
    $('segShift').innerHTML = '<button data-s="all"' + (st.shift === 'all' ? ' class="on"' : '') + '>All</button>' + names.map(function (x) { return '<button data-s="' + esc(x) + '"' + (st.shift === x ? ' class="on"' : '') + '>' + esc(x) + '</button>'; }).join('');
    $('segShift').querySelectorAll('button').forEach(function (b) { b.onclick = function () { st.shift = b.dataset.s; st.sel = null; load(); }; });

    var t = m.team;
    $('kpis').innerHTML = [
      ['Packers', n(t.people), ''],
      ['Lines', n(t.lines), m.dayCount + ' day' + (m.dayCount === 1 ? '' : 's') + ' on file'],
      ['Lines an hour', n(t.rate, 1), 'crew; median packer ' + n(t.medianRate, 1)],
      ['Productive', t.medianProductive == null ? '—' : t.medianProductive + '%', 'median packer, floor ' + floor + '%'],
      ['Lines per packer-day', n(t.linesPerPackerDay), n(t.cartons) + ' cartons, ' + n(t.pieces) + ' pieces']
    ].map(function (k) { return '<div class="kpi"><div class="l">' + k[0] + '</div><div class="v">' + k[1] + '</div><div class="l" style="text-transform:none;letter-spacing:0;margin-top:2px">' + k[2] + '</div></div>'; }).join('');

    var bd = m.byDay || [];
    var W = 600, H = 110, mx = Math.max.apply(null, bd.map(function (d) { return d.lines; }).concat([1]));
    var step = (W - 10) / Math.max(bd.length, 1), bw = Math.max(2, Math.min(40, step) - 3);
    $('days').innerHTML = bd.map(function (d, i) {
      var h = Math.max(1, (d.lines / mx) * (H - 28)), x = 5 + i * step;
      return '<rect x="' + x.toFixed(1) + '" y="' + (H - 18 - h).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '" fill="#3b7ddd" rx="2"><title>' + esc(d.day + ': ' + d.lines + ' lines, ' + d.people + ' packers, ' + n(d.rate, 1) + ' lines/h') + '</title></rect>' +
        (bd.length <= 14 || i % 7 === bd.length % 7 ? '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - 5) + '" font-size="9" text-anchor="middle" fill="currentColor" opacity=".6">' + esc(d.day.slice(5)) + '</text>' : '');
    }).join('');
    $('dayNote').textContent = bd.length ? ('best day ' + bd.reduce(function (a, d) { return d.lines > a.lines ? d : a; }, bd[0]).day + ' at ' + n(mx) + ' lines') : '';

    var rows = (m.people || []).slice();
    if (!rows.length) {
      $('tbl').innerHTML = ''; $('empty').hidden = false;
      $('empty').textContent = (m.notes && m.notes.length ? m.notes.join(' ') : 'No pack shifts on file for this range yet.') + ' Packer shifts are filed from each task export read on the SAP PC and pushed up with the picker rollup.';
      $('detail').hidden = true; return;
    }
    $('empty').hidden = true;
    rows.sort(function (a, b) { var x = a[st.sort], y = b[st.sort]; if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return (typeof x === 'string' ? x.localeCompare(y) : x - y) * st.dir; });
    var mr = Math.max.apply(null, rows.map(function (r) { return r.rate || 0; }).concat([1]));
    $('tbl').innerHTML = '<thead><tr>' + COLS.map(function (c) { return '<th class="' + (c[2] ? 'n' : '') + (st.sort === c[0] ? ' on' : '') + '" data-k="' + c[0] + '">' + c[1] + (st.sort === c[0] ? (st.dir < 0 ? ' ▾' : ' ▴') : '') + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r) {
        return '<tr><td><button class="who' + (st.sel === r.who ? ' on' : '') + '" data-w="' + esc(r.who) + '">' + esc(r.who) + '</button></td>' +
          '<td class="n">' + n(r.lines) + '</td>' +
          '<td class="n"><span class="bar2"><i style="width:' + Math.round((r.rate || 0) / mr * 100) + '%"></i></span>' + n(r.rate, 1) + '</td>' +
          '<td class="n"><span class="pct ' + prodClass(r.productive, floor) + '">' + (r.productive == null ? '—' : r.productive + '%') + '</span></td>' +
          '<td class="n">' + n(r.hours, 1) + '</td><td class="n">' + n(r.days) + '</td><td class="n">' + n(r.linesPerDay) + '</td><td class="n">' + n(r.cartons) + '</td><td class="n">' + n(r.pieces) + '</td>' +
          '<td>' + esc(r.lane || '') + '</td><td>' + spark(r.spark) + '</td></tr>';
      }).join('') + '</tbody>';
    $('tbl').querySelectorAll('th').forEach(function (h) { h.onclick = function () { var k = h.dataset.k; if (st.sort === k) st.dir = -st.dir; else { st.sort = k; st.dir = k === 'who' || k === 'lane' ? 1 : -1; } keep(); render(); }; });
    $('tbl').querySelectorAll('.who').forEach(function (b) { b.onclick = function () { st.sel = st.sel === b.dataset.w ? null : b.dataset.w; render(); }; });

    var d = $('detail');
    if (!st.sel) { d.hidden = true; return; }
    var p = rows.filter(function (r) { return r.who === st.sel; })[0];
    if (!p) { d.hidden = true; return; }
    d.hidden = false;
    var mxl = Math.max.apply(null, p.detail.map(function (x) { return x.lines; }).concat([1]));
    d.innerHTML = '<div class="head"><b>' + esc(p.who) + '</b><span>' + n(p.lines) + ' lines over ' + p.days + ' day' + (p.days === 1 ? '' : 's') + ' · ' + n(p.rate, 1) + ' an active hour' + (p.productive == null ? '' : ' · ' + p.productive + '% productive') + (p.benches.length ? ' · benches ' + p.benches.join(' ') : '') + '</span><button class="btn" id="detClose">close</button></div>' +
      '<table><thead><tr><th>Day</th><th>Shift</th><th style="text-align:right">Lines</th><th></th><th style="text-align:right">Active h</th><th style="text-align:right">Lines / h</th><th style="text-align:right">Productive</th><th style="text-align:right">Cartons</th><th style="text-align:right">Pieces</th></tr></thead><tbody>' +
      p.detail.slice().reverse().map(function (x) {
        return x.shifts.map(function (s, i) {
          return '<tr>' + (i === 0 ? '<td rowspan="' + x.shifts.length + '"><b>' + esc(x.day) + '</b></td>' : '') + '<td>' + esc(s.shift) + '</td>' +
            '<td style="text-align:right">' + n(s.lines) + '</td><td><span class="bar2" style="width:140px"><i style="width:' + Math.round(s.lines / mxl * 100) + '%"></i></span></td>' +
            '<td style="text-align:right">' + n(s.hours, 1) + '</td><td style="text-align:right">' + n(s.rate, 1) + '</td>' +
            '<td style="text-align:right"><span class="pct ' + prodClass(s.prod, floor) + '">' + (s.prod == null ? '—' : s.prod + '%') + '</span></td>' +
            '<td style="text-align:right">' + n(s.cartons) + '</td><td style="text-align:right">' + n(s.pieces) + '</td></tr>';
        }).join('');
      }).join('') + '</tbody></table>';
    $('detClose').onclick = function () { st.sel = null; render(); };
    d.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function load() {
    $('csv').href = '/stage/api/export/packers.csv?days=' + st.days;
    return fetch('/api/packers/people?days=' + st.days + '&shift=' + encodeURIComponent(st.shift), { credentials: 'same-origin' })
      .then(function (r) { if (r.status === 401) { location.href = '/'; throw new Error('out'); } return r.json(); })
      .then(function (m) {
        M = m;
        if (!m.ok) { $('empty').hidden = false; $('empty').textContent = 'The packer report is not answering: ' + (m.error || ''); return; }
        $('when').textContent = (m.from && m.to ? m.from + ' to ' + m.to : '') + (m.cloud ? ' · pushed from the SAP PC' : '');
        render();
        $('foot').innerHTML = '<b>How it counts.</b> A pack line is one product moved into one shipping carton at a PK bench, credited to the person who confirmed it (Staging Lane Health, server/packlines.js). Active hours follow the picker page\'s rule: each confirmation counts the person as working for the next ' + ((m.options && m.options.windowMin) || 30) + ' minutes, breaks and closed time removed; productive time is active hours against what the shift is worth (' + ((m.options && m.options.shiftHours) || 6.5) + ' h), held at 100. This page adds the module\'s own shift blocks together and recomputes nothing from raw rows, so a day here equals that day on the <a href="/stage/packers">packer page</a>.';
      })
      .catch(function (e) { $('empty').hidden = false; $('empty').textContent = 'Could not load: ' + e.message; });
  }
  $('segRange').querySelectorAll('button').forEach(function (b) { b.onclick = function () { st.days = +b.dataset.d; st.sel = null; keep(); load(); }; });
  load();
  setInterval(load, 120000);
}());
