'use strict';
{
const $ = id => document.getElementById(id);
const S = { p: 'v8', vol: .75, valve: .7, pops: .55, sensi: .5, style: 'sport', mix: false, flip: false };
try { Object.assign(S, JSON.parse(localStorage.getItem('motorklang') || '{}')); } catch {}
const save = () => { try { localStorage.setItem('motorklang', JSON.stringify(S)); } catch {} };
const asks = typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function';
// iPhone und iPad melden Beschleunigungen mit umgekehrtem Vorzeichen; das iPad gibt sich als Mac aus
const apple = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

let prof = PROFILES.find(p => p.id === S.p) || PROFILES[0];
let mode = 'demo', on = false, t0 = 0, gas = 0, brake = 0, pedal = 0, dv = 0, watch = null, lock = null, gpsErr = '', motErr = '', maxK = 8, listening = false;
const box = new Gearbox(prof);
let est = new Estimator(apple ? -1 : 1);
const say = t => { $('msg').textContent = t; $('msg').hidden = !t; };

/* ---------- Ton ---------- */
let ctx = null, send = () => {}, ready = null;
const session = () => { try { navigator.audioSession.type = S.mix ? 'ambient' : 'playback'; } catch {} };
function audio() {
  if (ctx) return ready;
  session();
  ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  ctx.onstatechange = () => { if (on && ctx.state !== 'running') say('Der Ton wurde vom iPhone unterbrochen. Tippen Sie auf die Seite, um ihn fortzusetzen.'); else if (on) say(''); };
  ready = (async () => {
    try {
      const src = `${makeEngine};registerProcessor('motor',class extends AudioWorkletProcessor{constructor(){super();const e=this.e=makeEngine(sampleRate);this.port.onmessage=({data:d})=>{if(d.profile)e.profile(d.profile);if(d.T)Object.assign(e.T,d.T);if(d.burst)e.burst(d.burst)}}process(i,[o]){this.e.render(o[0],o[1]);return true}})`;
      const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(url);
      const n = new AudioWorkletNode(ctx, 'motor', { numberOfInputs: 0, outputChannelCount: [2] });
      n.connect(ctx.destination); send = m => n.port.postMessage(m);
    } catch {
      // Rückfall für Umgebungen ohne AudioWorklet
      const e = makeEngine(ctx.sampleRate), n = ctx.createScriptProcessor(1024, 0, 2);
      n.onaudioprocess = v => e.render(v.outputBuffer.getChannelData(0), v.outputBuffer.getChannelData(1));
      n.connect(ctx.destination); window.__node = n;
      send = m => { if (m.profile) e.profile(m.profile); if (m.T) Object.assign(e.T, m.T); if (m.burst) e.burst(m.burst); };
    }
    send({ profile: prof });
  })();
  return ready;
}

/* ---------- Sensoren ---------- */
const xyz = a => a && a.x != null ? [a.x, a.y, a.z] : null;
function onMotion(e) {
  const a = xyz(e.acceleration), g = xyz(e.accelerationIncludingGravity);
  if (a && g) est.onMotion(a, g, Date.now());
}
let lastPos = null;
function onPos(p) {
  gpsErr = '';
  const c = p.coords; let v = c.speed;
  if (v == null || v < 0) {
    // ohne Doppler-Tempo: aus dem Abstand zweier genauer Positionen
    v = null;
    if (lastPos && c.accuracy < 15 && p.timestamp > lastPos.timestamp) {
      const r = Math.PI / 180, q = lastPos.coords, x = (c.longitude - q.longitude) * r * Math.cos(c.latitude * r), y = (c.latitude - q.latitude) * r;
      const d = Math.hypot(x, y) * 6371e3; v = d < 2 ? 0 : d / ((p.timestamp - lastPos.timestamp) / 1000);
    }
  }
  lastPos = p; est.acc = c.accuracy;
  // manche Browser liefern Zeitstempel mit anderer Basis
  const now = Date.now(), t = Math.abs(now - p.timestamp) < 5000 ? p.timestamp : now - 300;
  if (v != null && v < 90) est.onGps(v, t);
}
async function sensors() {
  // iOS verlangt diese Abfrage unmittelbar aus dem Tippen heraus
  let q = null;
  if (asks) try { q = DeviceMotionEvent.requestPermission(); } catch (e) { q = Promise.reject(e); }
  if (navigator.geolocation) {
    if (watch == null) watch = navigator.geolocation.watchPosition(onPos, e => { gpsErr = e.code === 1 ? 'nicht erlaubt' : 'kein Empfang'; if (e.code === 1) { navigator.geolocation.clearWatch(watch); watch = null; } }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  } else gpsErr = 'nicht vorhanden';
  try { if (q && await q !== 'granted') throw 0; motErr = ''; if (!listening) { listening = true; addEventListener('devicemotion', onMotion); } }
  catch { motErr = 'nicht erlaubt'; }
}
function sensorsOff() {
  if (watch != null) navigator.geolocation.clearWatch(watch); watch = null; lastPos = null;
  removeEventListener('devicemotion', onMotion); listening = false;
}
async function awake() { try { if (on && !lock) { lock = await navigator.wakeLock.request('screen'); lock.onrelease = () => lock = null; if (!on) lock.release(); } } catch {} }

/* ---------- Ablauf ---------- */
function fresh() { est = new Estimator(apple ? -1 : 1); est.flip = S.flip ? -1 : 1; dv = 0; box.set(prof); }
async function start() {
  on = true; t0 = performance.now(); say(''); fresh(); box.rpm = 0;
  $('go').textContent = 'Motor abstellen';
  const r = audio(); ctx.resume();
  if (mode === 'drive') sensors();
  awake(); await r; t0 = performance.now();
}
function stop() {
  on = false; $('go').textContent = 'Motor starten'; say(''); sensorsOff(); if (lock) lock.release();
  setTimeout(() => { if (!on && ctx) ctx.suspend(); }, 900);
}
function setMode(m) {
  if (m === mode) return;
  if (on) stop(); mode = m; gas = brake = 0; fresh();
  $('mDemo').setAttribute('aria-pressed', m === 'demo'); $('mDrive').setAttribute('aria-pressed', m === 'drive');
  $('ped').hidden = m !== 'demo'; $('sens').hidden = m !== 'drive';
}

let last = performance.now(), view = { rpm: 0, gear: 'N', v: 0 };
function step() {
  const now = performance.now(), dt = Math.min(.1, (now - last) / 1000); last = now;
  if (dt <= 0) return;
  let v, thr;
  if (mode === 'demo') {
    pedal += (gas - pedal) * (1 - Math.exp(-dt / .09));
    const a = on ? pedal * CAR.max(dv) - CAR.drag(dv) - (dv > .1 ? brake * 8 + (1 - pedal) * .7 : 0) : -4;
    dv = Math.max(0, dv + a * dt); v = dv; thr = pedal;
  } else {
    const o = est.tick(dt); v = o.v; thr = throttleFor(v, o.a, S.sensi);
    if (v < .6 && o.a < .5) thr = 0;
  }
  const e = (now - t0) / 1000, crank = on && e < .75, flare = on && e >= .75 && e < 1.25;
  const o = box.step(v, thr, dt, S.style);
  let rpm = o.rpm, t = o.thr;
  if (!on) { box.rpm *= Math.exp(-dt / .12); rpm = box.rpm; t = 0; }
  else if (crank) { rpm = box.rpm = 230; t = .1; }
  else if (flare && v < 2) { box.rpm = Math.max(box.rpm, prof.idle * 1.9 * Math.min(1, (e - .75) / .18 + .3)); rpm = box.rpm; t = .5; }
  if (on && o.ev === 'up' && thr > .55 && S.style !== 'ruhig' && !prof.synth) send({ burst: .35 + S.pops * .9 });
  send({ T: { rpm, thr: t, vol: S.vol * 1.25, valve: S.valve, pops: S.pops, starter: crank && !prof.synth ? 1 : 0, on: on ? 1 : 0 } });
  view = { rpm, gear: prof.synth ? 'D' : v < .6 ? 'N' : o.gear, v };
}
setInterval(step, 20);

/* ---------- Anzeige ---------- */
const A0 = -125, A1 = 125;
function dial() {
  maxK = Math.ceil(prof.red / 1000 + .4);
  const at = (k, r) => { const w = (A0 + (A1 - A0) * k / maxK - 90) * Math.PI / 180; return [200 + r * Math.cos(w), 200 + r * Math.sin(w)].map(x => x.toFixed(1)); };
  let h = `<path d="M${at(prof.red / 1000, 172)}A172 172 0 0 1 ${at(maxK, 172)}" fill="none" stroke="var(--hot)" stroke-width="13"/>`;
  for (let k = 0; k <= maxK * 5; k++) {
    const m = k % 5 === 0, x = k / 5;
    h += `<path d="M${at(x, 178)}L${at(x, m ? 156 : 167)}" stroke="var(--num)" stroke-width="${m ? 4 : 1.8}"/>`;
    if (m) { const [a, b] = at(x, 134); h += `<text x="${a}" y="${+b + 11}" font-size="33">${x}</text>`; }
  }
  $('ticks').innerHTML = h;
}
const put = (id, t) => { t = String(t); if ($(id).textContent !== t) $(id).textContent = t; };
function draw() {
  $('needle').setAttribute('transform', `rotate(${(A0 + (A1 - A0) * Math.min(1, view.rpm / 1000 / maxK)).toFixed(1)} 200 200)`);
  put('gear', view.gear); put('kmh', Math.round(view.v * 3.6));
  if (mode === 'drive' && on) {
    const gpsOk = est.gps && Date.now() - est.lastG < 6000, warm = performance.now() - t0 > 4000;
    put('sG', gpsErr || (gpsOk ? `aktiv, auf ${Math.round(est.acc)} m genau` : est.gps ? 'Empfang verloren' : 'sucht Signal'));
    put('sM', motErr || (est.motion ? 'aktiv' : warm ? 'liefert keine Daten' : 'startet'));
    put('sD', est.learned ? 'gelernt' : 'Annahme: Display zeigt zum Fahrer');
    if (warm && ctx.state === 'running') say(gpsErr === 'nicht erlaubt' && !est.motion ? 'Diese Seite darf hier weder Standort noch Bewegung lesen. Öffnen Sie die App in Safari unter ihrer eigenen Adresse und erlauben Sie beide Abfragen.' : gpsErr === 'nicht erlaubt' ? 'Ohne Standort kennt die App das Tempo nicht. Erlauben Sie ihn in den iPhone-Einstellungen unter Datenschutz, Ortungsdienste, Safari-Websites.' : '');
  }
  requestAnimationFrame(draw);
}

/* ---------- Bedienung ---------- */
$('list').innerHTML = PROFILES.map(p => `<button data-p="${p.id}"><b>${p.name}</b><span>${p.info}</span></button>`).join('');
function mark() {
  for (const b of $('list').children) b.setAttribute('aria-pressed', b.dataset.p === prof.id);
  for (const b of $('style').children) b.setAttribute('aria-pressed', b.dataset.s === S.style);
}
$('list').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  prof = PROFILES.find(p => p.id === b.dataset.p); S.p = prof.id; save();
  box.set(prof); send({ profile: prof }); dial(); mark();
};
$('style').onclick = e => { if (e.target.dataset.s) { S.style = e.target.dataset.s; save(); mark(); } };
for (const id of ['vol', 'valve', 'pops', 'sensi']) { $(id).value = S[id]; $(id).oninput = e => { S[id] = +e.target.value; save(); }; }
for (const id of ['mix', 'flip']) { $(id).checked = S[id]; $(id).onchange = e => { S[id] = e.target.checked; save(); if (id === 'mix') session(); else { est.flip = S.flip ? -1 : 1; est.relearn(); } }; }
$('again').onclick = () => { est.relearn(); say('Fahrtrichtung wird beim nächsten Beschleunigen neu gelernt.'); };
$('go').onclick = () => on ? stop() : start();
$('mDemo').onclick = () => setMode('demo'); $('mDrive').onclick = () => setMode('drive');
const press = (id, set) => {
  const b = $(id), s = x => { set(x); b.classList.toggle('on', !!x); };
  b.onpointerdown = e => { try { b.setPointerCapture(e.pointerId); } catch {} if (!on) start(); s(1); };
  b.onpointerup = b.onpointercancel = b.onlostpointercapture = () => s(0);
  b.oncontextmenu = e => e.preventDefault();
  b.onkeydown = e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) { if (!on) start(); s(1); } } };
  b.onkeyup = b.onblur = () => s(0);
};
press('gas', x => gas = x); press('brake', x => brake = x);
document.addEventListener('pointerup', () => { if (on && ctx && ctx.state !== 'running') { ctx.resume(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && on) { ctx && ctx.resume(); awake(); } });
dial(); mark(); draw();
}
