'use strict';
/* Telling a person the board has gone stale (5 Dec 2026).

   The floor leans on the board now, and the only thing that keeps it alive
   is a PC somebody has to be signed in to. On 4 Dec it went quiet at 10:27
   at night and stayed quiet for ten hours with nothing anywhere saying so.
   This runs on the cloud copy, which is always up, and watches two things:

     silent - the host PC has not pushed at all (app closed, PC signed out,
              asleep or off). The fix is a person signing in to it.
     stale  - it pushes, but its newest SAP export is old: the app is up and
              SAP is not answering it. SAP recovery tries first; this is for
              when it has not managed.

   Only while a shift is working by the schedule on the picker page, so a
   PC switched off for the weekend does not buzz a phone at 3am - and if it
   is still down when the next shift starts, that is when it says so.

   One message when it goes wrong, a reminder every remindMin while it stays
   wrong, and one when it comes back. Where to send comes from the cloud's
   secrets, never from the repository (this code is copied into the hub):

     ALERT_NTFY_TOPIC   a push to the ntfy phone app (https://ntfy.sh/<topic>);
                        the topic is the only key, so it is long and random
     ALERT_NTFY_URL     another ntfy server, if wanted (default https://ntfy.sh)
     TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM, ALERT_SMS_TO
                        a text message, once there is a Twilio account
     ALERT_AFTER_MIN    minutes of silence before it counts (default 10)
     ALERT_STALE_MIN    minutes since the newest export (default 20)
     ALERT_REMIND_MIN   minutes between reminders (default 60, 0 = never) */
const https = require('https');
const http = require('http');
const schedule = require('./schedule');
const model = require('./model');

function num(v, d){ const n = parseFloat(v); return isFinite(n) && n >= 0 ? n : d; }
function ago(ms){
  const m = Math.round(ms / 60000);
  if(m < 60) return m + ' min';
  const h = Math.floor(m / 60), r = m % 60;
  return h + ' h' + (r ? ' ' + r + ' min' : '');
}
function clock(t){
  const d = new Date(t);
  let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return h + ':' + String(d.getMinutes()).padStart(2, '0') + ' ' + ap;
}

/* POST, resolve with { ok, status, body }; never rejects, never throws */
function post(url, body, headers, auth){
  return new Promise(resolve => {
    let u;
    try{ u = new URL(url); }catch(e){ return resolve({ ok: false, status: 0, body: 'bad address' }); }
    const data = Buffer.from(body, 'utf8');
    const opts = { method: 'POST', headers: Object.assign({ 'Content-Length': data.length }, headers || {}), timeout: 15000 };
    if(auth) opts.auth = auth;
    const req = (u.protocol === 'http:' ? http : https).request(u, opts, res => {
      let b = ''; res.on('data', d => { if(b.length < 2000) b += d; });
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: b }));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', e => resolve({ ok: false, status: 0, body: e.message }));
    req.end(data);
  });
}

function channels(env){
  const out = [];
  const topic = String(env.ALERT_NTFY_TOPIC || '').trim();
  if(topic){
    const base = String(env.ALERT_NTFY_URL || 'https://ntfy.sh').replace(/\/+$/, '');
    out.push({ name: 'phone app', send: (title, text, urgent) => post(base + '/' + encodeURIComponent(topic), text,
      { 'Title': title, 'Priority': urgent ? '5' : '3', 'Tags': urgent ? 'rotating_light' : 'white_check_mark', 'Content-Type': 'text/plain; charset=utf-8' }) });
  }
  const sid = String(env.TWILIO_SID || '').trim(), tok = String(env.TWILIO_TOKEN || '').trim();
  const from = String(env.TWILIO_FROM || '').trim(), to = String(env.ALERT_SMS_TO || '').trim();
  if(sid && tok && from && to){
    out.push({ name: 'text message', send: (title, text) => post('https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(sid) + '/Messages.json',
      new URLSearchParams({ To: to, From: from, Body: title + ': ' + text }).toString(),
      { 'Content-Type': 'application/x-www-form-urlencoded' }, sid + ':' + tok) });
  }
  return out;
}

