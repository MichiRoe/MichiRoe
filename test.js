// node test.js  – prüft Klangpegel, Zündfrequenz, Sensorfusion und Getriebe ohne iPhone
const assert = require('assert');
const { PROFILES, makeEngine } = require('./engine.js');
const { Estimator, Gearbox, CAR, throttleFor } = require('./drive.js');
const sr = 48000;
function run(p, rpm, thr, sec = 1.5, pops = 0) {
  const e = makeEngine(sr); e.profile(p); Object.assign(e.T, { rpm, thr, vol: .8, valve: .7, pops, on: 1 });
  const out = new Float32Array(sr * sec), L = new Float32Array(128), R = new Float32Array(128);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i + 128 <= out.length; i += 128) { e.render(L, R); out.set(L, i); }
  return { out: out.subarray(sr / 2), cpu: Number(process.hrtime.bigint() - t0) / 1e9 / sec };
}
const rms = x => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
const mag = (x, f) => { let a = 0, b = 0; x.forEach((v, i) => { const w = 2 * Math.PI * f * i / sr; a += v * Math.cos(w); b += v * Math.sin(w); }); return 2 * Math.hypot(a, b) / x.length; };
for (const p of PROFILES) {
  const a = run(p, p.idle, 0), b = run(p, p.red * .5, .5), c = run(p, p.red * .95, 1);
  for (const x of [a, b, c]) assert(x.out.every(v => Number.isFinite(v) && Math.abs(v) <= 1), p.id);
  console.log(p.id.padEnd(4), 'RMS Leerlauf/Halb/Voll', [a, b, c].map(x => rms(x.out).toFixed(3)).join(' '), 'CPU', (c.cpu * 100).toFixed(1) + '%');
  assert(rms(a.out) > .015 && rms(c.out) > rms(a.out) * 1.3, p.id + ' Pegel');
  if (!p.synth) { const f = p.red * .5 / 120 * p.fire.length; assert(mag(b.out, f) > 3 * mag(b.out, f * 1.037), p.id + ' Zündfrequenz'); }
}
// Fahrt: 0-100 beschleunigen, rollen, Kurven, bremsen. iPhone schräg im Halter, iOS-Vorzeichen, GPS 1 Hz mit Verzögerung
function trip(sign, axisTurn, gps = true) {
  const E = new Estimator(sign); let v = 0, now = 1e12, worst = 0, sum = 0, n = 0; const real = Date.now;
  Date.now = () => now;
  const c = Math.cos(.5), s = Math.sin(.5), q = Math.cos(axisTurn), w = Math.sin(axisTurn);
  const dev = (fwd, left, up) => { const f = fwd * q - left * w, l = fwd * w + left * q; return [-l, up * c + f * s, -f * c + up * s]; };
  const log = [];
  for (let i = 0; i < 60 * 120; i++) {
    const t = i / 60, z = t % 40; let a = z < 3 ? 0 : z < 8 ? 5 : z < 20 ? 0 : z < 27 ? -3.2 : 0; if (v <= 0 && a < 0) a = 0;
    v = Math.max(0, v + a / 60); now += 1000 / 60; log.push(v);
    const lat = z > 10 && z < 18 ? 3 * Math.sin(t) : 0, r = () => (Math.random() - .5) * 1.2;
    const acc = dev(a + r(), lat + r(), r()), g = dev(0, 0, 9.81);
    E.onMotion(acc.map(x => x * sign), acc.map((x, k) => (x + g[k]) * sign), now);
    if (gps && i % 60 === 59) E.onGps(log[Math.max(0, i - 40)] + (Math.random() - .5) * .3, now - 400);
    const o = E.tick(1 / 60);
    if (t > 40) { worst = Math.max(worst, Math.abs(o.v - v)); sum += Math.abs(o.v - v); n++; }
  }
  Date.now = real; return { worst: worst * 3.6, mean: sum / n * 3.6, learned: E.learned };
}
for (const [s, r] of [[-1, 0], [1, 0], [-1, 1.2], [-1, 3.1]]) {
  const x = trip(s, r); console.log('Sensorfusion', s, r, 'Fehler km/h Mittel', x.mean.toFixed(1), 'max', x.worst.toFixed(1), x.learned);
  assert(x.learned && x.mean < 4 && x.worst < 16);
}
// Getriebe: Volllast bis 200, danach sanft ausrollen; kein Gangflattern
for (const p of PROFILES) for (const st of ['ruhig', 'sport', 'rennen']) {
  const G = new Gearbox(p); let v = 0, shifts = [], t = 0, t100 = 0;
  for (; t < 85; t += .02) {
    const full = v < 55 && t < 20, a = full ? CAR.max(v) - CAR.drag(v) : -1.2; v = Math.max(0, v + a * .02);
    if (!t100 && v > 27.78) t100 = t;
    const o = G.step(v, throttleFor(v, a, .5), .02, st); if (o.ev) shifts.push([t, o.ev]);
    assert(o.rpm <= p.red * 1.02 && o.rpm >= 0);
  }
  const flap = shifts.filter((x, i) => i && x[1] !== shifts[i - 1][1] && x[0] - shifts[i - 1][0] < .6).length;
  if (st === 'sport') console.log(p.id, 'Schaltungen', shifts.length, '0-100', t100.toFixed(1));
  assert(flap <= 1 && shifts.length <= 2 * (p.gears.length - 1) + 2 && G.g === 0, p.id + st + JSON.stringify(shifts));
}
console.log('alles ok');
