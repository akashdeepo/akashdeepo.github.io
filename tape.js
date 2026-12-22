/* The Tape.
   One seeded stochastic price path drawn behind the whole page.
   - Time is scroll: t = scrollY / pxPerStep, plus a slow real-time clock so it never quite stops.
   - The path is generated lazily and deterministically (seed 1729), so scrolling back rewinds it exactly.
   - The page's sections define a regime schedule: each paper switches the process (volatility level,
     roughness of log-vol, jump intensity). Regimes are a function of step index, so regeneration after
     a resize reproduces the same tape.
   - Log-volatility is a Markovian approximation of rough volatility: two Ornstein–Uhlenbeck factors,
     one slow, one fast; the "rough" regime weights the fast factor heavily.
   - Overlays draw what a given paper measures, on top of the live window. */

'use strict';

class Tape {
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.seed = 1729;
        this.S0 = 1000;
        this.baseSigma = 0.0065;

        this.pxPerStep = 2.2;          // scroll pixels per step
        this.stepsPerSec = 3.2;        // idle clock
        this.sx = 3;                   // screen px per step
        this.nowFrac = 0.78;           // where "now" sits inside the rect

        this.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        this.mobile = false;

        this.schedule = [{ start: 0, name: 'calm' }];
        this.markers = [];
        this.shocks = [];
        this.tags = {};                // overlay key → "P1"…, set by the page from DOM order
        this.drawing = null;           // overlay currently drawing, so captions can prefix its tag

        this.scrollSteps = 0;
        this.clock = 0;
        this.dockTarget = 0;
        this.dock = 0;
        this.intro = this.reduced ? 1 : 0;

        this.overlay = null;
        this.overlayP = 0;
        this.prevOverlay = null;
        this.prevP = 0;

        this.lo = 0; this.hi = 1; this.scaleInit = false;
        this.rect = { x: 0, y: 0, w: 1, h: 1 };
        this.last = performance.now();
        this.running = false;
        this.onFrame = null;

