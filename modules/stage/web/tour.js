/* The guided tour: one thing lit at a time, with a short note beside it.

   The first time a browser opens the dashboard it gets the tour of the top
   bar and then of the page it is on. After that each page shows its own
   tour once, the first time it is opened. The signpost button in the bar
   runs the tour for the current page again, any time.

   Nothing starts by itself on a screen nobody is standing at: not on a TV
   (kiosk.js's signature, or ?tv=1), not on the two wall views, not inside a
   frame, not with ?notour. And a tour that did start by itself and is then
   left alone closes after a minute and a half, so a forgotten browser never
   sits behind a grey sheet.

   A step names what it points at with `sel`; a step whose target is not on
   the page (or is hidden - half the Settings page is, on the cloud copy) is
   left out, so the same list serves the host and the viewer. `open` names a
   menu in the bar to hold open while the step is up. */
(function(){
  const BAR = [
    { title: 'Welcome to the Arden DC Dashboard',
      text: 'This short tour shows you around. Each page explains itself once, the first time you open it. Use Next and Back, or the arrow keys; Esc closes it.' },
    { sel: '#homeBtn', title: 'Home',
      text: 'One screen for the whole building: shipped, picked, staged, replenishment, every lane, and pick against pack hour by hour.' },
    { sel: '.bar .menu-dd .menu', open: '.bar .menu-dd', title: 'The menu',
      text: 'Every other screen. The live views (Floor TV, Ops, the Classic board), the reports looking back (pickers, packers, replen, people, months), Help and Settings. A page with options of its own has them at the top.' },
    { sel: '#liveDot', title: 'Is it current?',
      text: 'Green means the numbers are fresh from SAP. Amber or red means the pull is behind or stopped. Hover over it for the reason.' },
    { sel: '#viewerPill', title: 'Who is looking',
      text: 'Host PC is the PC beside SAP that pulls the data. PIN viewer is the online copy: it shows what the host sends and cannot change anything. Underneath, how many screens are watching.' },
    { sel: '#themeBtn', title: 'Light or dark',
      text: 'Switches this screen between light and dark. Every screen remembers its own choice.' },
    { sel: '#fsBtn', title: 'Full screen',
      text: 'Fills the screen with the page, the same as F11. Press it again, or Esc, to come back.' },
    { sel: '#tourBtn', title: 'What is on this page',
      text: 'Runs this tour again for whatever page you are on. The full runbook is Help, in the menu.' }
  ];

  const TOURS = {
    /* the front page (overview.html): every card opens the page behind it */
    home: [
      { sel: '#cShip', title: 'Orders shipped', text: 'Orders whose totes left a staging lane today. Tap it for the Floor TV.' },
      { sel: '#cPick', title: 'Picks completed', text: 'Pick tasks confirmed this shift against the day\'s goal. The face follows where the shift is heading. Tap it for picker performance.' },
      { sel: '#cProg', title: 'In progress', text: 'Orders sitting in the staging lanes, split at 4 hours by their oldest tote. Tap it for the ops view.' },
      { sel: '#cRepl', title: 'Replenishment', text: 'Replens open and complete today. The rings are the crew\'s rate against the standard: outer for forward pick, inner for P007.' },
      { sel: '#cLanes', title: 'Staging lanes', text: 'Every lane as a box, coloured by the age of its oldest tote. Tap a lane for its orders.' },
      { sel: '#cNext', title: 'Next up', text: 'What to clear next, oldest first, and the exceptions someone has to go and fix, with the other lanes each order is in.' },
      { sel: '#cPickOps', title: 'Pick and pack', text: 'Pick lines and pack lines in each hour of the shift, on the same scale, so you can see whether pack is keeping up.' },
      { sel: '#cMonths', title: 'Months', text: 'Each month\'s picks against what those hours should have produced at standard.' }
    ],
    summary: [
      { sel: '#kShipped', title: 'Shipped today', text: 'What has gone out the door so far today.' },
      { sel: '#kReady', title: 'Ready to ship', text: 'What is staged and waiting for a truck right now.' },
      { sel: '#kLate', title: 'Over 3 hours', text: 'Staged work that has been waiting more than three hours. This is the one to drive down.' },
      { sel: '.band .hc', title: 'Keeping up',
        text: 'Pick lines an hour go up in amber, pack lines an hour hang down in green, on the same scale. When the amber is taller than the green, pack is falling behind pick.' },
      { sel: '.halves .half:nth-child(1)', title: 'Pick',
        text: 'A live view of picking. The buttons along its top switch between the Classic board, Floor TV, Ops and Pickers; "open" takes that view to a page of its own.' },
      { sel: '.halves .half:nth-child(2)', title: 'Pack',
        text: 'The same for packing: Tiles for the headline numbers, Packers for the ranking, Stations for each bench. This screen remembers what you chose.' }
    ],
    tv: [
      { sel: '#kpis', title: 'The headline numbers', text: 'The staging line at a glance: how much is staged, how old the oldest is, and how the shift is pacing.' },
      { sel: '#lanes', title: 'Every lane', text: 'One tile per staging lane, grouped by area. The colour is the age of the oldest tote in it: the hotter the colour, the longer it has waited.' },
      { sel: '#clear', title: 'Clear next', text: 'The lanes to empty first, oldest work at the top.' },
      { sel: '#stuck', title: 'Stuck', text: 'Orders that are not moving and need somebody to look at them.' },
      { sel: '#paceCard', title: 'Pace', text: 'Cleared per hour so far this shift.' },
      { sel: '.bar .dd.tool', title: 'This screen', text: 'Change the lane layout, or what each lane tile shows. Tiles can also be dragged; Reset layout puts everything back.' }
    ],
    ops: [
      { sel: '#attention', title: 'Needs attention', text: 'Shows only when something is wrong, and says what.' },
      { sel: '#kpis', title: 'The headline numbers', text: 'Where the shift stands against its goal.' },
      { sel: '#pace', title: 'Pace by hour', text: 'Cleared each hour against the goal line. The Table button shows the same thing as numbers.' },
      { sel: '#stuck', title: 'Stuck orders', text: 'Orders that have stopped moving, with how long each has been stuck.' },
      { sel: '#clearNext', title: 'Clear next', text: 'The oldest staged work, in the order to clear it.' },
      { sel: '[data-mod="zones"]', title: 'By area', text: 'How full each staging area is.' },
      { sel: '#map', title: 'Lane map', text: 'The staging lanes in small, coloured by age.' },
      { sel: '.bar .dd.tool', title: 'This screen', text: 'Layout, what the lanes show, and this screen\'s thresholds and goals. Cards can be dragged; Reset layout puts them back.' }
    ],
    board: [
      { sel: '#frame, iframe', title: 'The Classic board', text: 'The original board, unchanged, drawn to fit this screen. It refreshes itself as new data arrives.' }
    ],
    pickers: [
      { sel: '#scope', title: 'Which shift', text: 'This shift is the one on the clock now. Today is every shift so far today.' },
      { sel: '#range', title: 'Or a range', text: 'Yesterday, or the last 7 or 30 days, for one shift or all of them.' },
      { sel: '#measure', title: 'What to measure',
        text: '% of target reads each picker against the standard for the areas they picked in. Effective output is rate times the share of the shift spent picking. Activity shows when they were picking.' },
      { sel: '#kpis', title: 'The crew', text: 'The whole crew in a few numbers for the scope you chose.' },
      { sel: '[data-mod="chart"]', title: 'One bar per picker',
        text: 'Click a picker to open their day. On the activity strip, dotted yellow bands are breaks and the orange band is the 20 minutes of setup at the start of the shift.' },
      { sel: '#tableBtn', title: 'Table', text: 'The same people as rows of numbers, for copying or sorting.' },
      { sel: '#why', title: 'Where the numbers come from', text: 'Open this to see how many tasks were read, what was counted as a pick, and anything that looks wrong with the data.' },
      { sel: '#adminBox', title: 'Standards', text: 'The pick standard for each area, and the standards the last weeks of real picking would recommend.' }
    ],
    packers: [
      { sel: '#segScope', title: 'Scope', text: 'Today, yesterday, or the last 7, 30 or 60 days.' },
      { sel: '#segShift', title: 'Shift', text: 'One shift or all of them.' },
      { sel: '#segMetric', title: 'Rank by', text: 'Lines an hour, total lines, productive time, cartons or pieces. The ranking below follows it.' },
      { sel: '#tiles', title: 'The benches in numbers', text: 'Lines packed, packers on, and the crew rate for the scope you chose.' },
      { sel: '#cardLb', title: 'The ranking', text: 'One bar per packer. Click a packer to see their shift.' },
      { sel: '#cardHours', title: 'Hour by hour', text: 'Lines packed in each hour of the shift.' },
      { sel: '.controls a[href="/packers/people"]', title: 'People', text: 'Every packer over a week, a month or a year, read against the pack standard.' },
      { sel: '#csvBtn', title: 'CSV', text: 'Download what is on the page as a spreadsheet.' }
    ],
    people: [
      { sel: '#period', title: 'Period', text: 'A week, a month or a year.' },
      { sel: '#shift', title: 'Shift', text: 'One shift or all of them.' },
      { sel: '#find', title: 'Find', text: 'Type a user ID, or part of one, to narrow the list.' },
      { sel: '#kpis', title: 'The crew', text: 'The crew over the period, in a few numbers.' },
      { sel: '#tbl', title: 'One row per picker', text: 'Click a column heading to sort by it. Click a person to open their detail, and from there their performance review.' }
    ],
    packpeople: [
      { sel: '#period', title: 'Period', text: 'A week, a month or a year.' },
      { sel: '#shift', title: 'Shift', text: 'One shift or all of them.' },
      { sel: '#find', title: 'Find', text: 'Type a user ID, or part of one, to narrow the list.' },
      { sel: '#cover', title: 'How far back it reaches', text: 'Pack history is collected a little each night. This says how much of the period is in hand so far.' },
      { sel: '#kpis', title: 'The crew', text: 'Packers, lines packed, the crew rate and how the crew reads against standard.' },
      { sel: '#tbl', title: 'One row per packer',
        text: '% of standard is the fair comparison: it allows time for each carton and each line, so a packer on many small cartons is not marked down against one on a few big ones. Click a packer for their days.' }
    ],
    months: [
      { sel: '#range', title: 'Range', text: 'Thirteen months or two years.' },
      { sel: '#meas', title: 'Measurement', text: '% of standard, picks an hour, total picks or hours worked.' },
      { sel: '#kpis', title: 'The year in numbers', text: 'The headline figures for the range.' },
      { sel: '#gallery', title: 'A card a month', text: 'Each card is one month, so a slow slide or a good run shows at a glance.' }
    ],
    data: [
      { sel: '#downloads', title: 'Downloads', text: 'Every table behind the boards, as CSV or JSON, and the original SAP exports.' },
      { sel: '#links', title: 'Live links', text: 'Addresses Excel or Power BI can refresh from, so a workbook stays current by itself.' }
    ],
    admin: [
      { sel: '.status-card', title: 'Is it running?', text: 'The state of the SAP pull, and on the host PC the buttons to start it, stop it or pull now.' },
      { sel: '.tabs', title: 'The sections', text: 'Pull log, pick standards, the review, Floor TV, history, backup and the SAP pull settings.' },
      { sel: '#remoteBox', title: 'From afar', text: 'A few things the online copy can ask the host PC to do: restart SAP, restart the service, pull now.' },
      { sel: '#kvServer', title: 'Service', text: 'Which build is running, and for how long.' },
      { sel: '#tFiles', title: 'The three exports', text: 'The files the boards are built from, and when each last arrived.' }
    ],
    help: [
      { sel: '#pick', title: 'Which document', text: 'The runbook for when something stops, and the definitions for what every number means.' },
      { sel: '#toc', title: 'Contents', text: 'Jump to a section.' },
      { sel: '#printBtn', title: 'Print', text: 'Prints the document on its own, without the bar.' }
    ],
    receiving: [
      { sel: '#boardCard', title: 'The dock board', text: 'The flow left to right: due today, in the yard, at the doors, on the dock, to put away. Drag a trailer from the yard onto a door (or tap it, then tap the door); the gate screen tells the guard which door to send the driver to. Drag it back to the yard to take it off. TV mode shows only this, big.' },
      { sel: '#tiles', title: 'The targets', text: 'Five numbers against their targets: air and live loads put away by the next day, drop containers received within a day, arrival to put away within 2 days, trucks on their appointment day, and trailers waiting more than 2 days right now. Switch the window above them between 7 days and a year.' },
      { sel: '#doorCard', title: 'The doors', text: 'A row for each of the 9 doors across the day, and a row for trucks that have no door yet. Each block is a truck: its colour and its word say where it is. Tap one to work it.' },
      { sel: '#listCard', title: "The day's trucks", text: 'Every truck booked for the day, with the next step on a button: check in, send to a door, start unloading, received, put away. Each tap saves the time and your name.' },
      { sel: '#yardCard', title: 'In the yard', text: 'Trailers checked in and not received yet, the longest wait first. More than 2 days turns red.' },
      { sel: '#putCard', title: 'Waiting for put away', text: 'Loads received and not put away yet.' },
      { sel: '#dockCard', title: 'On the dock', text: 'Stock sitting in the receiving area (GR staging, DOR1, the cubiscan, TOGO, overflow) from the SAP physical stock export, oldest first. Pick why it is there; the reason stays with it until it moves. This replaces the dock report spreadsheet.' },
      { sel: '#inCard', title: 'Open in SAP', text: 'Inbound deliveries from the latest PRDI export: in transit, in the yard, and received but not put away. Tap one to see its lines. Bring a fresh export in at the bottom of the page.' },
      { sel: '#addBtn', title: 'Add a truck', text: 'Book a new appointment: day, time, carrier, where it ships from, the trailer or container number.' }
    ],
    replen: [
      { sel: '#tiles', title: 'Replenishment today', text: 'Replens done and still open today, read from the same warehouse task export as the picks.' },
      { sel: '#stdCard', title: 'Against standard', text: 'The crew against the floor rates: 12 replens an hour into the flow and static racks, 8 an hour into P007, and the two together.' },
      { sel: '#people', title: 'Who is replenishing', text: 'One row per person. Each replen is two steps, a pull-down and a put-away, and each step counts as half to whoever confirmed it. Tap a name to see only their moves.' },
      { sel: '#recent', title: 'Latest moves', text: 'The most recent replen steps, newest first.' },
      { sel: '#areas', title: 'By rack', text: 'Done and open for each rack type the stock is going into.' },
      { sel: '#hours', title: 'By hour', text: 'Replens finished in each hour of the day.' },
      { sel: '#method', title: 'How it is counted', text: 'The rule behind the numbers, and what is left out.' }
    ],
    review: [
      { sel: '#app', title: 'The performance review', text: 'One picker over their last worked days, laid out to print and sign.' }
    ]
  };

  const QUIET = { tv: 1, board: 1 };            // the wall views: only ever on request
  const seenKey = k => 'slh-tour-' + k;
  const seen = k => { try{ return !!localStorage.getItem(seenKey(k)); }catch(e){ return true; } };
  const mark = k => { try{ localStorage.setItem(seenKey(k), '1'); }catch(e){} };
  const visible = el => { if(!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const el = (tag, cls, text) => { const n = document.createElement(tag); if(cls) n.className = cls; if(text != null) n.textContent = text; return n; };
  const pageKey = () => { const b = document.querySelector('.bar[data-page]'); return b ? (b.dataset.page || '') : ''; };

  let closeCurrent = null;

  function run(steps, auto){
    if(closeCurrent) closeCurrent();
    /* a menu step is judged by its button: the menu itself is hidden until held open */
    steps = steps.filter(s => !s.sel || visible(document.querySelector(s.open || s.sel)));
    if(!steps.length) return false;
    let i = 0, held = null, idle = null;
    const spot = el('div', 'tour-spot'), bubble = el('div', 'tour-bubble'), root = el('div', 'tour');
    root.append(spot, bubble);
    document.body.appendChild(root);
    const hold = sel => {
      if(held){ held.classList.remove('open'); held = null; }
      if(sel){ held = document.querySelector(sel); if(held) held.classList.add('open'); }
    };
    const end = () => {
      hold(null); root.remove(); clearTimeout(idle);
      removeEventListener('resize', show); document.removeEventListener('keydown', onKey, true);
      closeCurrent = null;
    };
    closeCurrent = end;
    const nudge = () => { clearTimeout(idle); if(auto) idle = setTimeout(end, 90000); };
    const go = d => { nudge(); i += d; if(i >= steps.length) return end(); if(i < 0) i = 0; show(); };
    function onKey(e){
      if(e.key === 'Escape'){ e.stopPropagation(); end(); }
      else if(e.key === 'ArrowRight' || e.key === 'Enter'){ e.preventDefault(); go(1); }
      else if(e.key === 'ArrowLeft'){ e.preventDefault(); go(-1); }
    }
    /* the page's own click-away handler lets go of an open menu when Next is
       pressed; this puts it back for the step that wants it */
    root.addEventListener('click', e => { e.stopPropagation(); });
    function btn(label, cls, fn){ const b = el('button', 'tour-btn' + (cls ? ' ' + cls : ''), label); b.type = 'button'; b.onclick = fn; return b; }
    function show(){
      const s = steps[i];
      hold(s.open || null);
      const target = s.sel ? document.querySelector(s.sel) : null;
      const row = el('div', 'tour-row');
      row.append(btn('Skip', '', end), el('span', 'tour-grow'));
      if(i > 0) row.append(btn('Back', '', () => go(-1)));
      row.append(btn(i === steps.length - 1 ? 'Done' : 'Next', 'primary', () => go(1)));
      bubble.replaceChildren(el('div', 'tour-count', (i + 1) + ' of ' + steps.length), el('b', '', s.title), el('p', '', s.text), row);
      const bw = Math.min(340, innerWidth - 24);
      if(!target || !visible(target)){
        spot.style.cssText = 'left:50%;top:40%;width:0;height:0;border-width:0;';
        bubble.style.cssText = 'left:50%;top:40%;transform:translate(-50%,-50%);width:' + Math.min(420, innerWidth - 24) + 'px;';
        return;
      }
      try{ target.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }catch(e){}
      const r = target.getBoundingClientRect(), pad = 6;
      const x = Math.max(2, r.left - pad), y = Math.max(2, r.top - pad);
      const w = Math.min(innerWidth - 2, r.right + pad) - x, h = Math.min(innerHeight - 2, r.bottom + pad) - y;
      spot.style.cssText = 'left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px;';
      bubble.style.cssText = 'left:0;top:0;width:' + bw + 'px;visibility:hidden;';
      const bh = bubble.offsetHeight;
      let left = Math.min(Math.max(12, r.left + r.width / 2 - bw / 2), innerWidth - bw - 12), top;
      if(r.bottom + 14 + bh < innerHeight) top = r.bottom + 14;               // under it
      else if(r.top - 14 - bh > 0) top = r.top - 14 - bh;                       // over it
      else if(r.right + bw + 28 < innerWidth){ left = r.right + 16; top = Math.max(12, Math.min(r.top + 20, innerHeight - bh - 12)); }   // beside it
      else if(r.left - bw - 28 > 0){ left = r.left - bw - 16; top = Math.max(12, Math.min(r.top + 20, innerHeight - bh - 12)); }
      else top = Math.max(12, innerHeight - bh - 16);                           // it fills the screen: sit inside, at the bottom
      bubble.style.cssText = 'left:' + left + 'px;top:' + top + 'px;width:' + bw + 'px;';
    }
    addEventListener('resize', show);
    document.addEventListener('keydown', onKey, true);
    show(); nudge();
    return true;
  }

  /* the button in the bar: the page's tour, and the bar's own after it */
  function start(){
    const k = pageKey();
    mark('bar'); if(k) mark(k);
    return run((TOURS[k] || []).concat(BAR.slice(1)), false);
  }

  function auto(){
    const k = pageKey();
    if(!k || QUIET[k]) return;
    if(window.self !== window.top) return;
    if(/[?&]notour\b/.test(location.search) || /[?&](tv|kiosk|frame|panel|compact)=/.test(location.search)) return;
    if(document.body.classList.contains('tv-kiosk') || /Silk|AFT[A-Z0-9]{2,}|SMART-TV|SmartTV|Tizen|Web0S|BRAVIA|CrKey|GoogleTV|Roku/i.test(navigator.userAgent || '')) return;
    if(document.fullscreenElement || document.webkitFullscreenElement) return;
    const first = !seen('bar');
    if(!first && seen(k)) return;
    /* give the page a moment to draw what the steps point at */
    setTimeout(() => {
      if(document.hidden) return;                 // a background tab keeps its turn for when it is looked at
      const steps = first ? BAR.concat(TOURS[k] || []) : (TOURS[k] || []);
      if(run(steps, true)){ mark('bar'); mark(k); }
    }, 900);
  }

  window.SLHTour = { start, auto, run, TOURS, BAR };
  const b = document.getElementById('tourBtn');
  if(b) b.onclick = e => { e.preventDefault(); start(); };
  auto();
})();
