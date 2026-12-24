'use strict';
/* Klangsynthese. Jede Zündung schickt einen Druckstoß in ein simuliertes Auspuffrohr.
   makeEngine() ist absichtlich in sich geschlossen: Der Quelltext wird auch als AudioWorklet geladen. */

const even = (n, banks) => Array.from({ length: n }, (_, i) => [i / n, banks === 2 ? i % 2 : 0]);

/* fire: [Position im 720°-Zyklus 0..1, Zylinderbank]; pipe: Rohrresonanz in Hz je Bank;
   tau: Dauer des Druckstoßes in ms; uneven: Unterschied zwischen den Zylindern; body: Resonanzen der Anlage;
   gears: Endgeschwindigkeit je Gang in km/h */
const PROFILES = [
  { id: 'v8', name: 'V8 Muscle', info: 'Tiefes, unrundes Blubbern', idle: 720, red: 6800, gain: 1.5,
    fire: [[0, 0], [90, 1], [180, 1], [270, 0], [360, 1], [450, 0], [540, 0], [630, 1]].map(([a, b]) => [a / 720, b]),
    pipe: [62, 71], tau: 1.5, uneven: .22, noise: .5, body: [[95, 1.1], [240, .6]], bright: .75, gears: [62, 100, 145, 195, 245, 290] },
  { id: 'v8f', name: 'V8 Flatplane', info: 'Heiser und drehfreudig', idle: 950, red: 8600, gain: 1.6,
    fire: even(8, 2), pipe: [118, 131], tau: .75, uneven: .13, noise: .6, body: [[210, .7], [620, .7]], bright: 1.1, gears: [65, 105, 145, 185, 228, 280] },
  { id: 'v10', name: 'V10 Sauger', info: 'Schreit bis 8.700 Umdrehungen', idle: 950, red: 8700, gain: 1.35,
    fire: even(10, 2), pipe: [140, 152], tau: .65, uneven: .1, noise: .45, body: [[290, .8], [880, .8]], bright: 1.25, gears: [68, 108, 148, 190, 232, 285] },
  { id: 'v12', name: 'V12 Gran Turismo', info: 'Seidig, singt oben heraus', idle: 850, red: 8500, gain: 1.7,
    fire: even(12, 2), pipe: [128, 135], tau: .7, uneven: .06, noise: .28, body: [[330, .8], [760, .6]], bright: 1, gears: [75, 118, 160, 205, 250, 300] },
  { id: 'b6', name: 'Boxer 6', info: 'Metallisch, sägend', idle: 850, red: 9000, gain: 1.9,
    fire: even(6, 2), pipe: [105, 119], tau: .85, uneven: .16, noise: .6, body: [[185, .8], [540, .9]], bright: 1.05, gears: [70, 112, 155, 195, 235, 285] },
  { id: 'i5', name: 'Fünfzylinder Turbo', info: 'Rallye-Klang mit Ladedruck', idle: 850, red: 7200, gain: 1.15, turbo: 1,
    fire: even(5, 1), pipe: [82, 82], tau: 1.05, uneven: .3, noise: .65, body: [[150, .9], [430, .9]], bright: .95, gears: [58, 95, 135, 178, 225, 280] },
  { id: 'i4', name: 'Vierzylinder Turbo', info: 'Kompaktsportler, knallt gern', idle: 850, red: 6900, gain: 1.1, turbo: .8,
    fire: even(4, 1), pipe: [90, 90], tau: 1.2, uneven: .12, noise: .7, body: [[125, 1], [360, .8]], bright: .85, gears: [55, 90, 128, 170, 215, 270] },
  { id: 'v2', name: 'V-Twin', info: 'Motorrad, stampfend', idle: 850, red: 5800, gain: 1.1,
    fire: [[0, 0], [315 / 720, 1]], pipe: [74, 80], tau: 2, uneven: .1, noise: .6, body: [[85, 1], [260, .7]], bright: .7, gears: [70, 110, 150, 195, 270] },
  { id: 'ev', name: 'Raumgleiter', info: 'Elektrisch, stufenlos ohne Gänge', idle: 600, red: 8000, gain: 0.8, synth: 1,
    fire: even(4, 2), pipe: [100, 110], tau: 1, uneven: 0, noise: 0, body: [[200, 0], [500, 0]], bright: 1, gears: [265] },
];

