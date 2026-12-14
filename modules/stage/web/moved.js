/* "This screen moved" notice (Dec 2026: staging-lane-health -> ardenops).
   The old address 301s every page here and tags the trip with ?moved=1.
   A 301 never fixes a bookmark, so whoever arrives that way is told once
   per visit to update it. The tag is taken straight back out of the
   address bar, so a bookmark saved from here is clean and a reload does
   not show it again. Not shown inside the wall panel's frames, and it
   goes away on its own after a minute so a TV is not left wearing it. */
(function(){
  let q;
  try{ q = new URLSearchParams(location.search); }catch(e){ return; }
  if(q.get('moved') !== '1') return;
  q.delete('moved');
  const rest = q.toString();
  const clean = location.pathname + (rest ? '?' + rest : '') + location.hash;
  try{ history.replaceState(history.state, '', clean); }catch(e){}
  if(window.top !== window) return;

  function show(){
    const st = document.createElement('style');
    st.textContent =
      '#movedNote{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:99999;' +
      'display:flex;align-items:center;gap:14px;max-width:calc(100vw - 32px);box-sizing:border-box;' +
      'background:#111;color:#fff;border:2px solid #f5b400;border-radius:12px;padding:12px 14px 12px 18px;' +
      'font:15px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.35)}' +
      '#movedNote b{color:#f5b400}' +
      '#movedNote button{font:inherit;font-weight:600;border-radius:8px;cursor:pointer;padding:8px 12px;white-space:nowrap}' +
      '#movedNote .cp{background:#f5b400;color:#111;border:0}' +
      '#movedNote .x{background:transparent;color:#fff;border:1px solid #555;padding:8px 11px}' +
      '@media (max-width:640px){#movedNote{flex-wrap:wrap;bottom:12px}}';
    document.head.appendChild(st);
    const box = document.createElement('div');
    box.id = 'movedNote';
    box.setAttribute('role', 'status');
    box.innerHTML =
      '<div>This page has a new address: <b>' + location.host + '</b><br>' +
      'The old one still sends you here for now. Update your bookmark or shortcut.</div>' +
      '<button class="cp" type="button">Copy new link</button>' +
      '<button class="x" type="button" aria-label="Close">✕</button>';
    document.body.appendChild(box);
    const cp = box.querySelector('.cp');
    cp.onclick = function(){
      const link = location.origin + clean;
      const done = function(){ cp.textContent = 'Copied'; };
      if(navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(link).then(done, function(){ prompt('Copy this link:', link); });
      } else prompt('Copy this link:', link);
    };
    const close = function(){ box.remove(); };
    box.querySelector('.x').onclick = close;
    setTimeout(close, 60000);
  }
  if(document.body) show(); else document.addEventListener('DOMContentLoaded', show);
})();
