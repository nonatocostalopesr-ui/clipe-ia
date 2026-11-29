import type { ClipInfo, FilterName, Segment, Timeline } from './types';

const FILTER_CSS: Record<FilterName, string> = {
  none: 'none',
  cinema: 'contrast(1.15) saturate(0.9) brightness(0.95) sepia(0.12)',
  vivid: 'contrast(1.1) saturate(1.55)',
  cold: 'contrast(1.1) saturate(1.1) hue-rotate(-12deg) brightness(1.02)',
  warm: 'contrast(1.05) saturate(1.25) sepia(0.28)',
  bw: 'grayscale(1) contrast(1.3)',
  vintage: 'sepia(0.45) contrast(0.95) saturate(0.85) brightness(1.05)',
  neon: 'contrast(1.25) saturate(2) hue-rotate(15deg)',
  night: 'contrast(1.3) saturate(0.8) brightness(0.85) hue-rotate(-20deg)',
};

const TRANSITION_TIME = 0.35;
const POOL = 3;

const easeOut = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);

function mk(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export class Engine {
  canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  W = 540;
  H = 960;
  timeline: Timeline | null = null;
  clips: ClipInfo[] = [];
  music: HTMLAudioElement;
  hasMusic = false;
  playing = false;
  onTime?: (t: number) => void;
  onEnded?: () => void;

  private t = 0;
  private clockBase = 0; // para tocar sem música
  private musicPass = 0; // quantas vezes a música já deu a volta (vídeo maior que a música)
  private musicGain: GainNode | null = null;
  private pools: HTMLVideoElement[][] = [];
  private assign: number[] = []; // índice no pool de cada segmento
  private prepared = new WeakMap<HTMLVideoElement, number>();
  private cur = -1;
  private frame: HTMLCanvasElement;
  private fctx: CanvasRenderingContext2D;
  private tmp: HTMLCanvasElement;
  private tmp2: HTMLCanvasElement;
  private prevSnap: HTMLCanvasElement;
  private hasSnap = false;
  private small: HTMLCanvasElement;
  private vignette: HTMLCanvasElement | null = null;
  private scan: CanvasPattern | null = null;
  private raf = 0;
  private audioCtx: AudioContext | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;
  private videoGains: GainNode[] = [];
  private connected = new WeakSet<HTMLMediaElement>();
  private seed = 1;
  /** imagem exibida no lugar do vídeo (capa no início da exportação) */
  hold: HTMLCanvasElement | null = null;
  private hideOverlays = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.music = new Audio();
    this.music.preload = 'auto';
    this.frame = mk(1, 1);
    this.fctx = this.frame.getContext('2d')!;
    this.tmp = mk(1, 1);
    this.tmp2 = mk(1, 1);
    this.prevSnap = mk(1, 1);
    this.small = mk(34, 60);
    this.setSize(540, 960);
    const loop = () => {
      this.tick();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.pause();
    this.pools.flat().forEach((v) => v.removeAttribute('src'));
    void this.audioCtx?.close();
  }

  setSize(w: number, h: number) {
    this.W = w;
    this.H = h;
    for (const c of [this.canvas, this.frame, this.tmp, this.tmp2, this.prevSnap]) {
      c.width = w;
      c.height = h;
    }
    this.fctx = this.frame.getContext('2d')!;
    this.vignette = null;
    this.scan = null;
    this.hasSnap = false;
  }

  setMusic(url: string | null) {
    this.hasMusic = !!url;
    if (url) this.music.src = url;
    else this.music.removeAttribute('src');
  }

  setClips(clips: ClipInfo[]) {
    this.clips = clips;
    this.pools = clips.map((c, i) => {
      const old = this.pools[i];
      if (old && old[0].src === c.url) return old;
      return Array.from({ length: POOL }, () => {
        const v = document.createElement('video');
        v.src = c.url;
        v.preload = 'auto';
        v.playsInline = true;
        v.crossOrigin = 'anonymous';
        v.muted = true;
        this.connectVideo(v);
        return v;
      });
    });
    this.resetAssign();
  }

  setTimeline(t: Timeline | null) {
    this.timeline = t;
    this.resetAssign();
    this.applyVolumes();
    // tocando (ex.: marcando a letra): não reposiciona a música, só re-sincroniza o vídeo
    if (!this.playing) this.seek(Math.min(this.t, t?.duration ?? 0));
  }

  private resetAssign() {
    const occ = this.clips.map(() => 0);
    this.assign = (this.timeline?.segments ?? []).map((s) => (occ[s.clip] = (occ[s.clip] ?? 0) + 1) % POOL);
    this.prepared = new WeakMap();
    this.cur = -1;
    this.hasSnap = false;
  }

  get time() {
    return this.t;
  }

  // ---------- áudio ----------
  private ensureAudio() {
    if (this.audioCtx) return;
    const ac = new AudioContext();
    this.audioCtx = ac;
    this.dest = ac.createMediaStreamDestination();
    const src = ac.createMediaElementSource(this.music);
    this.musicGain = ac.createGain();
    src.connect(this.musicGain);
    this.musicGain.connect(ac.destination);
    this.musicGain.connect(this.dest);
    this.connected.add(this.music);
    this.pools.flat().forEach((v) => this.connectVideo(v));
    this.applyVolumes();
  }

  private connectVideo(v: HTMLVideoElement) {
    if (!this.audioCtx || !this.dest || this.connected.has(v)) return;
    const g = this.audioCtx.createGain();
    this.audioCtx.createMediaElementSource(v).connect(g);
    g.connect(this.audioCtx.destination);
    g.connect(this.dest);
    this.connected.add(v);
    this.videoGains.push(g);
  }

  private applyVolumes() {
    const vol = this.timeline?.originalAudio ?? 0;
    this.videoGains.forEach((g) => (g.gain.value = vol));
    this.pools.flat().forEach((v) => (v.muted = vol === 0 || !this.audioCtx));
  }

  // ---------- transporte ----------
  async play() {
    if (!this.timeline) return;
    this.ensureAudio();
    await this.audioCtx?.resume();
    if (this.t >= this.timeline.duration - 0.05) this.seek(0);
    this.playing = true;
    this.clockBase = performance.now() / 1000 - this.t;
    if (this.hasMusic && this.t < this.musicLen() - 0.05) {
      this.syncMusicPos();
      await this.music.play().catch(() => undefined);
    }
    const el = this.elFor(this.cur);
    if (el) {
      el.playbackRate = this.timeline.segments[this.cur].speed;
      void el.play().catch(() => undefined);
    }
  }

  pause() {
    this.playing = false;
    this.music.pause();
    this.pools.flat().forEach((v) => v.pause());
  }

  seek(t: number) {
    const tl = this.timeline;
    this.t = Math.max(0, Math.min(t, tl?.duration ?? 0));
    if (tl && this.hasMusic) this.syncMusicPos();
    this.clockBase = performance.now() / 1000 - this.t;
    this.cur = -1;
    this.hasSnap = false;
    if (!this.playing) this.pools.flat().forEach((v) => v.pause());
  }

  /** quanto da música entra no clipe (o resto é o final extra) */
  private musicLen() {
    const tl = this.timeline!;
    if (tl.musicEnd !== undefined) return tl.musicEnd;
    const last = tl.segments[tl.segments.length - 1];
    return last?.id.startsWith('tail-') ? last.start : tl.duration;
  }

  /** tamanho de uma volta da música (quando o vídeo é maior que ela, a música recomeça) */
  private loopLen() {
    const tl = this.timeline!;
    return tl.musicLoop && tl.musicLoop > 1 ? tl.musicLoop : Infinity;
  }

  /** posiciona a música no ponto certo do clipe (considerando as voltas) */
  private syncMusicPos() {
    const tl = this.timeline!;
    const L = this.loopLen();
    this.musicPass = Number.isFinite(L) ? Math.floor(this.t / L) : 0;
    const off = this.musicPass * (Number.isFinite(L) ? L : 0);
    this.music.currentTime = tl.musicStart + Math.max(0, this.t - off);
  }

  private segAt(t: number) {
    const segs = this.timeline!.segments;
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segs[mid].start <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private elFor(k: number): HTMLVideoElement | null {
    const s = this.timeline?.segments[k];
    if (!s) return null;
    return this.pools[s.clip]?.[this.assign[k]] ?? null;
  }

  private prepare(k: number) {
    const el = this.elFor(k);
    if (!el || el === this.elFor(this.cur) || this.prepared.get(el) === k) return;
    const s = this.timeline!.segments[k];
    el.pause();
    el.currentTime = s.srcStart;
    this.prepared.set(el, k);
  }

  // ---------- laço principal ----------
  private tick() {
    const tl = this.timeline;
    if (this.hold) {
      this.ctx.drawImage(this.hold, 0, 0, this.W, this.H);
      return;
    }
    if (!tl || !tl.segments.length) {
      this.ctx.fillStyle = '#000';
      this.ctx.fillRect(0, 0, this.W, this.H);
      return;
    }
    if (this.playing) {
      // segue o relógio da música enquanto ela toca; depois (final extra) segue o relógio do sistema
      const musicRunning = this.hasMusic && !this.music.paused && !this.music.ended;
      const L = this.loopLen();
      const off = Number.isFinite(L) ? this.musicPass * L : 0;
      if (musicRunning) {
        this.t = off + this.music.currentTime - tl.musicStart;
        this.clockBase = performance.now() / 1000 - this.t;
      } else this.t = performance.now() / 1000 - this.clockBase;
      const mEnd = this.musicLen();
      if (this.hasMusic && Number.isFinite(L) && this.t < mEnd - 0.1 && (this.music.ended || this.music.currentTime >= tl.musicStart + L - 0.02)) {
        // a música acabou mas o vídeo continua: começa outra volta
        this.musicPass++;
        this.music.currentTime = tl.musicStart;
        if (this.music.paused) void this.music.play().catch(() => undefined);
      }
      if (this.hasMusic && !this.music.paused && this.t >= mEnd) this.music.pause();
      if (this.musicGain) {
        // some a música suavemente quando ela é cortada no meio
        const fade = tl.musicFade ? Math.max(0, Math.min(1, (mEnd - this.t) / 2.5)) : 1;
        this.musicGain.gain.value = fade;
      }
      if (this.t >= tl.duration) {
        this.t = tl.duration;
        this.pause();
        this.onEnded?.();
      }
    }
    this.onTime?.(this.t);

    const k = this.segAt(Math.min(this.t, tl.duration - 0.001));
    const seg = tl.segments[k];
    if (k !== this.cur) {
      const prevEl = this.elFor(this.cur);
      if (this.cur >= 0 && this.playing) {
        // guarda o último quadro para a transição
        this.prevSnap.getContext('2d')!.drawImage(this.frame, 0, 0);
        this.hasSnap = true;
      }
      const el = this.elFor(k);
      if (prevEl && prevEl !== el) prevEl.pause();
      if (el) {
        const expected = seg.srcStart + (this.t - seg.start) * seg.speed;
        if (Math.abs(el.currentTime - expected) > 0.08) el.currentTime = expected;
        el.playbackRate = Math.max(0.0625, seg.speed);
        if (this.playing) void el.play().catch(() => undefined);
        this.prepared.delete(el);
      }
      this.cur = k;
      this.prepare(k + 1);
      this.prepare(k + 2);
    }

    const el = this.elFor(k);
    const lt = this.t - seg.start;
    if (el) {
      const freezeAt = seg.duration * 0.6;
      const frozen = seg.effects.includes('freeze') && lt > freezeAt;
      const expected = seg.srcStart + (frozen ? freezeAt : lt) * seg.speed;
      if (this.playing && !frozen) {
        if (el.paused) void el.play().catch(() => undefined);
        if (Math.abs(el.currentTime - expected) > 0.3 && !el.seeking) el.currentTime = expected;
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - expected) > 0.04 && !el.seeking) el.currentTime = expected;
      }
    }
    this.draw(seg, k, el, lt);
  }

  // ---------- desenho ----------
  private beatPulse(t: number) {
    const beats = this.timeline!.beats;
    let lo = 0;
    let hi = beats.length - 1;
    if (!beats.length || t < beats[0]) return 0;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (beats[mid] <= t) lo = mid;
      else hi = mid - 1;
    }
    return Math.exp(-(t - beats[lo]) * 9);
  }

  private rand() {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  private draw(seg: Segment, k: number, el: HTMLVideoElement | null, lt: number) {
    const tl = this.timeline!;
    const { W, H } = this;
    const I = tl.intensity;
    const pulse = this.beatPulse(this.t);
    const fx = seg.effects;
    const bfx = tl.beatEffects;
    const f = this.fctx;

    // 1) quadro do vídeo com enquadramento, zoom, tremida e filtro
    if (el && el.readyState >= 2 && el.videoWidth) {
      const vw = el.videoWidth;
      const vh = el.videoHeight;
      f.setTransform(1, 0, 0, 1, 0, 0);
      f.globalAlpha = 1;
      f.globalCompositeOperation = 'source-over';
      f.filter = 'none';
      f.fillStyle = '#000';
      f.fillRect(0, 0, W, H);
      const vertical = vh >= vw;
      let filter = FILTER_CSS[tl.filter];
      if (fx.includes('bw')) filter = (filter === 'none' ? '' : filter + ' ') + 'grayscale(1) contrast(1.2)';
      if (fx.includes('blur')) filter = (filter === 'none' ? '' : filter + ' ') + `blur(${(1 + 3 * I).toFixed(1)}px)`;

      if (tl.fit === 'blur' && !vertical) {
        const s = this.small.getContext('2d')!;
        const sc = Math.max(this.small.width / vw, this.small.height / vh);
        s.drawImage(el, (this.small.width - vw * sc) / 2, (this.small.height - vh * sc) / 2, vw * sc, vh * sc);
        f.filter = 'brightness(0.55) saturate(1.2) blur(6px)';
        f.drawImage(this.small, -20, -20, W + 40, H + 40);
      }
      f.filter = filter;
      const fit = tl.fit === 'cover' || (tl.fit === 'blur' && vertical) ? Math.max(W / vw, H / vh) : Math.min(W / vw, H / vh);
      let zoom = 1;
      if (fx.includes('kenburns')) zoom *= 1 + 0.14 * (lt / seg.duration);
      if (fx.includes('zoom')) zoom *= 1 + 0.12 * I * pulse;
      if (bfx.includes('zoom')) zoom *= 1 + 0.07 * I * pulse;
      let dx = 0;
      let dy = 0;
      const shake = (fx.includes('shake') ? 0.4 + 0.6 * pulse : 0) + (bfx.includes('shake') ? pulse * 0.7 : 0);
      if (shake > 0.01) {
        const amp = W * 0.035 * I * shake;
        dx = (this.rand() - 0.5) * 2 * amp;
        dy = (this.rand() - 0.5) * 2 * amp;
        zoom *= 1 + 0.04 * shake;
      }
      const sw = vw * fit * zoom;
      const sh = vh * fit * zoom;
      f.save();
      f.translate(W / 2 + dx, H / 2 + dy);
      if (fx.includes('mirror')) f.scale(-1, 1);
      f.drawImage(el, -sw / 2, -sh / 2, sw, sh);
      f.restore();
      f.filter = 'none';

      // 2) efeitos de pós-processamento
      const rgbAmt = ((fx.includes('rgb') ? 0.5 + 0.5 * pulse : 0) + (bfx.includes('rgb') ? pulse : 0)) * I * W * 0.018;
      if (rgbAmt > 0.6) this.rgbSplit(rgbAmt);
      if (fx.includes('glitch') && (pulse > 0.35 || this.rand() < 0.12)) this.glitch(0.5 + I);
      if (fx.includes('vhs')) this.vhs(I);
      if (fx.includes('strobe') && Math.floor(lt * 10) % 2 === 0) {
        f.fillStyle = `rgba(0,0,0,${0.55 * I})`;
        f.fillRect(0, 0, W, H);
      }
    }

    // 3) composição final com transição
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    c.filter = 'none';
    c.fillStyle = '#000';
    c.fillRect(0, 0, W, H);
    const p = seg.transition !== 'cut' && this.hasSnap && lt < TRANSITION_TIME ? easeOut(lt / TRANSITION_TIME) : 1;
    if (p < 1) this.transition(seg.transition, p);
    else c.drawImage(this.frame, 0, 0);

    // 4) sobreposições
    if (fx.includes('flash') || bfx.includes('flash')) {
      const a = (fx.includes('flash') ? 0.7 : 0.4) * I * pulse * pulse;
      if (a > 0.01) {
        c.fillStyle = `rgba(255,255,255,${a})`;
        c.fillRect(0, 0, W, H);
      }
    }
    if (p < 1 && seg.transition === 'flash') {
      c.fillStyle = `rgba(255,255,255,${1 - p})`;
      c.fillRect(0, 0, W, H);
    }
    if (tl.filter !== 'none') c.drawImage(this.getVignette(), 0, 0);
    // escurece no fim do clipe
    const left = tl.duration - this.t;
    if (left < 1.5) {
      c.fillStyle = `rgba(0,0,0,${Math.min(1, 1 - left / 1.5)})`;
      c.fillRect(0, 0, W, H);
    }
    if (this.hideOverlays) return;
    if (seg.replay) this.replayBadge(seg, lt);
    this.drawTexts();
    void k;
  }

  private transition(kind: Segment['transition'], p: number) {
    const c = this.ctx;
    const { W, H } = this;
    const snap = this.prevSnap;
    switch (kind) {
      case 'fade':
      case 'flash':
        c.drawImage(this.frame, 0, 0);
        c.globalAlpha = 1 - p;
        c.drawImage(snap, 0, 0);
        c.globalAlpha = 1;
        break;
      case 'zoom': {
        const s1 = 1 + p * 0.9;
        c.save();
        c.translate(W / 2, H / 2);
        c.scale(s1, s1);
        c.drawImage(snap, -W / 2, -H / 2);
        c.restore();
        const s2 = 1.5 - 0.5 * p;
        c.save();
        c.globalAlpha = p;
        c.translate(W / 2, H / 2);
        c.scale(s2, s2);
        c.drawImage(this.frame, -W / 2, -H / 2);
        c.restore();
        break;
      }
      case 'whip':
        c.filter = `blur(${Math.round((1 - p) * 14)}px)`;
        c.drawImage(snap, -p * W, 0);
        c.drawImage(this.frame, W * (1 - p), 0);
        c.filter = 'none';
        break;
      case 'slide':
        c.drawImage(snap, 0, -p * H);
        c.drawImage(this.frame, 0, H * (1 - p));
        break;
      case 'spin': {
        c.drawImage(snap, 0, 0);
        c.save();
        c.globalAlpha = p;
        c.translate(W / 2, H / 2);
        c.rotate((1 - p) * Math.PI * 0.5);
        const s = 0.6 + 0.4 * p;
        c.scale(s, s);
        c.drawImage(this.frame, -W / 2, -H / 2);
        c.restore();
        break;
      }
      case 'glitch': {
        c.drawImage(p < 0.5 ? snap : this.frame, 0, 0);
        const n = 10;
        for (let i = 0; i < n; i++) {
          const y = this.rand() * H;
          const h = 6 + this.rand() * H * 0.08;
          const off = (this.rand() - 0.5) * W * 0.3 * (1 - p);
          c.drawImage(this.rand() < 0.5 ? snap : this.frame, 0, y, W, h, off, y, W, h);
        }
        break;
      }
      default:
        c.drawImage(this.frame, 0, 0);
    }
  }

  private rgbSplit(a: number) {
    const { W, H } = this;
    const t = this.tmp.getContext('2d')!;
    t.globalCompositeOperation = 'source-over';
    t.drawImage(this.frame, 0, 0);
    const f = this.fctx;
    f.fillStyle = '#000';
    f.fillRect(0, 0, W, H);
    f.globalCompositeOperation = 'lighter';
    const t2 = this.tmp2.getContext('2d')!;
    const chans: [string, number][] = [
      ['#f00', -a],
      ['#0f0', 0],
      ['#00f', a],
    ];
    for (const [col, off] of chans) {
      t2.globalCompositeOperation = 'source-over';
      t2.clearRect(0, 0, W, H);
      t2.drawImage(this.tmp, off, 0);
      t2.globalCompositeOperation = 'multiply';
      t2.fillStyle = col;
      t2.fillRect(0, 0, W, H);
      f.drawImage(this.tmp2, 0, 0);
    }
    f.globalCompositeOperation = 'source-over';
  }

  private glitch(strength: number) {
    const { W, H } = this;
    const t = this.tmp.getContext('2d')!;
    t.globalCompositeOperation = 'source-over';
    t.drawImage(this.frame, 0, 0);
    const f = this.fctx;
    const n = 4 + Math.floor(this.rand() * 8);
    for (let i = 0; i < n; i++) {
      const y = this.rand() * H;
      const h = 4 + this.rand() * H * 0.06;
      const off = (this.rand() - 0.5) * W * 0.12 * strength;
      f.drawImage(this.tmp, 0, y, W, h, off, y, W, h);
    }
    if (this.rand() < 0.3) {
      f.fillStyle = `rgba(${this.rand() < 0.5 ? '255,0,80' : '0,255,220'},0.12)`;
      f.fillRect(0, this.rand() * H, W, 10 + this.rand() * 40);
    }
  }

  private vhs(I: number) {
    const { W, H } = this;
    const f = this.fctx;
    if (!this.scan) {
      const p = mk(4, 4);
      const pc = p.getContext('2d')!;
      pc.fillStyle = 'rgba(0,0,0,0.35)';
      pc.fillRect(0, 0, 4, 2);
      this.scan = f.createPattern(p, 'repeat');
    }
    f.fillStyle = this.scan!;
    f.globalAlpha = 0.5 + 0.5 * I;
    f.fillRect(0, 0, W, H);
    f.globalAlpha = 0.06 * I;
    for (let i = 0; i < 60; i++) {
      f.fillStyle = this.rand() < 0.5 ? '#fff' : '#000';
      f.fillRect(this.rand() * W, this.rand() * H, 2 + this.rand() * 30, 1 + this.rand() * 2);
    }
    f.globalAlpha = 1;
    // faixa de rastreamento
    const y = ((this.t * 0.35) % 1) * H;
    f.fillStyle = 'rgba(255,255,255,0.06)';
    f.fillRect(0, y, W, H * 0.03);
    // data no canto
    f.font = `bold ${Math.round(W * 0.045)}px monospace`;
    f.fillStyle = 'rgba(255,255,255,0.85)';
    f.fillText('▶ PLAY', W * 0.06, H * 0.08);
  }

  private getVignette() {
    if (this.vignette) return this.vignette;
    const { W, H } = this;
    const v = mk(W, H);
    const c = v.getContext('2d')!;
    const g = c.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.7);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.55)');
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
    this.vignette = v;
    return v;
  }

  private replayBadge(seg: Segment, lt: number) {
    const c = this.ctx;
    const { W, H } = this;
    const s = W / 540;
    c.save();
    c.font = `900 ${Math.round(30 * s)}px system-ui, sans-serif`;
    const label = 'REPLAY';
    const tw = c.measureText(label).width;
    const x = 28 * s;
    const y = 70 * s;
    c.fillStyle = 'rgba(0,0,0,0.55)';
    c.beginPath();
    c.roundRect(x, y - 34 * s, tw + 76 * s, 48 * s, 10 * s);
    c.fill();
    if (Math.floor(lt * 2.5) % 2 === 0) {
      c.fillStyle = '#ff2d55';
      c.beginPath();
      c.arc(x + 24 * s, y - 10 * s, 9 * s, 0, Math.PI * 2);
      c.fill();
    }
    c.fillStyle = '#fff';
    c.fillText(label, x + 44 * s, y);
    c.font = `700 ${Math.round(20 * s)}px system-ui, sans-serif`;
    c.fillStyle = '#ffd60a';
    c.fillText(`${seg.speed}x`, x, y + 40 * s);
    // barras de cinema
    c.fillStyle = '#000';
    const bar = H * 0.06 * easeOut(lt / 0.3);
    c.fillRect(0, 0, W, bar * 0.4);
    c.fillRect(0, H - bar, W, bar);
    c.restore();
  }

  private drawTexts() {
    const tl = this.timeline!;
    const c = this.ctx;
    const { W, H } = this;
    const s = W / 540;
    const card = tl.texts.filter((tx) => tx.style === 'endcard' && this.t >= tx.start && this.t <= tx.start + tx.duration);
    if (card.length) this.drawEndCard(card.map((x) => x.text), this.t - card[0].start);
    for (const tx of tl.texts) {
      if (tx.style === 'endcard') continue;
      const lt = this.t - tx.start;
      if (lt < 0 || lt > tx.duration) continue;
      const fadeOut = Math.min(1, (tx.duration - lt) / 0.25);
      const pop = easeOut(lt / 0.35);
      c.save();
      c.globalAlpha = Math.max(0, fadeOut);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      if (tx.style === 'lyric') {
        c.restore();
        this.drawLyric(tx.text, lt, tx.duration, fadeOut);
        continue;
      }
      if (tx.style === 'title') {
        const size = 64 * s;
        c.font = `900 ${size}px system-ui, sans-serif`;
        const lines = wrap(c, tx.text.toUpperCase(), W * 0.86);
        c.translate(W / 2, H * 0.42);
        c.scale(0.6 + 0.4 * pop, 0.6 + 0.4 * pop);
        lines.forEach((ln, i) => {
          const y = (i - (lines.length - 1) / 2) * size * 1.05;
          c.lineWidth = 10 * s;
          c.strokeStyle = '#000';
          c.strokeText(ln, 0, y);
          c.fillStyle = '#fff';
          c.fillText(ln, 0, y);
          c.fillStyle = 'rgba(255,61,110,0.9)';
          c.fillText(ln, 3 * s, y + 3 * s);
          c.fillStyle = '#fff';
          c.fillText(ln, 0, y);
        });
      } else if (tx.style === 'caption') {
        const size = 38 * s;
        c.font = `800 ${size}px system-ui, sans-serif`;
        const lines = wrap(c, tx.text, W * 0.86);
        lines.forEach((ln, i) => {
          const y = H * 0.78 + i * size * 1.15 + (1 - pop) * 30 * s;
          c.lineWidth = 7 * s;
          c.strokeStyle = '#000';
          c.strokeText(ln, W / 2, y);
          c.fillStyle = '#ffd60a';
          c.fillText(ln, W / 2, y);
        });
      } else {
        const size = 26 * s;
        c.font = `800 ${size}px system-ui, sans-serif`;
        const tw = c.measureText(tx.text).width + 40 * s;
        const y = H * 0.16;
        c.fillStyle = '#ff3d6e';
        c.beginPath();
        c.roundRect(W / 2 - (tw * pop) / 2, y - 26 * s, tw * pop, 52 * s, 26 * s);
        c.fill();
        if (pop > 0.8) {
          c.fillStyle = '#fff';
          c.fillText(tx.text, W / 2, y + 1);
        }
      }
      c.restore();
    }
  }

  /** Captura um quadro limpo (sem textos) do clipe no tempo t, no tamanho pedido. */
  async captureFrame(t: number, w: number, h: number): Promise<HTMLCanvasElement> {
    const tl = this.timeline;
    const out = mk(w, h);
    if (!tl) return out;
    this.pause();
    const oldT = this.t;
    const oldW = this.W;
    const oldH = this.H;
    this.setSize(w, h);
    this.hideOverlays = true;
    this.seek(t);
    const k = this.segAt(Math.min(t, tl.duration - 0.001));
    const start = performance.now();
    await new Promise<void>((resolve) => {
      const check = () => {
        const el = this.elFor(k);
        const seg = tl.segments[k];
        const expected = seg.srcStart + (t - seg.start) * seg.speed;
        const ok = !el || (el.readyState >= 2 && !el.seeking && Math.abs(el.currentTime - expected) < 0.1);
        if ((ok && performance.now() - start > 150) || performance.now() - start > 2500) resolve();
        else requestAnimationFrame(check);
      };
      check();
    });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    out.getContext('2d')!.drawImage(this.canvas, 0, 0);
    this.hideOverlays = false;
    this.setSize(oldW, oldH);
    this.seek(oldT);
    return out;
  }

  /** Letra estilo karaokê: as palavras acendem conforme o tempo da linha. */
  private drawLyric(text: string, lt: number, dur: number, alpha: number) {
    const c = this.ctx;
    const { W, H } = this;
    const s = W / 540;
    const size = 40 * s;
    c.save();
    c.globalAlpha = Math.max(0, Math.min(1, alpha, lt / 0.15));
    c.font = `900 ${size}px system-ui, sans-serif`;
    c.textBaseline = 'middle';
    c.textAlign = 'left';
    const lines = wrap(c, text, W * 0.84);
    const words = text.split(/\s+/).filter(Boolean);
    const sing = Math.max(0.5, dur * 0.8); // tempo para acender todas as palavras
    const lit = (lt / sing) * words.length;
    const bounce = 1 + 0.06 * this.beatPulse(this.t);
    let wi = 0;
    const lh = size * 1.2;
    const baseY = H * 0.74 - ((lines.length - 1) * lh) / 2;
    lines.forEach((ln, li) => {
      const y = baseY + li * lh;
      const lw = c.measureText(ln).width;
      let x = W / 2 - lw / 2;
      for (const w of ln.split(' ')) {
        const ww = c.measureText(w).width;
        const on = wi < lit;
        const now = wi < lit && wi + 1 >= lit;
        c.save();
        c.translate(x + ww / 2, y);
        const sc = now ? bounce * 1.08 : 1;
        c.scale(sc, sc);
        c.lineWidth = 9 * s;
        c.lineJoin = 'round';
        c.strokeStyle = '#000';
        c.strokeText(w, -ww / 2, 0);
        c.fillStyle = on ? '#ffd60a' : '#fff';
        if (on) {
          c.shadowColor = '#ff3d6e';
          c.shadowBlur = 14 * s;
        }
        c.fillText(w, -ww / 2, 0);
        c.restore();
        x += ww + c.measureText(' ').width;
        wi++;
      }
    });
    c.restore();
  }

  /** Tela final com as informações comerciais (textos entre aspas). */
  private drawEndCard(lines: string[], lt: number) {
    const c = this.ctx;
    const { W, H } = this;
    const s = W / 540;
    const a = easeOut(lt / 0.5);
    c.save();
    c.globalAlpha = a;
    c.fillStyle = 'rgba(0,0,0,0.62)';
    c.fillRect(0, 0, W, H);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const blocks: { text: string; size: number; color: string }[] = [];
    lines.forEach((ln, i) => {
      const size = (i === 0 ? 54 : 36) * s;
      c.font = `${i === 0 ? 900 : 800} ${size}px system-ui, sans-serif`;
      wrap(c, i === 0 ? ln.toUpperCase() : ln, W * 0.84).forEach((w) => blocks.push({ text: w, size, color: i === 0 ? '#fff' : '#ffd60a' }));
    });
    const gap = 14 * s;
    const total = blocks.reduce((t, b) => t + b.size * 1.15 + gap, 0);
    let y = H / 2 - total / 2 + (1 - a) * 40 * s;
    // faixa de destaque atrás do nome
    c.fillStyle = '#ff3d6e';
    c.fillRect(W * 0.08, y - 10 * s, W * 0.84 * a, 6 * s);
    for (const b of blocks) {
      c.font = `${b.color === '#fff' ? 900 : 800} ${b.size}px system-ui, sans-serif`;
      const yy = y + (b.size * 1.15) / 2;
      c.lineWidth = 8 * s;
      c.strokeStyle = '#000';
      c.strokeText(b.text, W / 2, yy);
      c.fillStyle = b.color;
      c.fillText(b.text, W / 2, yy);
      y += b.size * 1.15 + gap;
    }
    c.restore();
  }

  // ---------- exportação ----------
  async exportVideo(opts: {
    width: number;
    height: number;
    fps: number;
    onProgress: (p: number) => void;
    signal?: { cancel: boolean };
    cover?: HTMLCanvasElement | null;
    coverSeconds?: number;
  }) {
    const tl = this.timeline;
    if (!tl) throw new Error('Nada para exportar');
    this.pause();
    this.ensureAudio();
    await this.audioCtx!.resume();
    const oldW = this.W;
    const oldH = this.H;
    this.setSize(opts.width, opts.height);
    this.seek(0);
    // espera o primeiro trecho carregar
    await new Promise((r) => setTimeout(r, 600));

    const types = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    const mime = types.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
    const stream = new MediaStream([...this.canvas.captureStream(opts.fps).getVideoTracks(), ...this.dest!.stream.getAudioTracks()]);
    const rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: opts.width >= 1080 ? 12_000_000 : 6_000_000, audioBitsPerSecond: 192_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<void>((r) => (rec.onstop = () => r()));

    const prevEnded = this.onEnded;
    const prevTime = this.onTime;
    const finished = new Promise<void>((r) => {
      this.onEnded = () => r();
    });
    this.onTime = (t) => {
      prevTime?.(t);
      opts.onProgress(t / tl.duration);
      if (opts.signal?.cancel && this.playing) {
        this.pause();
        this.onEnded?.();
      }
    };
    rec.start(500);
    if (opts.cover) {
      // capa no início: as redes usam o primeiro quadro como prévia
      this.hold = opts.cover;
      await new Promise((r) => setTimeout(r, (opts.coverSeconds ?? 0.5) * 1000));
      this.hold = null;
    }
    await this.play();
    await finished;
    await new Promise((r) => setTimeout(r, 250));
    rec.stop();
    await done;
    this.onEnded = prevEnded;
    this.onTime = prevTime;
    this.setSize(oldW, oldH);
    this.seek(0);
    if (opts.signal?.cancel) return null;
    const type = mime.split(';')[0] || 'video/webm';
    return { blob: new Blob(chunks, { type }), ext: type.includes('mp4') ? 'mp4' : 'webm' };
  }
}

function wrap(c: CanvasRenderingContext2D, text: string, max: number) {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (c.measureText(test).width > max && line) {
      lines.push(line);
      line = w;
    } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}
