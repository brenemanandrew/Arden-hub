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
  /* The bar, the same on every page. Left to right: the tools that act on
     this screen (theme, then reset layout, then whatever the page adds), a
     gap, and four places to go. Eight flat links used to sit here and
     wrapped to a second line on anything narrower than a wall; four items,
     two of them menus, do not. The menus open on hover for a mouse and on a
     tap for a finger. */
  /* the icons: one line each, 24-unit box, drawn in the current colour */
  const I = {
    home: '<svg viewBox="0 0 24 24"><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/><path d="M10 19.5v-5h4v5"/></svg>',
    views: '<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="7" height="7" rx="1.2"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.2"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.2"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.2"/></svg>',
    review: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.2 2.2"/></svg>',
    help: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.6a2.4 2.4 0 1 1 3.4 2.2c-.7.4-1 .9-1 1.7v.4"/><circle cx="12" cy="17" r=".6" fill="currentColor"/></svg>',
    admin: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.3M12 18.2v2.3M3.5 12h2.3M18.2 12h2.3M6 6l1.6 1.6M16.4 16.4 18 18M6 18l1.6-1.6M16.4 7.6 18 6"/></svg>',
    tour: '<svg viewBox="0 0 24 24"><path d="M12 3v18"/><path d="M12 5h6.5l2 2.5-2 2.5H12z"/><path d="M12 12H6l-2 2.5L6 17h6z"/></svg>',
    full: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>',
    unfull: '<svg viewBox="0 0 24 24"><path d="M9 4v5H4M15 4v5h5M20 15h-5v5M4 15h5v5"/></svg>'
  };
  const NAV = [
    { href: '/', label: 'Home', key: 'home' },
    { label: 'Views', key: 'views', items: [
      ['/tv', 'Floor TV', 'tv', 'every lane, what to clear next, what is stuck'],
      ['/ops', 'Ops view', 'ops', 'pace against goal, cleared per hour, stuck orders'],
      ['/board', 'Classic board', 'board', 'the old board, kept as it was'],
      ['/summary', 'Summary', 'summary', 'three numbers, pick against pack, and a live view of each side'],
      ['/quad', 'Wall panel', 'quad', 'four views on one screen', 'host'] ] },
    { label: 'Review data', key: 'review', items: [
      ['/pickers', 'Picker performance', 'pickers', 'this shift, today, or a range, against standard'],
      ['/packers', 'Packer performance', 'packers', 'lines per packer, lines an hour, work arriving at each bench'],
      ['/replen', 'Replen report', 'replen', 'who is replenishing, how fast, against the standard'],
      ['/people', 'People: pickers', 'people', 'every picker over a week, a month, a year'],
      ['/packers/people', 'People: packers', 'packpeople', 'every packer over a week, a month, a year'],
      ['/months', 'Months', 'months', 'the year a month at a time'],
      ['/data', 'Get the data', 'data', 'exports, reports and live links, as files'] ] },
    { href: '/help', label: 'Help', key: 'help' },
    { href: '/admin', label: 'Settings', key: 'admin' }
  ];
  function renderBar(bar){
    const d = bar.dataset, page = d.page || '';
    const tools = (d.tools || '').split(',').map(s => s.trim()).filter(Boolean);
    const pageTools = [];
    if(tools.indexOf('layout') >= 0) pageTools.push('<button id="layoutBtn">Layout: LINE</button>');
    if(tools.indexOf('mode') >= 0) pageTools.push('<button id="modeBtn">Showing: TOTE #</button>');
    if('settings' in d) pageTools.push('<a href="#" id="openSettings">Settings for this screen<small>thresholds, goals, layout</small></a>');
    const nav = NAV.map(n => {
      if(n.items){
        const here = n.items.some(i => i[2] === page);
        return '<div class="dd' + (here ? ' on' : '') + '"><a href="#" class="ddt ib" role="button" aria-haspopup="true" aria-expanded="false" title="' + n.label + '">' + I[n.key] + '<span>' + n.label + '</span><i>&#9662;</i></a>' +
          '<div class="menu">' + n.items.map(i =>
            '<a href="' + i[0] + '"' + (i[2] === page ? ' class="on"' : '') + (i[4] === 'host' ? ' data-host-only' : '') + '>' + i[1] + '<small>' + i[3] + '</small></a>').join('') +
          '</div></div>';
      }
      return '<a href="' + n.href + '" class="ib' + (page === n.key ? ' on' : '') + '" title="' + n.label + '">' + I[n.key] + '<span>' + n.label + '</span></a>';
    }).join('') +
    /* the guided tour of this page (tour.js), again whenever it is wanted */
    '<button class="ib" id="tourBtn" title="Show me around this page" aria-label="Show me around this page">' + I.tour + '<span>Tour</span></button>' +
    /* full screen, the same on every page; a TV asks for it by itself (kiosk.js) */
    '<button class="ib" id="fsBtn" title="Full screen" aria-label="Full screen">' + I.full + '<span>Full screen</span></button>';
    bar.innerHTML =
      '<a href="/" class="logo-link" title="Home"><img class="logo" src="/web/logo.png" alt="Hubbell"></a>' +
      '<div class="title" id="title">ARDEN DC <b>DASHBOARD</b></div>' +
      '<span class="mode" id="modePill"></span>' +
      '<div class="sub" id="zoneName">' + (d.sub || '') + '</div>' +
      ('key' in d ? '<div id="key"></div>' : '') +
      '<div class="grow"></div>' +
      ('feed' in d ? '<div class="feed" id="feed"><span class="d"></span><span id="feedText">connecting</span></div>' : '') +
      '<div class="tools">' +
        /* the live circle: is the board current. Green, amber or red, with
           the reason on hover; a click goes to Settings, where the pull is */
        '<a class="live" id="liveDot" href="/admin" title="Checking the service" aria-label="Service status"><span class="d"></span></a>' +
        '<button class="btn bulb" id="themeBtn" aria-label="Toggle light or dark mode">' + BULB + '</button>' +
        (tools.indexOf('reset') >= 0 ? '<button class="btn bartool" id="resetLayout" title="Put every module back where it started and bring docked ones back">Reset layout</button>' : '') +
        /* what a page adds for itself - layout, what the lanes show, its own
           thresholds - folds into one menu rather than three more buttons;
           with those loose, the Ops bar wrapped to two lines on a laptop */
        (pageTools.length ? '<div class="dd tool"><a href="#" class="btn bartool ddt" role="button" aria-haspopup="true" aria-expanded="false">This screen<i>&#9662;</i></a><div class="menu">' + pageTools.join('') + '</div></div>' : '') +
      '</div>' +
      '<div class="gap"></div>' +
      '<nav>' + nav + '</nav>' +
      ('clock' in d ? '<div class="clock" id="clock"></div>' : '');
    /* a tap opens a menu and holds it; a tap anywhere else, or Escape, lets go */
    bar.querySelectorAll('.dd > .ddt').forEach(t => {
      t.addEventListener('click', e => {
        e.preventDefault();
        const dd = t.parentNode, open = dd.classList.contains('open');
        bar.querySelectorAll('.dd.open').forEach(o => { o.classList.remove('open'); o.querySelector('.ddt').setAttribute('aria-expanded', 'false'); });
        if(!open){ dd.classList.add('open'); t.setAttribute('aria-expanded', 'true'); }
      });
    });
    document.addEventListener('click', e => { if(!e.target.closest('.bar .dd')) bar.querySelectorAll('.dd.open').forEach(o => o.classList.remove('open')); });
    const fs = bar.querySelector('#fsBtn');
    if(fs){
      const inFs = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
      const paint = () => { fs.innerHTML = (inFs() ? I.unfull : I.full) + '<span>' + (inFs() ? 'Exit full screen' : 'Full screen') + '</span>'; fs.title = inFs() ? 'Leave full screen' : 'Full screen'; };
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
    document.addEventListener('keydown', e => { if(e.key === 'Escape') bar.querySelectorAll('.dd.open').forEach(o => o.classList.remove('open')); });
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
  const sayMode = (cloud, hostView) => { const p = document.getElementById('modePill'); if(!p) return;
    p.textContent = cloud ? 'Viewer' : 'Host';
    p.title = cloud ? 'The cloud copy: it shows what the host PC sends it and cannot change anything' : 'The host PC: the copy that reads SAP and feeds the cloud';
    /* host view is a second fact, not a replacement for the first: this is
       still the viewer, and it still says so */
    let h = document.getElementById('hostViewPill');
    if(cloud && hostView){
      if(!h){
        h = document.createElement('button');
        h.id = 'hostViewPill'; h.className = 'mode hostview';
        h.title = 'Host view is on for this screen: everything the host PC shows is visible here, but nothing can be changed. Click to go back to the plain viewer.';
        h.onclick = () => { const f = document.createElement('form'); f.method = 'POST'; f.action = '/quad/lock'; document.body.appendChild(f); f.submit(); };
        p.parentNode.insertBefore(h, p.nextSibling);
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
    d.className = 'live ' + r[0]; d.title = r[1]; d.setAttribute('aria-label', r[1]);
  }
  const liveDown = () => { const d = document.getElementById('liveDot'); if(d){ d.className = 'live bad'; d.title = 'Service not reachable'; } };
  setInterval(() => fetch('/api/status', { cache: 'no-store' }).then(r => r.json()).then(paintLive).catch(liveDown), 30000);
  try{ const es = new EventSource('/api/events'); es.addEventListener('status', ev => { try{ paintLive(JSON.parse(ev.data)); }catch(e){} }); }catch(e){}
  fetch('/api/status', { cache: 'no-store' }).then(r => r.json()).then(s => {
    paintLive(s);
    const cloud = !!(s && s.server && s.server.mode === 'cloud');
    /* host view: what the copy hides from an ordinary viewer is shown */
    const hostView = !!(s && s.server && s.server.hostView);
    document.body.classList.toggle('cloud', cloud);
    document.body.classList.toggle('hostview', cloud && hostView);
    sayMode(cloud, hostView);
    try{
      sessionStorage.setItem('slh-mode', cloud ? 'cloud' : 'host');
      sessionStorage.setItem('slh-hostview', (cloud && hostView) ? '1' : '0');
    }catch(e){}
  }).catch(liveDown);
  const b = document.getElementById('themeBtn');
  if(b) b.onclick = toggle;
  apply();
  window.SLHTheme = { apply, toggle };
  /* TVs: full screen, screen kept awake, header trimmed (web/kiosk.js) */
  const k = document.createElement('script'); k.src = '/web/kiosk.js'; document.head.appendChild(k);
})();
