'use strict';
/* Fahrzeug: schätzt Tempo und Beschleunigung aus GPS + Bewegungssensor und leitet Gang, Drehzahl und Gas ab. */

const V3 = {
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  len: a => Math.hypot(a[0], a[1], a[2]),
  flat: (a, up) => V3.sub(a, V3.mul(up, V3.dot(a, up))),
};
const lim = (x, a, b) => Math.min(b, Math.max(a, x));

/* Näherung Kia EV6 GT: etwa 2,2 t, Haftungsgrenze unten, Leistungsgrenze oben. Alles in m/s². */
const CAR = {
  max: v => Math.min(8.5, 205 / Math.max(v, 1)),
  drag: v => v > .3 ? .1 + 2e-4 * v * v : 0,
};

class Estimator {
  /* sign: iOS meldet Beschleunigungen mit umgekehrtem Vorzeichen */
  constructor(sign = 1) {
    this.sign = sign; this.v = 0; this.a = 0; this.raw = 0; this.bias = 0; this.pend = 0; this.flip = 1;
    this.grav = null; this.ref = null; this.H = [0, 0, 0]; this.hist = [];
    this.lastM = 0; this.lastG = 0; this.gps = null; this.acc = null; this.relearn();
  }
  relearn() { this.S = [0, 0, 0]; this.W = 0; this.prevG = null; }
  get learned() { return this.W > 8 && V3.len(this.S) / this.W > .55; }
  get motion() { return Date.now() - this.lastM < 1000; }

  forward(up) {
    if (this.learned) { const f = V3.flat(this.S, up), l = V3.len(f); if (l > 1e-6) return V3.mul(f, 1 / l); }
    // Annahme: Display zeigt zum Fahrer; liegt das iPhone flach, zeigt seine Oberkante nach vorn
    const f = V3.flat(Math.abs(up[2]) < .8 ? [0, 0, -1] : [0, 1, 0], up);
    return V3.mul(f, this.flip / (V3.len(f) || 1));
  }
  onMotion(acc, incl, t) {
    const dt = lim((t - this.lastM) / 1000, 0, .1), first = !this.lastM; this.lastM = t;
    acc = V3.mul(acc, this.sign);
    const g = V3.sub(V3.mul(incl, this.sign), acc);
    this.grav = this.grav ? V3.add(V3.mul(this.grav, .97), V3.mul(g, .03)) : g;
    const gl = V3.len(this.grav); if (gl < 5 || first) return;
    const up = V3.mul(this.grav, 1 / gl);
    // Halterung verändert: Fahrtrichtung neu lernen
    if (!this.ref) this.ref = up;
    if (V3.dot(this.ref, up) < .92) { this.ref = up; this.relearn(); }
    const h = V3.flat(acc, up);
    this.H = V3.add(this.H, V3.mul(h, dt));
    this.raw = lim(V3.dot(h, this.forward(up)), -12, 12) - this.bias;
    this.a += (this.raw - this.a) * (1 - Math.exp(-dt / .12));
    const use = Math.abs(this.a) < .12 ? 0 : this.raw;
    this.v = Math.max(0, this.v + use * dt);
    // ohne GPS ist das Tempo nicht beobachtbar: langsam ausrollen statt wegdriften
    if (t - this.lastG > 15000) this.v *= Math.exp(-dt / 40);
    this.hist.push({ t, v: this.v, H: this.H });
    if (this.hist.length > 400) this.hist.shift();
  }
  at(t) {
    const h = this.hist; if (!h.length || t < h[0].t - 200) return null;
    for (let i = h.length - 1; i >= 0; i--) if (h[i].t <= t) return h[i];
    return h[0];
  }
  /* v in m/s, t = Zeitstempel der Messung in ms */
  onGps(v, t) {
    const old = this.gps, moving = this.motion; this.lastG = t;
    this.gps = { v, t };
    if (!moving) {
      if (old && t > old.t && t - old.t < 4000) this.a = .5 * this.a + .5 * (v - old.v) / ((t - old.t) / 1000);
      this.pend = v - this.v; return;
    }
    const h = this.at(t - 250);
    if (!h) { this.pend = v - this.v; return; }
    if (this.prevG && t - this.prevG.t < 2600) {
      const dv = v - this.prevG.v, dH = V3.sub(h.H, this.prevG.H);
      if (Math.abs(dv) > .5) {
        this.S = V3.add(V3.mul(this.S, .985), V3.mul(dH, dv));
        this.W = this.W * .985 + V3.len(dH) * Math.abs(dv);
      }
    }
    this.prevG = { v, t, H: h.H };
    const e = v - h.v;
    this.pend = Math.abs(e) > 6 ? e : e * .6;
    this.bias = lim(this.bias - .03 * lim(e, -2, 2), -.6, .6);
    if (v < .4 && Math.abs(this.a) < .4) this.pend = -this.v;
  }
  tick(dt) {
    const k = Math.min(1, dt / .35), c = this.pend * k; this.pend -= c; this.v = Math.max(0, this.v + c);
    if (!this.motion && this.gps) {
      if (Date.now() - this.lastG > 3000) this.a *= Math.exp(-dt / .5);
      else this.v = Math.max(0, this.v + this.a * dt * .5);
    }
    return { v: this.v, a: this.a };
  }
}