class FeedAlert {
  /* store: the CloudStore (received = last push, newestMtime() = newest
     export). schedOf(): the parsed shift schedule. */
  constructor(store, schedOf, log, opt){
    opt = opt || {};
    this.store = store;
    this.schedOf = schedOf || (() => []);
    this.log = log || (() => {});
    const env = opt.env || process.env;
    this.afterMs = num(env.ALERT_AFTER_MIN, 10) * 60000;
    this.staleMs = num(env.ALERT_STALE_MIN, 20) * 60000;
    this.remindMs = num(env.ALERT_REMIND_MIN, 60) * 60000;
    this.channels = opt.channels || channels(env);
    this.url = String(env.ALERT_LINK || 'https://staging-lane-health.fly.dev/admin');
    this.state = { kind: null, since: null, told: 0, lastSent: null, lastResult: null };
    this.timer = null;
  }
  start(){
    if(!this.channels.length){ this.log('alerts: nowhere to send them (no ALERT_NTFY_TOPIC or Twilio secrets), so none are sent'); return this; }
    this.log('alerts: watching the host feed; sending to ' + this.channels.map(c => c.name).join(' and '));
    this.timer = setInterval(() => { this.check(Date.now()).catch(e => this.log('alerts: ' + e.message, 'warn')); }, 60000);
    if(this.timer.unref) this.timer.unref();
    return this;
  }
  stop(){ if(this.timer) clearInterval(this.timer); this.timer = null; }
  working(now){
    const d = new Date(now), h = d.getHours() + d.getMinutes() / 60;
    try{ return schedule.dayShape(this.schedOf(), model.dayKey(d)).working.some(([a, b]) => h >= a && h < b); }
    catch(e){ return true; }
  }
  /* what is wrong right now, if anything */
  verdict(now){
    const last = this.store.received || null;
    if(!last) return null;                          // never fed: nothing to compare with
    if(now - last >= this.afterMs) return { kind: 'silent', since: last };
    const newest = this.store.newestMtime ? this.store.newestMtime() : null;
    if(newest && now - newest >= this.staleMs) return { kind: 'stale', since: newest };
    return null;
  }
  async check(now){
    const v = this.verdict(now), s = this.state;
    if(!v){
      if(s.kind){
        const was = s.kind, took = now - s.since;
        Object.assign(s, { kind: null, since: null });
        /* only say it is back if somebody was told it was gone */
        if(s.told) await this.send('Arden board is back', (was === 'silent' ? 'The host PC is sending again' : 'SAP exports are fresh again') +
          ' after ' + ago(took) + '.', false, now);
        s.told = 0;
      }
      return null;
    }
    if(s.kind !== v.kind){ Object.assign(s, { kind: v.kind, since: v.since, told: 0 }); }
    if(!this.working(now)) return null;
    const due = !s.told || (this.remindMs > 0 && now - s.lastSent >= this.remindMs);
    if(!due) return null;
    const host = (this.store.data && this.store.data.host) || 'the host PC';
    const text = v.kind === 'silent'
      ? host + ' has sent nothing for ' + ago(now - v.since) + ' (last at ' + clock(v.since) + '). The board is frozen. Somebody needs to sign in to that PC and check the app is running. ' + this.url
      : host + ' is running but its newest SAP export is ' + ago(now - v.since) + ' old (' + clock(v.since) + '). SAP is not answering it; check SAP is signed in on that PC. ' + this.url;
    await this.send(s.told ? 'Arden board still down' : 'Arden board is down', text, true, now);
    s.told++;
    return v.kind;
  }
  async send(title, text, urgent, now){
    this.state.lastSent = now;
    const res = await Promise.all(this.channels.map(c => c.send(title, text, urgent).then(r => ({ name: c.name, ok: r.ok, status: r.status, why: r.ok ? '' : String(r.body || '').slice(0, 200) }))));
    this.state.lastResult = { at: now, title, res };
    res.forEach(r => this.log('alerts: ' + title + ' -> ' + r.name + (r.ok ? ' sent' : ' FAILED (' + r.status + ' ' + r.why + ')'), r.ok ? 'info' : 'warn'));
    return res;
  }
  status(){
    return { channels: this.channels.map(c => c.name), afterMin: this.afterMs / 60000, staleMin: this.staleMs / 60000,
             remindMin: this.remindMs / 60000, kind: this.state.kind, since: this.state.since, told: this.state.told, last: this.state.lastResult };
  }
}

module.exports = { FeedAlert, channels, post };
