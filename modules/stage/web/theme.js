/* Shared header bar and the light/dark toggle for every page.
   A page declares <div class="bar" data-page="ops" data-sub="Ops view"
   data-tools="reset,layout,mode" data-feed data-clock data-key data-settings>
   and this fills it in, so every view carries the same bar: Hubbell logo,
   title, page name, tools, feed status, nav, clock. The theme choice is per
   screen (localStorage). */
(function(){
  const KEY = 'slh-theme';
  const BULB = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path class="glass" d="M8.5 14.6a5.5 5.5 0 1 1 7 0c-.7.6-1 1.2-1 1.9V17H9.5v-.5c0-.7-.3-1.3-1-1.9z"/><path d="M9.5 19h5M10.5 21.5h3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  function current(){ try{ return localStorage.getItem(KEY) || ''; }catch(e){ return ''; } }
  function apply(){
    const pref = current();
    const dark = pref ? pref === 'dark' : document.body.hasAttribute('data-default-dark');
    document.body.classList.toggle('dark', dark);
    const b = document.getElementById('themeBtn');
    if(b){ b.classList.toggle('lit', !dark); b.title = dark ? 'Lights on: switch this screen to light mode' : 'Lights off: switch this screen to dark mode'; }
  }
  function toggle(){
    const dark = document.body.classList.contains('dark');
    try{ localStorage.setItem(KEY, dark ? 'light' : 'dark'); }catch(e){}
    apply();
  }
  /* The bar, the same on every page, drawn the way the front page first drew
     it (Andrew, 4 Dec 2026: "aligned with how the new front page top bar
     was, across the board"): 64px of black over an amber line; logo, title,
     the page's name and the feed on the left; on the right who is watching,
     square buttons - is it live, home, light or dark, help, full screen, the
     menu - and the clock. Every place to go, and whatever this page adds for
     itself, is in the menu. */
  /* the icons: one line each, 24-unit box, drawn in the current colour */
  const I = {
    home: '<svg viewBox="0 0 24 24"><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/><path d="M10 19.5v-5h4v5"/></svg>',
    help: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.6a2.4 2.4 0 1 1 3.4 2.2c-.7.4-1 .9-1 1.7v.4"/><circle cx="12" cy="17" r=".6" fill="currentColor"/></svg>',
    menu: '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20c1.2-3.8 4-5.6 7.5-5.6s6.3 1.8 7.5 5.6"/></svg>',
    full: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>',
    unfull: '<svg viewBox="0 0 24 24"><path d="M9 4v5H4M15 4v5h5M20 15h-5v5M4 15h5v5"/></svg>'
  };
  const NAV = [
    { label: 'Views', items: [
      ['/', 'Front page', 'home', 'everything on one screen'],
      ['/tv', 'Floor TV', 'tv', 'every lane, what to clear next, what is stuck'],
      ['/ops', 'Ops view', 'ops', 'pace against goal, cleared per hour, stuck orders'],
      ['/board', 'Classic board', 'board', 'the old board, kept as it was'],
      ['/receiving', 'Receiving', 'receiving', 'inbound trucks, the 9 doors, the yard and dock to stock'],
      ['/summary', 'Summary', 'summary', 'three numbers, pick against pack, and a live view of each side'],
      ['/quad', 'Wall panel', 'quad', 'four views on one screen', 'host'] ] },
    { label: 'Review data', items: [
      ['/pickers', 'Picker performance', 'pickers', 'this shift, today, or a range, against standard'],
      ['/packers', 'Packer performance', 'packers', 'lines per packer, lines an hour, work arriving at each bench'],
      ['/replen', 'Replen report', 'replen', 'who is replenishing, how fast, against the standard'],
      ['/people', 'People: pickers', 'people', 'every picker over a week, a month, a year'],
      ['/packers/people', 'People: packers', 'packpeople', 'every packer over a week, a month, a year'],
      ['/months', 'Months', 'months', 'the year a month at a time'],
      ['/data', 'Get the data', 'data', 'exports, reports and live links, as files'] ] },
    { label: '', items: [
      ['/help', 'Help', 'help', 'what every number means, and what to do when something stops'],
      ['/admin', 'Settings', 'admin', 'the pull, goals and standards, the host PC'] ] }
  ];
  function renderBar(bar){
    const d = bar.dataset, page = d.page || '';
    const tools = (d.tools || '').split(',').map(x => x.trim()).filter(Boolean);
    const pageTools = [];
    if(tools.indexOf('reset') >= 0) pageTools.push('<button id="resetLayout" title="Put every module back where it started and bring docked ones back">Reset layout<small>every module back where it started</small></button>');
    if(tools.indexOf('layout') >= 0) pageTools.push('<button id="layoutBtn">Layout: LINE</button>');
    if(tools.indexOf('mode') >= 0) pageTools.push('<button id="modeBtn">Showing: TOTE #</button>');
    if('settings' in d) pageTools.push('<a href="#" id="openSettings">Settings for this screen<small>thresholds, goals, layout</small></a>');
    const menu = (pageTools.length ? '<div class="mh">This screen</div>' + pageTools.join('') + '<hr>' : '') +
      NAV.map(g => (g.label ? '<div class="mh">' + g.label + '</div>' : '') + g.items.map(i =>
        '<a href="' + i[0] + '"' + (i[2] === page ? ' class="on"' : '') + (i[4] === 'host' ? ' data-host-only' : '') + '>' + i[1] + '<small>' + i[3] + '</small></a>').join('')).join('<hr>');
    bar.innerHTML =
      '<a href="/" class="logo-link" title="Home"><img class="logo" src="/web/logo.png" alt="Hubbell"></a>' +
      '<div class="title" id="title">HUBBELL ARDEN OPS <b>DASHBOARD</b></div>' +
      '<div class="sub" id="zoneName">' + (d.sub || '') + '</div>' +
      ('feed' in d ? '<div class="feed" id="feed"><span class="d"></span><span id="feedText">connecting</span></div>' : '') +
      ('key' in d ? '<div id="key"></div>' : '') +
      '<div class="grow"></div>' +
      /* who is looking: the host PC or the PIN viewer, and how many screens */
      '<div class="viewer" id="viewerPill" title="Who is looking at this board"><div class="av">' + I.user + '</div><div class="vt"><span id="vName">' + (document.body.classList.contains('cloud') ? 'PIN viewer' : 'Host PC') + '</span><small id="vSub">VIEWER</small></div></div>' +
      '<div class="ibs">' +
        /* the live circle: is the board current. Green, amber or red, with
           the reason on hover; a click goes to Settings, where the pull is */
        '<a class="ib live" id="liveDot" href="/admin" title="Checking the service" aria-label="Service status"><span class="d"></span></a>' +
        '<a class="ib' + (page === 'home' ? ' on' : '') + '" id="homeBtn" href="/" title="Home" aria-label="Home">' + I.home + '</a>' +
        '<button class="ib bulb" id="themeBtn" aria-label="Toggle light or dark mode">' + BULB + '</button>' +
        /* the guided tour of this page (tour.js), again whenever it is wanted */
        '<button class="ib" id="tourBtn" title="What is on this page" aria-label="What is on this page">' + I.help + '</button>' +
        /* full screen, the same on every page; a TV asks for it by itself (kiosk.js) */
        '<button class="ib" id="fsBtn" title="Full screen" aria-label="Full screen">' + I.full + '</button>' +
        '<div class="dd menu-dd"><button class="ib ddt" id="menuBtn" title="Menu" aria-label="Menu" aria-haspopup="true" aria-expanded="false">' + I.menu + '</button><div class="menu">' + menu + '</div></div>' +
      '</div>' +
      '<div class="clock" id="clock"></div>';
    /* a tap opens the menu and holds it; a tap anywhere else, Escape, or a
       choice inside it lets go */
    const dd = bar.querySelector('.menu-dd'), mb = bar.querySelector('#menuBtn');
    const shut = () => { dd.classList.remove('open'); mb.setAttribute('aria-expanded', 'false'); };
    mb.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); const o = !dd.classList.contains('open'); dd.classList.toggle('open', o); mb.setAttribute('aria-expanded', String(o)); });
    dd.querySelector('.menu').addEventListener('click', e => { if(e.target.closest('button, a')) setTimeout(shut, 0); });
    document.addEventListener('click', e => { if(!e.target.closest('.bar .menu-dd')) shut(); });
    document.addEventListener('keydown', e => { if(e.key === 'Escape') shut(); });
    const fs = bar.querySelector('#fsBtn');
    if(fs){
      const inFs = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
      const paint = () => { fs.innerHTML = inFs() ? I.unfull : I.full; fs.title = inFs() ? 'Leave full screen' : 'Full screen'; };
      fs.onclick = () => {
        const el = document.documentElement;
        try{
          if(inFs()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
          else if(el.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' });
          else if(el.webkitRequestFullscreen) el.webkitRequestFullscreen();
        }catch(e){}
      };
      document.addEventListener('fullscreenchange', paint); document.addEventListener('webkitfullscreenchange', paint);
      paint();
    }
    /* the clock: a page that keeps its own (data-clock: the Floor TV, the
       front page) ticks it; everywhere else this does */
    if(!('clock' in d)){
      const ck = bar.querySelector('#clock');
      const tick = () => { const t = new Date(); ck.textContent = t.getHours() + ':' + String(t.getMinutes()).padStart(2, '0'); };
      tick(); setInterval(tick, 10000);
    }
    /* the feed's words are cut short on a narrower screen; the whole of it is on hover */
    const ft = bar.querySelector('#feedText');
    if(ft && window.MutationObserver) new MutationObserver(() => { ft.parentNode.title = ft.textContent.trim(); }).observe(ft, { childList: true, characterData: true, subtree: true });
  }
  document.querySelectorAll('.bar[data-page]').forEach(renderBar);
  /* the tour, loaded after the bar exists and never in the way of the page:
     a page works the same if this file is missing */
  if(document.querySelector('.bar[data-page]')){
    const t = document.createElement('script'); t.src = '/web/tour.js'; t.async = true;
    document.body.appendChild(t);
  }
  /* The cloud copy cannot pull, save or configure anything, so everything
     that only makes sense next to SAP is hidden there: mark it
     data-host-only. The answer is remembered for the session so pages do
     not flash the wrong shape while they ask. */
  /* Host or viewer, beside the title. Painted at once from what this tab
     last learned, then confirmed by the status call, so it never flickers
     between the two. */
  const sayMode = (cloud, hostView, viewers) => {
    const n = document.getElementById('vName'), sub = document.getElementById('vSub'), pill = document.getElementById('viewerPill');
    if(!n) return;
    n.textContent = cloud ? 'PIN viewer' : 'Host PC';
    if(viewers != null) sub.textContent = viewers + ' SCREEN' + (viewers === 1 ? '' : 'S') + ' WATCHING';
    else sub.textContent = cloud ? 'VIEWER' : 'HOST';
    pill.title = cloud ? 'The cloud copy: it shows what the host PC sends it and cannot change anything' : 'The host PC: the copy that reads SAP and feeds the cloud';
    /* host view is a second fact, not a replacement for the first: this is
       still the viewer, and it still says so */
    let h = document.getElementById('hostViewPill');
    if(cloud && hostView){
      if(!h){
        h = document.createElement('button');
        h.id = 'hostViewPill'; h.className = 'mode hostview';
        h.title = 'Host view is on for this screen: everything the host PC shows is visible here, but nothing can be changed. Click to go back to the plain viewer.';
        h.onclick = () => { const f = document.createElement('form'); f.method = 'POST'; f.action = '/quad/lock'; document.body.appendChild(f); f.submit(); };
        pill.parentNode.insertBefore(h, pill);
      }
      h.textContent = 'Host view';
    } else if(h) h.remove();
  };
  try{
    if(sessionStorage.getItem('slh-mode') === 'cloud') document.body.classList.add('cloud');
    if(sessionStorage.getItem('slh-hostview') === '1') document.body.classList.add('hostview');
    sayMode(document.body.classList.contains('cloud'), document.body.classList.contains('hostview'));
  }catch(e){}
  /* The live circle. One of three answers: current (green), running but
     not fresh or paused (amber), broken (red). The text says which. */
  function liveFrom(st){
    const stale = 30 * 60000, now = Date.now();
    const ago = ms => !ms ? 'never' : (now - ms) < 60000 ? Math.round((now - ms) / 1000) + ' s ago' : (now - ms) < 3600000 ? Math.round((now - ms) / 60000) + ' min ago' : Math.round((now - ms) / 360000) / 10 + ' h ago';
    const srv = st.server || {}, pu = st.puller || {};
    if(srv.mode === 'cloud'){
      const got = (srv.cloud || {}).receivedAt;
      return got && (now - got) < stale ? ['ok', 'Live - updated ' + ago(got)] : ['warn', got ? 'Not updating - last update ' + ago(got) : 'Waiting for the first update from the host PC'];
    }
    const fresh = st.newestFile && (now - st.newestFile) < stale;
    if(!pu.enabled) return [fresh ? 'ok' : 'warn', (fresh ? 'Reading the report folder' : 'Folder only, no new data') + ' - newest export ' + ago(st.newestFile)];
    if(!(pu.sap && pu.sap.ok)) return ['bad', 'SAP is not open on the host PC'];
    if(pu.stopped) return ['warn', 'Pull stopped - press START in Settings'];
    if(pu.idle) return ['warn', 'Paused, nobody watching'];
    if(!fresh) return [pu.lastOk === false ? 'bad' : 'warn', pu.lastOk === false ? 'Pull failing: ' + (pu.lastError || 'see the log') : 'Running, no new data yet - newest export ' + ago(st.newestFile)];
    return ['ok', 'Live - pulling every ' + pu.intervalSec + ' s - newest export ' + ago(st.newestFile)];
  }
  function paintLive(st){
    const d = document.getElementById('liveDot'); if(!d || !st) return;
    const r = liveFrom(st);
    d.className = 'ib live ' + r[0]; d.title = r[1]; d.setAttribute('aria-label', r[1]);
  }
  const liveDown = () => { const d = document.getElementById('liveDot'); if(d){ d.className = 'ib live bad'; d.title = 'Service not reachable'; } };
  setInterval(() => fetch('/api/status', { cache: 'no-store' }).then(r => r.json()).then(st => { paintLive(st); const sv = st.server || {}; sayMode(sv.mode === 'cloud', !!sv.hostView, st.viewers != null ? st.viewers : sv.viewers); }).catch(liveDown), 30000);
  try{ const es = new EventSource('/api/events'); es.addEventListener('status', ev => { try{ paintLive(JSON.parse(ev.data)); }catch(e){} }); }catch(e){}
  fetch('/api/status', { cache: 'no-store' }).then(r => r.json()).then(s => {
    paintLive(s);
    const cloud = !!(s && s.server && s.server.mode === 'cloud');
    /* host view: what the copy hides from an ordinary viewer is shown */
    const hostView = !!(s && s.server && s.server.hostView);
    document.body.classList.toggle('cloud', cloud);
    document.body.classList.toggle('hostview', cloud && hostView);
    sayMode(cloud, hostView, s && (s.viewers != null ? s.viewers : s.server && s.server.viewers));
    try{
      sessionStorage.setItem('slh-mode', cloud ? 'cloud' : 'host');
      sessionStorage.setItem('slh-hostview', (cloud && hostView) ? '1' : '0');
    }catch(e){}
  }).catch(liveDown);
  const b = document.getElementById('themeBtn');
  if(b) b.onclick = toggle;
  apply();
  window.SLHTheme = { apply, toggle };
  /* A page drawn on a fixed stage (the front page, Floor TV, Summary, the
     wall panel, the classic board's frame) scales itself to the window and
     is never scrolled. A TV browser scrolled it anyway - restoring the last
     scroll position on a reload, or sliding the page up as its address bar
     came and went - and the top of the board, bar and all, went off the
     screen (4 Dec 2026). So the window is held at the top, and a change in
     the visible area re-fits the stage. */
  if(document.getElementById('stage')){
    try{ history.scrollRestoration = 'manual'; }catch(e){}
    const top0 = () => {
      if(window.scrollX || window.scrollY) window.scrollTo(0, 0);
      const se = document.scrollingElement;
      if(se && (se.scrollTop || se.scrollLeft)){ se.scrollTop = 0; se.scrollLeft = 0; }
      if(document.body.scrollTop) document.body.scrollTop = 0;
    };
    top0();
    addEventListener('load', top0);
    addEventListener('scroll', top0, { passive: true });
    addEventListener('pageshow', () => { top0(); dispatchEvent(new Event('resize')); });
    if(window.visualViewport) visualViewport.addEventListener('resize', () => { top0(); dispatchEvent(new Event('resize')); });
  }
  /* TVs: full screen, screen kept awake, header trimmed (web/kiosk.js) */
  const k = document.createElement('script'); k.src = '/web/kiosk.js'; document.head.appendChild(k);
})();