/* Gaspedalstellung, die zur gemessenen Beschleunigung passt */
function throttleFor(v, a, sens) {
  const need = a + CAR.drag(v);
  return need <= .03 ? 0 : lim(Math.pow(need / CAR.max(v), .62) * (.55 + sens * .9), 0, 1);
}

const STYLES = { ruhig: [.3, .75], sport: [.45, .95], rennen: [.72, .985] };

class Gearbox {
  constructor(p) { this.set(p); this.rpm = 0; }
  set(p) { this.p = p; this.g = 0; this.t = 9; this.cut = 0; }
  wheel(v, g = this.g) { return v * 3.6 / this.p.gears[g] * this.p.red; }
  step(v, thr, dt, style) {
    const p = this.p, last = p.gears.length - 1, [lo, hi] = STYLES[style] || STYLES.sport;
    this.t += dt; this.cut = Math.max(0, this.cut - dt);
    let ev = null;
    const up = p.red * (lo + (hi - lo) * thr), wr = this.wheel(v);
    if (this.g < last && wr > up && (this.t > .55 || wr > p.red)) { this.g++; ev = 'up'; }
    else if (this.g > 0) {
      const below = this.wheel(v, this.g - 1);
      // nur zurückschalten, wenn der kleinere Gang nicht sofort wieder hochschalten würde
      const down = Math.max(p.idle * 1.35, up * .62);
      if ((below < down * 1.12 && this.t > .7) || below < p.idle * 1.5) { this.g--; ev = 'down'; }
    }
    if (ev) { this.t = 0; this.cut = ev === 'up' ? .11 : 0; }
    const w = this.wheel(v);
    // Anfahren: schleifende Kupplung hält die Drehzahl über Leerlauf
    const slip = p.synth ? p.idle * .4 : p.idle + thr * p.red * .3 * lim(1 - v / 14, 0, 1);
    let target = Math.max(w, slip);
    if (p.synth) target = p.idle * .4 + w;
    target = Math.min(target, p.red * 1.01);
    this.rpm += (target - this.rpm) * (1 - Math.exp(-dt / (this.t < .3 ? .055 : .035)));
    return { rpm: this.rpm, gear: this.g + 1, ev, thr: this.cut > 0 ? 0 : (ev === 'down' || (this.t < .16 && this.g < last && thr < .1 && w > p.red * .3)) ? Math.max(thr, .35) : thr };
  }
}
if (typeof module !== 'undefined') module.exports = { V3, CAR, Estimator, Gearbox, throttleFor, STYLES };