function makeEngine(sr) {
  const TAU = Math.PI * 2, N = 4096, M = N - 1;
  const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
  const bank = () => ({ s1: 0, s2: 0, buf: new Float32Array(N), w: 0, lp: 0, x1: 0, hp: 0, m1: 0, m2: 0,
    r: [{ a: 0, b: 0 }, { a: 0, b: 0 }] });
  const B = [bank(), bank()];
  let P = null, cg = [], i = 0, cyc = 0, carry = [0, 0];
  let rpm = 0, thr = 0, vol = 0, level = 0;
  const T = { rpm: 0, thr: 0, vol: .8, valve: .7, pops: .5, starter: 0, on: 0 };
  let fuel = 0, pop = 0, popD = 0, boost = 0, blow = 0, prevThr = 0, whis = 0, nb1 = 0, nb2 = 0, st = 0, wh = 0;
  const ph = new Float64Array(6);
  const rnd = () => Math.random() * 2 - 1;

  function profile(p) {
    P = p; i = 0; cyc = 0;
    // fester Zylindercharakter, bei jedem Laden gleich
    cg = p.fire.map((_, k) => 1 + p.uneven * Math.sin(k * 2.4 + 1) * 1.3);
  }
  function burst(a) { pop = Math.max(pop, a); popD = Math.exp(-1 / (sr * (.006 + Math.random() * .016))); }

  function render(L, R) {
    const n = L.length;
    if (!P) { L.fill(0); R.fill(0); return; }
    const kR = 1 - Math.exp(-1 / (sr * .022)), kT = 1 - Math.exp(-1 / (sr * .03)), kV = 1 - Math.exp(-1 / (sr * .06));
    // Regelgrößen, die pro Block reichen
    const rr = clamp(rpm / P.red, 0, 1.1);
    const tau = P.tau * (1 - .45 * rr) / 1000, d = Math.exp(-1 / (tau * sr));
    const open = clamp(T.valve * (.35 + .65 * thr) + .25 * T.valve * rr, 0, 1);
    const cut = 1 - Math.exp(-TAU * Math.min(sr * .4, (320 + 5200 * open * open + 900 * rr) * P.bright) / sr);
    const drive = 1 + 2.4 * thr * (.4 + T.valve * .6);
    const D = P.pipe.map(f => clamp(sr / (2 * f), 8, N - 4));
    const fb = .52 + .16 * T.valve;
    const F = P.body.map(([f]) => 2 * Math.sin(Math.PI * f / sr));
    boost += (thr * clamp(rr * 1.8 - .25, 0, 1) - boost) * (1 - Math.exp(-n / (sr * .45)));
    if (P.turbo && prevThr - T.thr > .25 && boost > .35) blow = boost * P.turbo;
    prevThr = T.thr;
    // unverbrannter Kraftstoff im Auspuff: lädt sich unter Last, knallt im Schub
    const load = thr * rr;
    if (load > fuel) fuel += (load - fuel) * (1 - Math.exp(-n / (sr * .25)));
    else fuel *= Math.exp(-n / (sr * 1.6));
    if (!P.synth && thr < .12 && rr > .32 && T.on && Math.random() < T.pops * fuel * 26 * n / sr) burst(.5 + Math.random() * 1.1);

    for (let s = 0; s < n; s++) {
      rpm += (T.rpm - rpm) * kR; thr += (T.thr - thr) * kT; vol += (T.vol - vol) * kV; level += (T.on - level) * kV;
      let l = 0, r = 0;
      if (P.synth) {
        const f = 42 + rpm * .034;
        const q = [1, 1.5, 2.01, 3.02, 5.98, .5], g = [.5, .28, .3 * (.3 + thr), .22 * thr, .1 * thr * T.valve, .5];
        let a = 0, b = 0;
        for (let k = 0; k < 6; k++) {
          ph[k] += f * q[k] / sr; if (ph[k] > 1) ph[k] -= 1;
          const y = Math.sin(TAU * ph[k] + 1.4 * thr * Math.sin(TAU * ph[5] * 2)) * g[k];
          if (k & 1) a += y; else b += y;
        }
        const amp = (.28 + .5 * thr + .25 * rr);
        l = (a + b * .7) * amp; r = (b + a * .7) * amp;
      } else {
        const inc = rpm / 120 / sr;
        cyc += inc;
        const inj = [carry[0], carry[1]]; carry[0] = carry[1] = 0;
        while (cyc >= P.fire[i][0]) {
          const [a, b] = P.fire[i], frac = inc > 0 ? clamp((cyc - a) / inc, 0, 1) : 0;
          const jit = .05 + .14 * (1 - rr) * (1 - thr);
          const e = (.3 + .7 * thr) * cg[i] * (1 + rnd() * jit) * (T.starter ? .25 : 1);
          inj[b] += e * frac; carry[b] += e * (1 - frac);
          if (++i >= P.fire.length) { i = 0; cyc -= 1; }
        }
        pop *= popD;
        const bang = pop > .001 ? pop * rnd() * 1.5 : 0;
        const o = [0, 0];
        for (let b = 0; b < 2; b++) {
          const k = B[b];
          k.s1 = k.s1 * d + inj[b]; k.s2 = k.s2 * d + k.s1 * (1 - d);
          const e = k.s2 * (2.2 + rnd() * P.noise * (.4 + 1.3 * thr)) + bang * (b ? .8 : 1);
          // Rohr: am offenen Ende kehrt der Druckstoß mit umgekehrtem Vorzeichen zurück
          const p = k.w - D[b] + N, i0 = Math.floor(p), fr = p - i0;
          const back = k.buf[i0 & M] * (1 - fr) + k.buf[(i0 + 1) & M] * fr;
          k.lp += (back - k.lp) * .45;
          const y = e - fb * k.lp + 1e-18;
          k.buf[k.w] = y; k.w = (k.w + 1) & M;
          k.hp = .996 * (k.hp + y - k.x1); k.x1 = y;
          k.m1 += (k.hp - k.m1) * cut; k.m2 += (k.m1 - k.m2) * cut;
          let v = k.m2;
          for (let q = 0; q < 2; q++) {
            const z = k.r[q]; z.a += F[q] * z.b; z.b += F[q] * (k.hp - z.a - .35 * z.b);
            v += z.b * .35 * P.body[q][1];
          }
          o[b] = Math.tanh(v * drive * .8) / Math.sqrt(drive);
        }
        // Ansaugrauschen, Turbo, Abblasventil
        const wn = rnd(); nb1 += .12 * nb2; nb2 += .12 * (wn - nb1 - .9 * nb2);
        let x = nb2 * .07 * thr * (.3 + rr);
        if (P.turbo) {
          wh += (2600 + 7500 * boost) / sr; if (wh > 1) wh -= 1;
          x += Math.sin(TAU * wh) * .022 * boost * boost * P.turbo;
          if (blow > .002) { blow *= 1 - 7 / sr; whis += (wn - whis) * .5; x += whis * blow * .3; }
        }
        if (T.starter) { st += 190 / sr; if (st > 1) st -= 1; x += (st - .5) * .16 * (1 + .5 * Math.sin(TAU * cyc * P.fire.length)); }
        const mono = P.pipe[0] === P.pipe[1];
        l = mono ? o[0] * .95 + x : o[0] * .75 + o[1] * .45 + x;
        r = mono ? o[0] * .95 + x : o[1] * .75 + o[0] * .45 + x;
      }
      const g = P.gain * vol * level;
      L[s] = Math.tanh(l * g); R[s] = Math.tanh(r * g);
    }
  }
  return { T, profile, burst, render };
}
if (typeof module !== 'undefined') module.exports = { PROFILES, makeEngine };