        this.reset();
        this.refreshColors();
        this.resize();
    }

    /* ── generation ── */
    static rng(a) {
        return function () {
            a |= 0; a = a + 0x6D2B79F5 | 0;
            let t = Math.imul(a ^ a >>> 15, 1 | a);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
    }
    static gauss(r) {
        const u = Math.max(r(), 1e-12), v = r();
        return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }

    // One regime per section and per paper (a paper's data-overlay key is also its regime name).
    static REGIMES = {
        calm:   { vol: 0.85, rough: 0.15, jump: 0,     size: 0 },
        cover:  { vol: 0.95, rough: 0.3,  jump: 0.016, size: 0.03 },
        tails:  { vol: 0.95, rough: 0.3,  jump: 0.012, size: 0.022 },
        heavy:  { vol: 0.95, rough: 0.3,  jump: 0.018, size: 0.028 },
        pwf:    { vol: 0.9,  rough: 0.3,  jump: 0.01,  size: 0.024 },
        memory: { vol: 1.05, rough: 0.6,  jump: 0.008, size: 0.03 },
        wf:     { vol: 1.0,  rough: 0.4,  jump: 0.004, size: 0.02 },
        rf:     { vol: 1.15, rough: 0.5,  jump: 0,     size: 0 },
        trends: { vol: 1.0,  rough: 0.45, jump: 0.006, size: 0.03 },
        impact: { vol: 0.8,  rough: 0.2,  jump: 0,     size: 0 },
        money:  { vol: 0.95, rough: 0.35, jump: 0.004, size: 0.02 },
        tree:   { vol: 0.8,  rough: 0.2,  jump: 0,     size: 0 },
        mc:     { vol: 1.0,  rough: 0.3,  jump: 0,     size: 0 },
        steady: { vol: 0.7,  rough: 0.2,  jump: 0,     size: 0, drift: 0.00025 },
        close:  { vol: 0.6,  rough: 0.1,  jump: 0,     size: 0 },
    };

    reset() {
        this.gR = Tape.rng(this.seed);
        this.uR = Tape.rng(this.seed * 7 + 13);
        this.slow = 0; this.fast = 0;
        this.cap = 4096;
        this.S = new Float64Array(this.cap);
        this.ret = new Float64Array(this.cap);
        this.sig = new Float64Array(this.cap);
        this.extra = new Float64Array(this.cap);   // cumulative shock log-level
        this.len = 0;
    }

    grow() {
        const cap = this.cap * 2;
        const g = (a) => { const n = new Float64Array(cap); n.set(a); return n; };
        this.S = g(this.S); this.ret = g(this.ret); this.sig = g(this.sig); this.extra = g(this.extra);
        this.cap = cap;
    }

    regimeAt(i) {
        const s = this.schedule;
        let r = s[0];
        for (let k = 1; k < s.length; k++) { if (s[k].start <= i) r = s[k]; else break; }
        return Tape.REGIMES[r.name] || Tape.REGIMES.calm;
    }

    ensure(n) {
        while (this.len < n) {
            if (this.len >= this.cap) this.grow();
            const i = this.len;
            const R = this.regimeAt(i);
            const e1 = Tape.gauss(this.gR), e2 = Tape.gauss(this.gR), e3 = Tape.gauss(this.gR);
            this.slow += -0.02 * this.slow + 0.055 * e2;
            this.fast += -0.55 * this.fast + 0.55 * e3;
            const lv = 0.6 * this.slow + 0.9 * R.rough * this.fast;
            const sigma = this.baseSigma * R.vol * Math.exp(lv);
            let r = (R.drift || 0) + sigma * e1;
            const u = this.uR();
            if (R.jump && u < R.jump) {
                const sign = this.uR() < 0.62 ? -1 : 1;
                r += sign * R.size * (0.6 + 0.9 * this.uR());
            }
            this.ret[i] = r;
            this.sig[i] = sigma;
            this.S[i] = i === 0 ? this.S0 : this.S[i - 1] * Math.exp(r);
            this.extra[i] = i === 0 ? 0 : this.extra[i - 1];
            this.len++;
        }
    }

    regen() {
        const keep = this.len;
        const shocks = this.shocks.slice();
        this.reset();
        this.shocks = [];
        this.ensure(keep);
        shocks.forEach(s => this.applyShock(s.i, s.kind, true));
    }

    value(i) { return this.S[i] * Math.exp(this.extra[i]); }

    /* ── shocks (the two keyboard easter eggs) ── */
    applyShock(i, kind, record = true) {
        this.ensure(i + 90);
        if (record) this.shocks.push({ i, kind });
        const r = Tape.rng(this.seed + i * 31 + (kind === 'crash' ? 1 : 2));
        if (kind === 'crash') {
            for (let k = 0; k < 40; k++) {
                const d = k < 14 ? -0.0075 : 0.0018 * (r() - 0.35);
                this.addLevel(i + k, d);
            }
        } else {
            for (let k = 0; k < 60; k++) {
                const env = Math.sin((k / 60) * Math.PI);
                this.addLevel(i + k, 0.022 * env * Tape.gauss(r));
            }
        }
    }
    addLevel(i, d) { for (let k = i; k < this.len; k++) this.extra[k] += d; }

    /* ── layout ── */
    setSchedule(list) {
        list.sort((a, b) => a.start - b.start);
        const same = JSON.stringify(list) === JSON.stringify(this.schedule);
        this.schedule = list;
        if (!same) this.regen();
    }
    setMarkers(list) { this.markers = list; }

    resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.vw = window.innerWidth; this.vh = window.innerHeight;
        this.canvas.width = Math.round(this.vw * dpr);
        this.canvas.height = Math.round(this.vh * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.mobile = this.vw <= 880;
        this.sx = this.mobile ? 2 : 3;
        this.nowFrac = this.mobile ? 0.86 : 0.78;
        this.strip = this.mobile ? 132 : 0;
        this.draw(true);
    }

    refreshColors() {
        const cs = getComputedStyle(document.documentElement);
        const g = (n) => cs.getPropertyValue(n).trim();
        this.c = { ink: g('--ink'), muted: g('--muted'), line: g('--line'), hair: g('--hair'), accent: g('--accent'), bg: g('--bg'), surface: g('--surface') };
    }

    setScroll(y) { this.scrollSteps = y / this.pxPerStep; }
    setDock(p) { this.dockTarget = Math.max(0, Math.min(1, p)); }
    setOverlay(id) {
        if (id === this.overlay) return;
        this.prevOverlay = this.overlay; this.prevP = this.overlayP;
        this.overlay = id; this.overlayP = this.reduced ? 1 : 0;
    }

    /* ── run loop ── */
    start() { if (this.running) return; this.running = true; this.last = performance.now(); requestAnimationFrame(this.tick.bind(this)); }
    stop() { this.running = false; }
    tick(now) {
        if (!this.running) return;
        const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
        if (!this.reduced) this.clock += this.stepsPerSec * dt;
        if (this.intro < 1) this.intro = Math.min(1, this.intro + dt / 1.4);
        const k = 1 - Math.pow(0.001, dt);
        this.dock += (this.dockTarget - this.dock) * k;
        if (this.overlayP < 1) this.overlayP = Math.min(1, this.overlayP + dt / 0.5);
        if (this.prevP > 0) this.prevP = Math.max(0, this.prevP - dt / 0.25);
        this.draw();
        if (this.onFrame) this.onFrame(this);
        requestAnimationFrame(this.tick.bind(this));
    }

    get t() { return this.scrollSteps + this.clock + this.W0; }
    get W0() { return this.mobile ? 320 : 420; }   // steps already on the tape at load

    /* ── geometry ── */
    computeRect() {
        const e = this.dock < 0.5 ? 4 * this.dock ** 3 : 1 - Math.pow(-2 * this.dock + 2, 3) / 2;
        const full = { x: 0, y: 0, w: this.vw, h: this.vh };
        const docked = this.mobile
            ? { x: 0, y: 0, w: this.vw, h: this.strip }
            : { x: this.vw * 0.56, y: 0, w: this.vw * 0.44, h: this.vh };
        this.rect = {
            x: full.x + (docked.x - full.x) * e,
            y: full.y + (docked.y - full.y) * e,
            w: full.w + (docked.w - full.w) * e,
            h: full.h + (docked.h - full.h) * e,
        };
        this.dockE = e;
    }

    draw(force) {
        const ctx = this.ctx, c = this.c;
        this.computeRect();
        const r = this.rect;
        const t = this.t;
        const W = Math.floor((r.w * this.nowFrac) / this.sx);
        const i1 = Math.floor(t), i0 = Math.max(0, i1 - W);
        this.ensure(i1 + 2);

        // vertical scale: follow the visible window, softly
        let lo = Infinity, hi = -Infinity;
        for (let i = i0; i <= i1; i++) { const v = this.value(i); if (v < lo) lo = v; if (v > hi) hi = v; }
        const pad = (hi - lo) * 0.22 + 1e-6;
        const tlo = lo - pad, thi = hi + pad;
        if (!this.scaleInit || force) { this.lo = tlo; this.hi = thi; this.scaleInit = true; }
        else { this.lo += (tlo - this.lo) * 0.08; this.hi += (thi - this.hi) * 0.08; }

        const padT = this.mobile && this.dockE > 0.5 ? 22 : 90 * (1 - this.dockE) + 70 * this.dockE;
        const padB = this.mobile && this.dockE > 0.5 ? 18 : 110 * (1 - this.dockE) + 60 * this.dockE;
        const g = {
            r, t, W, i0, i1,
            x: (i) => r.x + (i - (t - W)) * this.sx,
            y: (v) => r.y + padT + (this.hi - v) / (this.hi - this.lo) * (r.h - padT - padB),
            nowX: r.x + W * this.sx,
            ink: c.ink, muted: c.muted, line: c.line, hair: c.hair, accent: c.accent, bg: c.bg, surface: c.surface,
            mobile: this.mobile, dock: this.dockE,
        };
        this.g = g;

        ctx.clearRect(0, 0, this.vw, this.vh);

        // docked panel background + edge
        if (this.dockE > 0.01) {
            ctx.globalAlpha = this.dockE;
            ctx.fillStyle = c.bg; ctx.fillRect(r.x, r.y, r.w, r.h);
            ctx.strokeStyle = c.hair; ctx.lineWidth = 1;
            ctx.beginPath();
            if (this.mobile) { ctx.moveTo(r.x, r.y + r.h - 0.5); ctx.lineTo(r.x + r.w, r.y + r.h - 0.5); }
            else { ctx.moveTo(r.x + 0.5, r.y); ctx.lineTo(r.x + 0.5, r.y + r.h); }
            ctx.stroke();
            ctx.globalAlpha = 1;
        }

        ctx.save();
        ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip();

        this.drawGrid(g);
        this.drawMarkers(g);

        // overlays: outgoing then incoming
        if (this.prevOverlay && this.prevP > 0) { this.drawing = this.prevOverlay; Tape.OVERLAYS[this.prevOverlay]?.(ctx, this, g, this.prevP, true); }
        if (this.overlay && this.overlayP > 0) { this.drawing = this.overlay; Tape.OVERLAYS[this.overlay]?.(ctx, this, g, this.overlayP, false); }

        this.drawPath(g);
        this.drawNow(g);
        if (this.prevOverlay && this.prevP > 0 && Tape.FRONT[this.prevOverlay]) { this.drawing = this.prevOverlay; Tape.FRONT[this.prevOverlay](ctx, this, g, this.prevP, true); }
        if (this.overlay && this.overlayP > 0 && Tape.FRONT[this.overlay]) { this.drawing = this.overlay; Tape.FRONT[this.overlay](ctx, this, g, this.overlayP, false); }
        ctx.restore();
    }

    drawGrid(g) {
        const ctx = this.ctx, r = g.r;
        const n = g.mobile && g.dock > 0.5 ? 2 : 5;
        ctx.strokeStyle = g.hair; ctx.lineWidth = 1;
        ctx.fillStyle = g.muted; ctx.font = '11px "JetBrains Mono", monospace'; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
        const step = niceStep((this.hi - this.lo) / n);
        const start = Math.ceil(this.lo / step) * step;
        for (let v = start; v < this.hi; v += step) {
            const y = Math.round(g.y(v)) + 0.5;
            ctx.beginPath(); ctx.moveTo(r.x, y); ctx.lineTo(r.x + r.w, y); ctx.stroke();
            if (!(g.mobile && g.dock > 0.5)) ctx.fillText(v.toFixed(0), r.x + r.w - 12, y - 3);
        }
        ctx.textAlign = 'left';
    }

    drawMarkers(g) {
        const ctx = this.ctx, r = g.r;
        ctx.font = '11px "JetBrains Mono", monospace'; ctx.textBaseline = 'top';
        for (const m of this.markers) {
            if (m.step < g.i0 - 40 || m.step > g.i1 + 40) continue;
            const x = Math.round(g.x(m.step)) + 0.5;
            ctx.strokeStyle = m.paper ? g.line : g.hair; ctx.lineWidth = 1;
            ctx.setLineDash(m.paper ? [] : [2, 4]);
            ctx.beginPath(); ctx.moveTo(x, r.y + (g.mobile && g.dock > 0.5 ? 0 : 56)); ctx.lineTo(x, r.y + r.h); ctx.stroke();
            ctx.setLineDash([]);
            if (!(g.mobile && g.dock > 0.5)) {
                ctx.fillStyle = m.paper ? g.ink : g.muted;
                ctx.fillText(m.label, x + 6, r.y + (m.paper ? 74 : 58));
            }
        }
    }

    drawPath(g) {
        const ctx = this.ctx;
        const frac = this.intro;
        const iEnd = g.i0 + (g.i1 - g.i0) * frac;
        ctx.strokeStyle = g.ink; ctx.lineWidth = g.mobile ? 1.2 : 1.4; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        ctx.beginPath();
        let first = true;
        for (let i = g.i0; i <= iEnd; i++) {
            const x = g.x(i), y = g.y(this.value(i));
            if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
        }
        // fractional tail toward "now"
        if (frac >= 1) {
            const f = g.t - g.i1;
            const v = this.value(g.i1) + (this.value(g.i1 + 1) - this.value(g.i1)) * f;
            ctx.lineTo(g.nowX, g.y(v));
            this.nowV = v;
        }
        ctx.stroke();
    }

    drawNow(g) {
        if (this.intro < 1) return;
        const ctx = this.ctx, r = g.r, v = this.nowV;
        const y = g.y(v);
        ctx.strokeStyle = g.line; ctx.setLineDash([2, 3]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(g.nowX, y + 0.5); ctx.lineTo(r.x + r.w, y + 0.5); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = g.accent;
        ctx.beginPath(); ctx.arc(g.nowX, y, 3, 0, Math.PI * 2); ctx.fill();
        if (!(g.mobile && g.dock > 0.5) && g.dock > 0.05) {
            ctx.globalAlpha = g.dock;
            const label = v.toFixed(2);
            ctx.font = '11px "JetBrains Mono", monospace';
            const w = ctx.measureText(label).width + 12;
            const bx = r.x + r.w - w - 8;
            ctx.fillStyle = g.bg; ctx.fillRect(bx, y - 9, w, 18);
            ctx.strokeStyle = g.accent; ctx.strokeRect(bx + 0.5, y - 8.5, w - 1, 17);
            ctx.fillStyle = g.ink; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
            ctx.fillText(label, bx + 6, y + 0.5);
            ctx.globalAlpha = 1;
        }
    }

    /* helpers for overlays */
    caption(g, title, readout, p) {
        const ctx = this.ctx, r = g.r;
        if (!title) return;
        const tag = this.tags[this.drawing];
        const head = tag ? `${tag} · ${title}` : title;
        ctx.font = '11px "JetBrains Mono", monospace'; ctx.textAlign = 'left';
        if (g.mobile && g.dock > 0.5) {
            // docked strip: title only, on a paper chip in the bottom-left corner
            ctx.globalAlpha = p;
            const w = ctx.measureText(head).width + 12;
            ctx.fillStyle = g.bg; ctx.fillRect(r.x + 8, r.y + r.h - 24, w, 18);
            ctx.fillStyle = g.accent; ctx.textBaseline = 'middle'; ctx.fillText(head, r.x + 14, r.y + r.h - 15);
            ctx.globalAlpha = 1;
            return;
        }
        ctx.globalAlpha = p;
        ctx.textBaseline = 'top';
        const x = r.x + 20, y = r.y + 20;
        ctx.fillStyle = g.accent; ctx.fillText(head, x, y);
        ctx.fillStyle = g.muted; ctx.fillText(readout, x, y + 16);
        ctx.globalAlpha = 1;
    }
    windowStats(g) {
        let m = 0, n = 0;
        for (let i = g.i0 + 1; i <= g.i1; i++) { m += this.ret[i]; n++; }
        m /= Math.max(1, n);
        let s = 0;
        for (let i = g.i0 + 1; i <= g.i1; i++) s += (this.ret[i] - m) ** 2;
        return { mean: m, sd: Math.sqrt(s / Math.max(1, n - 1)), n };
    }
}

function niceStep(x) {
    const p = Math.pow(10, Math.floor(Math.log10(x)));
    const f = x / p;
    return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}

/* ─────────────── overlays: one per paper ───────────────
   Keyed by each paper's data-overlay (which is also its regime). Each receives (ctx, tape, g, p, leaving);
   p ∈ [0,1] is progress in, and fades out when leaving. OVERLAYS draw behind the path, FRONT in front of it.
   Every overlay depicts what its paper actually measures; captions get their "P#" prefix from tape.tags. */

const strip = (g) => g.mobile && g.dock > 0.5;                 // drawing inside the docked phone strip
const AXIS = 56;                                                // keep clear of the price labels on the right
const band = (g, H) => ({ base: g.r.y + g.r.h - (strip(g) ? 6 : 34), H: strip(g) ? 22 : H });
const seconds = (T) => (T.reduced ? 0 : performance.now() / 1000);
const MONO = '11px "JetBrains Mono", monospace';

/* Market impact game (Deep & Rachev): the two-trader equilibrium vector
   v = A⁻¹1 / 1ᵀA⁻¹1 with A = Γ + 2θI + Γ̃, Γᵢⱼ = G(|tᵢ − tⱼ|), Γ̃ its lower triangle with G(0)/2 on the
   diagonal, for G(t) = 1/(1+t) on 21 equally spaced dates in [0, 1]: the paper's Figure 1 setting.
   θ* = G(0)/4. On this grid the last buy-back disappears near 0.86 θ*, as the paper reports. */
const IMPACT = { N: 21, thetaStar: 0.25, cache: new Map() };
function impactV(theta) {
    const key = Math.round(theta * 400);
    if (IMPACT.cache.has(key)) return IMPACT.cache.get(key);
    const N = IMPACT.N, th = key / 400, G = (t) => 1 / (1 + t);
    const t = Array.from({ length: N }, (_, i) => i / (N - 1));
    const M = t.map((ti, i) => {
        const row = t.map((tj, j) => G(Math.abs(ti - tj)) + (i === j ? 2 * th + G(0) / 2 : i > j ? G(ti - tj) : 0));
        row.push(1);
        return row;
    });
    for (let c = 0; c < N; c++) {                               // Gauss–Jordan, partial pivoting
        let piv = c;
        for (let r = c + 1; r < N; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
        [M[c], M[piv]] = [M[piv], M[c]];
        for (let r = 0; r < N; r++) {
            if (r === c) continue;
            const f = M[r][c] / M[c][c];
            for (let k = c; k <= N; k++) M[r][k] -= f * M[c][k];
        }
    }
    const x = M.map((row, i) => row[N] / row[i]);
    const s = x.reduce((a, b) => a + b, 0);
    const v = x.map((e) => e / s);
    IMPACT.cache.set(key, v);
    return v;
}

/* The Memory of Money: capital chases its own track record, and its price impact erodes the edge it
   chases (edge = 1 − g·C). Memory read from a trailing window after a lag cycles at high loop gain;
   recency-weighted (exponential) memory settles. The gain here is illustrative and far above the 0.18
   the paper estimates for managed futures. Indexed by absolute tape step, so it scrolls with the path. */
const CROWD = { g: 4, L: 30, lag: 6, lam: 0.06, box: [], exp: [] };
function crowd(n) {
    const { g, L, lag, lam, box, exp } = CROWD;
    while (box.length < n) {
        const t = box.length;
        if (t < lag + L) { box.push(0.5); exp.push(0.5); continue; }
        let s = 0;
        for (let k = lag; k < lag + L; k++) s += 1 - g * box[t - k];
        box.push(Math.max(0, s / L));
        exp.push((1 - lam) * exp[t - 1] + lam * (1 - g * exp[t - 1]));
    }
}

/* Probability weighting from normal tempered-stable laws: δ(p) = w(p) − p, in percentage points, for the
   paper's three orthogonal channels. Approximate signatures after its SPY figure: scale has one crossing
   (≈7 pp), skew a hump at the median with small tail reversals (≈2 pp), tails three crossings near
   0.1 / 0.5 / 0.9 (≈3.5 pp). The greedy curve mirrors the fearful one. */
const PWF = (() => {
    const raw = {
        scale: (p) => p * (1 - p) * (1 - 2 * p),
        skew:  (p) => p * (1 - p) * (p - 0.14) * (0.86 - p),
        tails: (p) => p * (1 - p) * (p - 0.1) * (0.5 - p) * (p - 0.9),
    };
    const peak = { scale: 7.3, skew: 2, tails: 3.5 };
    const out = {};
    for (const k in raw) {
        let m = 0;
        for (let i = 0; i <= 200; i++) m = Math.max(m, Math.abs(raw[k](i / 200)));
        out[k] = (p) => (raw[k](p) / m) * peak[k];
    }
    return out;
})();

Tape.OVERLAYS = {

    // Amortized inference: 95% intervals for a 99% VaR, replicated. The bootstrap's (grey) miss the true
    // value far more often than 5%; the learned ones (accent) keep their coverage.
    cover(ctx, T, g, p) {
        const r = g.r, st = strip(g), { mean, sd } = T.windowStats(g);
        const now = T.nowV || T.value(g.i1);
        const y0 = g.y(now * Math.exp(mean - 2.326 * sd));      // the window's 99% VaR level, from "now"
        const s = st ? 4 : Math.max(6, (r.h - 160) * 0.022);   // px per unit of sampling error
        const K = st ? 12 : 20, rr = Tape.rng(2607), reach = Math.ceil(K * p);
        const span = g.nowX - r.x - 24;
        ctx.globalAlpha = p;
        ctx.strokeStyle = g.ink; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(r.x, Math.round(y0) + 0.5); ctx.lineTo(r.x + r.w, Math.round(y0) + 0.5); ctx.stroke();
        ctx.setLineDash([]);
        const bar = (x, z, half, col) => {
            const c = y0 - z * s, miss = Math.abs(z) > half;
            ctx.strokeStyle = miss ? g.muted : col; ctx.lineWidth = 2;
            ctx.beginPath(); ctx.moveTo(x, c - half * s); ctx.lineTo(x, c + half * s); ctx.stroke();
            if (miss) { ctx.fillStyle = g.ink; ctx.beginPath(); ctx.arc(x, y0, 2.4, 0, Math.PI * 2); ctx.fill(); }
        };
        for (let k = 0; k < K; k++) {
            const zb = Tape.gauss(rr) + 0.6, zn = Tape.gauss(rr);  // drawn every k so the pattern never shifts
            if (k >= reach) continue;
            const x = r.x + 12 + ((k + 0.5) * span) / K;
            bar(x - 3, zb, 1.96 * 0.7, g.line);                 // too narrow and off-centre: under-covers
            bar(x + 3, zn, 1.96, g.accent);                     // calibrated
        }
        if (!st) {
            ctx.font = MONO; ctx.textBaseline = 'bottom'; ctx.fillStyle = g.muted;
            ctx.fillText('true 99% VaR', r.x + 20, y0 - 6);
        }
        ctx.globalAlpha = 1;
        T.caption(g, 'intervals where the bootstrap fails', 'grey: bootstrap · accent: learned · ● interval missed', p);
    },

    // Tail scarcity: ±2σ band; observations beyond it are the only data the tails have
    tails(ctx, T, g, p) {
        const { mean, sd } = T.windowStats(g);
        ctx.globalAlpha = p * 0.7;
        ctx.fillStyle = g.surface;
        ctx.beginPath();
        for (let i = g.i0 + 1; i <= g.i1; i++) { const x = g.x(i), y = g.y(T.value(i - 1) * Math.exp(mean + 2 * sd)); i === g.i0 + 1 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); }
        for (let i = g.i1; i > g.i0; i--) ctx.lineTo(g.x(i), g.y(T.value(i - 1) * Math.exp(mean - 2 * sd)));
        ctx.closePath(); ctx.fill();
        ctx.globalAlpha = p;
        let n = 0;
        ctx.fillStyle = g.accent;
        for (let i = g.i0 + 1; i <= g.i1; i++) {
            if (Math.abs(T.ret[i] - mean) > 2 * sd) {
                n++;
                ctx.beginPath(); ctx.arc(g.x(i), g.y(T.value(i)), 3.4, 0, Math.PI * 2); ctx.fill();
            }
        }
        ctx.globalAlpha = 1;
        T.caption(g, 'where the tails run out of data', `outside ±2σ: ${n} of ${g.i1 - g.i0} observations`, p);
    },

    // Heavy tails: histogram of window returns against a Gaussian fit; tail excess in accent
    heavy(ctx, T, g, p) {
        if (strip(g)) { T.caption(g, 'heavy tails vs. the Gaussian', '', p); return; }
        const r = g.r, { mean, sd } = T.windowStats(g);
        const bins = 25, span = 4.5 * sd;
        const counts = new Array(bins).fill(0);
        let n = 0;
        for (let i = g.i0 + 1; i <= g.i1; i++) {
            const z = (T.ret[i] - mean) / span; const b = Math.floor((z + 0.5) * bins);
            if (b >= 0 && b < bins) { counts[b]++; n++; }
        }
        const maxC = Math.max(1, ...counts);
        const x0 = r.x + r.w - AXIS, wmax = Math.min(130, r.w * 0.24);
        const hgt = Math.min(r.h - 220, 420), yTop = r.y + (r.h - hgt) / 2, bh = hgt / bins;
        ctx.globalAlpha = p;
        for (let b = 0; b < bins; b++) {
            const w = (counts[b] / maxC) * wmax;
            const z = ((b + 0.5) / bins - 0.5) * span / sd;
            ctx.fillStyle = Math.abs(z) > 2.2 ? g.accent : g.line;
            ctx.fillRect(x0 - w, yTop + (bins - 1 - b) * bh + 1, w, bh - 2);
        }
        ctx.strokeStyle = g.ink; ctx.lineWidth = 1.2; ctx.beginPath();
        for (let b = 0; b <= bins * 4; b++) {
            const z = ((b / (bins * 4)) - 0.5) * span / sd;
            const dens = Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
            const expected = n * dens * (span / bins) / sd;
            const w = (expected / maxC) * wmax;
            const y = yTop + hgt - (b / (bins * 4)) * hgt;
            b ? ctx.lineTo(x0 - w, y) : ctx.moveTo(x0 - w, y);
        }
        ctx.stroke();
        let m4 = 0, m2 = 0;
        for (let i = g.i0 + 1; i <= g.i1; i++) { const d = T.ret[i] - mean; m2 += d * d; m4 += d ** 4; }
        const kurt = (m4 / n) / Math.pow(m2 / n, 2);
        ctx.globalAlpha = 1;
        T.caption(g, 'heavy tails vs. the Gaussian', `window returns vs. normal fit · kurtosis ${kurt.toFixed(1)}`, p);
    },

    // Volatility persistence, the published audit: a rolling estimate over a trailing window rises when a
    // turbulent stretch enters the window and falls when it leaves. It records the crisis, not a change in
    // the underlying memory.
    memory(ctx, T, g, p) {
        const r = g.r, st = strip(g), L = st ? 40 : 60, C = 22;
        let c0 = g.i0, best = -1;
        for (let i = g.i0; i + C <= g.i1; i += 2) {
            let s = 0;
            for (let k = 0; k < C; k++) s += T.sig[i + k];
            if (s > best) { best = s; c0 = i; }
        }
        const c1 = c0 + C, top = r.y + (st ? 0 : 56);
        ctx.globalAlpha = p;
        ctx.fillStyle = g.surface; ctx.fillRect(g.x(c0), top, g.x(c1) - g.x(c0), r.y + r.h - top);
        const xe = Math.round(g.x(c1 + L)) + 0.5;
        if (xe < r.x + r.w) {
            ctx.strokeStyle = g.accent; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
            ctx.beginPath(); ctx.moveTo(xe, top); ctx.lineTo(xe, r.y + r.h); ctx.stroke(); ctx.setLineDash([]);
        }
        if (!st) {
            ctx.font = MONO; ctx.textBaseline = 'top';
            ctx.fillStyle = g.muted; ctx.fillText('turbulence', g.x(c0) + 4, top + 40);
            if (xe < r.x + r.w - 90) { ctx.fillStyle = g.accent; ctx.fillText('leaves the window', xe + 5, top + 40); }
        }
        const { base, H } = band(g, 70);
        const vals = [];
        let lo = Infinity, hi = -Infinity;
        for (let i = g.i0; i <= g.i1; i++) {
            let s = 0, n = 0;
            for (let k = Math.max(0, i - L + 1); k <= i; k++) { s += T.sig[k]; n++; }
            const v = s / n; vals.push(v);
            if (v < lo) lo = v; if (v > hi) hi = v;
        }
        ctx.strokeStyle = g.accent; ctx.lineWidth = 2; ctx.beginPath();
        const reach = Math.floor(vals.length * p);
        for (let k = 0; k < reach; k++) {
            const x = g.x(g.i0 + k), y = base - ((vals[k] - lo) / (hi - lo + 1e-12)) * H;
            k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.stroke();
        if (!st) {
            const xa = g.nowX - L * T.sx, yb = base + 12;
            ctx.strokeStyle = g.ink; ctx.lineWidth = 1; ctx.beginPath();
            ctx.moveTo(xa, yb - 4); ctx.lineTo(xa, yb); ctx.lineTo(g.nowX, yb); ctx.lineTo(g.nowX, yb - 4); ctx.stroke();
            ctx.font = MONO; ctx.textBaseline = 'top'; ctx.fillStyle = g.muted; ctx.textAlign = 'right';
            ctx.fillText('trailing window', xa - 6, yb - 6); ctx.textAlign = 'left';
        }
        ctx.globalAlpha = 1;
        T.caption(g, 'rolling memory records the crisis window', 'shade: turbulence · accent: trailing-window estimate', p);
    },

    // Walk-forward validation: train / test windows marching along the tape
    wf(ctx, T, g, p) {
        const r = g.r, train = 90, test = 30, per = train + test;
        const top = r.y + (strip(g) ? 0 : 56), h = r.h - (top - r.y);
        ctx.globalAlpha = p;
        ctx.font = MONO; ctx.textBaseline = 'top';
        const start = Math.floor(g.i0 / per) * per;
        for (let s = start; s < g.i1 + per; s += per) {
            const x0 = g.x(s), x1 = g.x(s + train), x2 = g.x(s + per);
            ctx.fillStyle = g.surface; ctx.fillRect(x0, top, x1 - x0, h);
            ctx.save(); ctx.beginPath(); ctx.rect(x1, top, x2 - x1, h); ctx.clip();
            ctx.strokeStyle = g.line; ctx.lineWidth = 1;
            for (let xx = x1 - h; xx < x2; xx += 8) { ctx.beginPath(); ctx.moveTo(xx, top + h); ctx.lineTo(xx + h, top); ctx.stroke(); }
            ctx.restore();
            ctx.strokeStyle = g.accent; ctx.beginPath(); ctx.moveTo(Math.round(x1) + 0.5, top); ctx.lineTo(Math.round(x1) + 0.5, top + h); ctx.stroke();
            if (!strip(g)) {
                ctx.fillStyle = g.muted; ctx.fillText('train', x0 + 6, top + 40);
                ctx.fillStyle = g.accent; ctx.fillText('test', x1 + 6, top + 40);
            }
        }
        ctx.globalAlpha = 1;
        T.caption(g, 'walk-forward, strictly out of sample', 'train → test → roll, never look back', p);
    },

    // Random-forest signals at minute frequency: crossover trades, drawdown shaded, gain/loss ratio
    rf(ctx, T, g, p) {
        ctx.globalAlpha = p;
        let peak = -Infinity;
        ctx.fillStyle = g.surface;
        ctx.beginPath(); ctx.moveTo(g.x(g.i0), g.y(T.value(g.i0)));
        for (let i = g.i0; i <= g.i1; i++) { peak = Math.max(peak, T.value(i)); ctx.lineTo(g.x(i), g.y(peak)); }
        for (let i = g.i1; i >= g.i0; i--) ctx.lineTo(g.x(i), g.y(T.value(i)));
        ctx.closePath(); ctx.fill();
        let f = T.value(g.i0), s = f, prev = 0, up = 0, dn = 0;
        for (let i = g.i0; i <= g.i1; i++) {
            const v = T.value(i);
            f += (v - f) * 0.18; s += (v - s) * 0.05;
            const sig = Math.sign(f - s);
            if (sig !== prev && i > g.i0 + 10) {
                const x = g.x(i), y = g.y(v);
                ctx.fillStyle = sig > 0 ? g.accent : g.ink;
                ctx.beginPath();
                if (sig > 0) { ctx.moveTo(x, y + 12); ctx.lineTo(x - 4, y + 19); ctx.lineTo(x + 4, y + 19); }
                else { ctx.moveTo(x, y - 12); ctx.lineTo(x - 4, y - 19); ctx.lineTo(x + 4, y - 19); }
                ctx.closePath(); ctx.fill();
            }
            prev = sig;
            if (i > g.i0) { const rr = T.ret[i]; if (rr > 0) up += rr; else dn -= rr; }
        }
        ctx.globalAlpha = 1;
        const rach = dn > 0 ? up / dn : 0;
        T.caption(g, 'random forests at minute frequency', `▲ buy ▼ sell · shade: drawdown · gain/loss ${rach.toFixed(2)}`, p);
    },

    // Search attention leads volatility: an attention series along the floor, a warning flag when it crosses
    trends(ctx, T, g, p) {
        const r = g.r, lead = 36;
        T.ensure(g.i1 + lead + 2);
        const { base, H } = band(g, 64);
        let peak = 0; const att = [];
        for (let i = g.i0; i <= g.i1; i++) {
            let s = 0; for (let k = 0; k < 12; k++) s += T.sig[Math.min(T.len - 1, i + lead + k)];
            s /= 12; att.push(s); if (s > peak) peak = s;
        }
        const thr = peak * 0.72;
        ctx.globalAlpha = p;
        let warned = -1;
        for (let k = 0; k < att.length; k++) {
            const i = g.i0 + k, h = (att[k] / peak) * H;
            ctx.fillStyle = att[k] > thr ? g.accent : g.line;
            ctx.fillRect(g.x(i) - 1, base - h, 2, h);
            if (att[k] > thr && warned < 0) warned = i;
        }
        if (warned >= 0) {
            const x = g.x(warned) + 0.5;
            ctx.strokeStyle = g.accent; ctx.setLineDash([3, 3]);
            ctx.beginPath(); ctx.moveTo(x, r.y + 60); ctx.lineTo(x, base); ctx.stroke(); ctx.setLineDash([]);
            if (!strip(g)) {
                ctx.font = MONO; ctx.fillStyle = g.accent; ctx.textBaseline = 'top';
                ctx.fillText('▲ warning', x + 6, r.y + 62);
            }
        }
        ctx.globalAlpha = 1;
        T.caption(g, 'search attention as an early warning', 'bars: attention · flag: VIX ≥ 30 ahead', p);
    },

    // Market impact game: the two traders' equilibrium schedule on 21 dates as the transaction cost θ rises.
    // Below θ* it zig-zags (accent: buy-backs); the zig-zags shrink and are gone by θ* = G(0)/4.
    impact(ctx, T, g, p) {
        const r = g.r;
        const u = Math.min(1, (seconds(T) % 8) / 8 / 0.8);       // sweep θ up (slowly where the zig-zags are), then hold
        const m = T.reduced ? 0.5 : 1.1 * u * u;
        const v = impactV(m * IMPACT.thetaStar);
        const N = v.length, { base, H } = band(g, 96);
        const zero = base - H * 0.45, amp = Math.max(...v.map(Math.abs));
        const x0 = r.x + 16, x1 = g.nowX - 8, bw = (x1 - x0) / N;
        ctx.globalAlpha = p;
        ctx.strokeStyle = g.line; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x0, Math.round(zero) + 0.5); ctx.lineTo(x1, Math.round(zero) + 0.5); ctx.stroke();
        const reach = Math.ceil(N * p);
        for (let i = 0; i < reach; i++) {
            const h = (v[i] / amp) * H * 0.5;
            ctx.fillStyle = v[i] < 0 ? g.accent : g.ink;
            ctx.fillRect(x0 + i * bw + bw * 0.2, h > 0 ? zero - h : zero, bw * 0.6, Math.max(1, Math.abs(h)));
        }
        ctx.globalAlpha = 1;
        T.caption(g, 'a market impact game: zig-zags end at θ*', `θ = ${m.toFixed(2)} θ* · bars: equilibrium trades · accent: buy-backs`, p);
    },

    // The Memory of Money: the shaded box behind "now" is the track record capital reads, after a lag.
    // Capital that chases it cycles (accent); recency-weighted memory settles (grey).
    money(ctx, T, g, p) {
        const r = g.r, st = strip(g), { L, lag } = CROWD;
        crowd(g.i1 + 2);
        const top = r.y + (st ? 0 : 56);
        ctx.globalAlpha = p;
        const xa = g.nowX - (lag + L) * T.sx, xb = g.nowX - lag * T.sx;
        ctx.fillStyle = g.surface; ctx.fillRect(xa, top, xb - xa, r.y + r.h - top);
        ctx.strokeStyle = g.accent; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(Math.round(xb) + 0.5, top); ctx.lineTo(Math.round(xb) + 0.5, r.y + r.h); ctx.stroke();
        if (!st) {
            ctx.font = MONO; ctx.textBaseline = 'top'; ctx.fillStyle = g.muted; ctx.textAlign = 'right';
            ctx.fillText('track record · lag', xb - 4, top + 40); ctx.textAlign = 'left';
        }
        const { base, H } = band(g, 80);
        const reach = g.i0 + Math.floor((g.i1 - g.i0) * p);
        const line = (arr, col, lw) => {
            ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.beginPath();
            for (let i = g.i0; i <= reach; i++) { const x = g.x(i), y = base - Math.min(1, arr[i]) * H; i === g.i0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); }
            ctx.stroke();
        };
        line(CROWD.exp, g.muted, 1.2);
        line(CROWD.box, g.accent, 2);
        ctx.globalAlpha = 1;
        T.caption(g, 'capital that chases a trailing record', 'accent: trailing-window memory cycles · grey: recency-weighted settles', p);
    },

    // Binomial tree from "now", with a bid–ask band on every node
    tree(ctx, T, g, p) {
        const r = g.r, v = T.nowV || T.value(g.i1);
        const steps = strip(g) ? 4 : 7;
        const room = r.x + r.w - g.nowX - (strip(g) ? 12 : AXIS);
        const dx = room / steps;
        const u = 1 + 1.9 * T.sig[g.i1] * 2.2, d = 1 / u;
        const spread = 0.35 * T.sig[g.i1] * 2.2;
        const reach = Math.floor(steps * p) + 1;
        ctx.globalAlpha = p;
        ctx.strokeStyle = g.line; ctx.lineWidth = 1;
        for (let k = 0; k < Math.min(steps, reach); k++) {
            for (let j = 0; j <= k; j++) {
                const s = v * Math.pow(u, j) * Math.pow(d, k - j);
                const x = g.nowX + k * dx, y = g.y(s);
                ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + dx, g.y(s * u)); ctx.stroke();
                ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + dx, g.y(s * d)); ctx.stroke();
            }
        }
        for (let k = 0; k <= Math.min(steps, reach); k++) {
            for (let j = 0; j <= k; j++) {
                const s = v * Math.pow(u, j) * Math.pow(d, k - j);
                const x = g.nowX + k * dx;
                ctx.strokeStyle = g.accent; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.moveTo(x, g.y(s * (1 - spread))); ctx.lineTo(x, g.y(s * (1 + spread))); ctx.stroke();
            }
        }
        ctx.globalAlpha = 1;
        T.caption(g, 'binomial tree with microstructure', 'accent ticks: bid–ask spread at each node', p);
    },

    // Monte Carlo fan from "now" with an ensemble median
    mc(ctx, T, g, p) {
        const r = g.r, v = T.nowV || T.value(g.i1);
        const N = strip(g) ? 14 : 40;
        const room = r.x + r.w - g.nowX - (strip(g) ? 12 : AXIS);
        const H = Math.max(10, Math.floor(room / T.sx));
        const sd = T.sig[g.i1] * 1.4;
        const paths = [];
        for (let n = 0; n < N; n++) {
            const rr = Tape.rng(T.seed + 977 * n);
            const arr = [v];
            for (let k = 1; k <= H; k++) arr.push(arr[k - 1] * Math.exp(sd * Tape.gauss(rr)));
            paths.push(arr);
        }
        const reach = Math.max(2, Math.floor(H * p));
        ctx.globalAlpha = p * 0.55;
        ctx.strokeStyle = g.line; ctx.lineWidth = 1;
        for (const arr of paths) {
            ctx.beginPath();
            for (let k = 0; k <= reach; k++) { const x = g.nowX + k * T.sx, y = g.y(arr[k]); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
            ctx.stroke();
        }
        ctx.globalAlpha = p;
        ctx.strokeStyle = g.accent; ctx.lineWidth = 2; ctx.beginPath();
        for (let k = 0; k <= reach; k++) {
            const col = paths.map((a) => a[k]).sort((a, b) => a - b);
            const x = g.nowX + k * T.sx, y = g.y(col[Math.floor(col.length / 2)]);
            k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
        T.caption(g, 'Monte Carlo scenarios + ensemble', `${N} futures from now · accent: ensemble median`, p);
    },
};

Tape.FRONT = {

    // Probability weighting from NTS laws: an inset of δ(p) = w(p) − p, cycling through the scale, skew and
    // tail channels. Drawn in front of the path so the curve stays legible.
    pwf(ctx, T, g, p) {
        const r = g.r, st = strip(g);
        const W = st ? 120 : Math.min(210, r.w * 0.38), H = st ? r.h - 36 : 124;
        const x0 = st ? r.x + r.w * 0.5 - W / 2 : r.x + r.w - AXIS - W, y0 = st ? r.y + 8 : r.y + 104;
        const chans = ['scale', 'skew', 'tails'];
        const t = seconds(T) / 3.2, k = Math.floor(t) % 3, f = t - Math.floor(t);
        const mix = Math.max(0, Math.min(1, (f - 0.7) / 0.3)), e = mix * mix * (3 - 2 * mix);
        const a = PWF[chans[k]], b = PWF[chans[(k + 1) % 3]];
        const d = (q) => (1 - e) * a(q) + e * b(q);
        const ymid = y0 + H / 2, sc = (H / 2 - 8) / 8;          // ±8 pp fills the panel
        ctx.globalAlpha = p;
        ctx.fillStyle = g.bg; ctx.fillRect(x0, y0, W, H);
        ctx.strokeStyle = g.line; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y0 + 0.5, W - 1, H - 1);
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(x0, Math.round(ymid) + 0.5); ctx.lineTo(x0 + W, Math.round(ymid) + 0.5); ctx.stroke();
        ctx.setLineDash([]);
        const curve = (sign, col, lw) => {
            const n = 90, reach = Math.max(2, Math.floor(n * p));
            ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.beginPath();
            for (let i = 0; i <= reach; i++) {
                const q = i / n, x = x0 + 4 + q * (W - 8), y = ymid - sign * d(q) * sc;
                i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
            }
            ctx.stroke();
        };
        curve(-1, g.muted, 1);
        curve(1, g.accent, 2);
        if (!st) {
            ctx.font = MONO; ctx.textBaseline = 'top';
            ctx.fillStyle = g.muted; ctx.fillText('w(p) − p', x0 + 8, y0 + 7);
            ctx.textAlign = 'right'; ctx.fillStyle = g.ink;
            ctx.fillText(`${chans[e > 0.5 ? (k + 1) % 3 : k]} channel`, x0 + W - 8, y0 + 7);
            ctx.textAlign = 'left';
        }
        ctx.globalAlpha = 1;
        T.caption(g, 'probability weighting from NTS laws', 'three channels, ±8 pp · accent: fearful · grey: greedy', p);
    },
};

window.Tape = Tape;
