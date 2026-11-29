import type { AudioAnalysis, ClipInfo, EditRecipe, EffectName, Segment, Timeline, TransitionName } from './types';
import { motionBetween, viewBetween } from './video';

function rng(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Monta a linha do tempo: corta no ritmo da música, escolhe os trechos dos vídeos,
 * aplica câmera lenta/acelerado, insere replays e sorteia efeitos e transições.
 */
export function buildTimeline(recipe: EditRecipe, audio: AudioAnalysis | null, clips: ClipInfo[]): Timeline {
  const rand = rng(recipe.seed);
  const choice = <T,>(arr: T[]): T => arr[Math.floor(rand() * arr.length)];

  // ---- trecho da música e batidas ----
  const totalFootage = clips.reduce((s, c) => s + c.duration, 0);
  const songDur = audio?.duration ?? (recipe.duration || totalFootage || 30);
  const musicStart = Math.min(recipe.musicStart, Math.max(0, songDur - 2));
  const end = recipe.duration ? Math.min(songDur, musicStart + recipe.duration) : songDur;
  const musicLen = Math.max(1, end - musicStart);
  const tail = Math.max(0, recipe.tail ?? 3);
  const duration = musicLen;

  let beats: number[];
  let energy: number[];
  if (audio && audio.beats.length > 4) {
    beats = [];
    energy = [];
    audio.beats.forEach((b, i) => {
      if (b >= musicStart && b < end) {
        beats.push(b - musicStart);
        energy.push(audio.beatEnergy[i] ?? 0.5);
      }
    });
  } else {
    beats = [];
    energy = [];
    for (let t = 0; t < duration; t += 0.5) {
      beats.push(t);
      energy.push(0.5);
    }
  }
  if (beats.length < 2) {
    beats = [0, duration / 2];
    energy = [0.5, 0.5];
  }
  const period = (beats[beats.length - 1] - beats[0]) / Math.max(1, beats.length - 1);
  const timeAt = (pos: number) => {
    const i = Math.floor(pos);
    if (i >= beats.length - 1) return beats[beats.length - 1] + (pos - (beats.length - 1)) * period;
    return beats[i] + (pos - i) * (beats[i + 1] - beats[i]);
  };

  // ---- planos longos: janelas reservadas, começando no início de um compasso ----
  const L = Math.max(4, recipe.longTakeBeats || 16);
  const longStarts: number[] = [];
  const K = clips.length ? Math.min(recipe.longTakes || 0, Math.floor(beats.length / (L * 2))) : 0;
  for (let k = 0; k < K; k++) {
    const p = Math.round((((k + 0.5) / K) * beats.length - L / 2) / 4) * 4;
    const s = Math.max(4, Math.min(beats.length - L - 2, p));
    if (s >= 4 && longStarts.every((x) => Math.abs(x - s) >= L + 4)) longStarts.push(s);
  }
  const longTimes = new Set<number>();

  // ---- pontos de corte ----
  const cuts: number[] = [0];
  let pos = 0;
  if (beats[0] > 0.25) cuts.push(beats[0]);
  while (true) {
    const e = energy[Math.min(energy.length - 1, Math.floor(pos))] ?? 0.5;
    const step = e > 0.65 ? recipe.dropCutEveryBeats : recipe.cutEveryBeats;
    let next = pos + Math.max(0.5, step);
    const ls = longStarts.find((s) => s > pos && s <= next);
    if (ls !== undefined) {
      // corta exatamente no início do plano longo e só volta a cortar no fim dele
      const t0 = timeAt(ls);
      if (t0 - cuts[cuts.length - 1] >= 0.22) cuts.push(t0);
      else cuts[cuts.length - 1] = t0;
      longTimes.add(cuts[cuts.length - 1]);
      next = ls + L;
      if (timeAt(next) >= duration - 0.2) break;
      cuts.push(timeAt(next));
      pos = next;
      continue;
    }
    pos = next;
    const t = timeAt(pos);
    if (t >= duration - 0.2) break;
    if (t - cuts[cuts.length - 1] >= 0.22) cuts.push(t);
  }
  cuts.push(duration);

  type Slot = { start: number; duration: number; energy: number; replay: boolean; long?: boolean };
  let slots: Slot[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const s = cuts[i];
    const bi = beats.findIndex((b) => b >= s);
    slots.push({ start: s, duration: cuts[i + 1] - s, energy: energy[bi] ?? 0.5, replay: false, long: longTimes.has(s) });
  }

  // ---- modo sem cortes: o vídeo corre direto; só corta para os replays (no início de um compasso) ----
  if (recipe.noCuts && clips.length) {
    slots = [];
    const R = Math.max(0, recipe.replays);
    let prev = 0;
    let lastP = 0;
    for (let k = 1; k <= R; k++) {
      const p = Math.round((k * beats.length) / (R + 1) / 4) * 4;
      if (p < 4 || p <= lastP + 4 || p + 4 >= beats.length) continue;
      const t0 = beats[p];
      const t1 = Math.max(t0 + 1.6, beats[p + 4]);
      if (t1 >= duration - 0.5 || t0 - prev < 1) continue;
      slots.push({ start: prev, duration: t0 - prev, energy: 0.5, replay: false });
      slots.push({ start: t0, duration: t1 - t0, energy: 1, replay: true });
      prev = t1;
      lastP = p + 4;
    }
    slots.push({ start: prev, duration: duration - prev, energy: 0.5, replay: false });
  }

  // ---- posições dos replays (espalhados, preferindo trechos fortes) ----
  if (!recipe.noCuts && recipe.replays > 0 && slots.length > 4 && clips.length) {
    const n = Math.min(recipe.replays, Math.floor(slots.length / 4));
    const chosen: number[] = [];
    for (let k = 0; k < n; k++) {
      const a = Math.floor(((k + 0.5) / (n + 0.5)) * slots.length);
      const b = Math.min(slots.length - 1, Math.floor(((k + 1) / (n + 0.5)) * slots.length));
      let best = Math.max(2, a);
      for (let i = Math.max(2, a); i <= b; i++) if (!slots[i].long && !slots[i - 1]?.long && (slots[best].long || slots[i].energy > slots[best].energy)) best = i;
      if (slots[best].long || slots[best - 1]?.long) continue;
      if (!chosen.includes(best) && best < slots.length) chosen.push(best);
    }
    // junta slots seguintes para o replay durar ~1,5 a 3 s
    const merged: Slot[] = [];
    for (let i = 0; i < slots.length; i++) {
      if (chosen.includes(i)) {
        const r = { ...slots[i], replay: true };
        while (r.duration < 1.6 && i + 1 < slots.length && !chosen.includes(i + 1) && !slots[i + 1].long && r.duration + slots[i + 1].duration <= 3.2) {
          i++;
          r.duration += slots[i].duration;
        }
        merged.push(r);
      } else merged.push(slots[i]);
    }
    slots = merged;
  }

  // ---- escolha do conteúdo ----
  const segments: Segment[] = [];
  const usable = clips.map((c, i) => ({ c, i })).filter((x) => x.c.duration > 0.3);
  const used: [number, number, number][] = []; // clip, a, b
  const overlaps = (ci: number, a: number, b: number) => used.some(([c, x, y]) => c === ci && a < y - 0.05 && b > x + 0.05);
  const avoid = recipe.avoidDash !== false;

  // penaliza trechos em que a câmera está virada pro painel (não dá pra ver a pista)
  const dashPenalty = (c: ClipInfo, s: number, l: number) => {
    if (!avoid) return 0;
    const v = viewBetween(c, s, s + l);
    return (1 - v.mean) * 3 + (v.min < 0.35 ? 2 : 0);
  };

  // ---- trechos aproveitáveis (pista visível) de cada vídeo, em ordem ----
  type Run = { clip: number; a: number; b: number };
  const runsOf = (ci: number): Run[] => {
    const c = clips[ci];
    const out: Run[] = [];
    if (avoid && c.view?.length) {
      let a = -1;
      c.view.forEach((v, k) => {
        const good = v >= 0.5;
        // margem de meia amostra para não encostar no trecho de painel
        if (good && a < 0) a = k === 0 ? 0 : (k + 0.5) * c.motionStep;
        if (!good && a >= 0) {
          out.push({ clip: ci, a, b: (k - 0.5) * c.motionStep });
          a = -1;
        }
      });
      if (a >= 0) out.push({ clip: ci, a, b: c.duration });
    }
    const real = out.filter((r) => r.b - r.a >= 0.4);
    return real.length ? real : [{ clip: ci, a: 0, b: c.duration }];
  };
  const runsByClip = usable.map((u) => runsOf(u.i));
  const allRuns = runsByClip.flat();
  const total = (rs: Run[]) => rs.reduce((t, r) => t + r.b - r.a, 0);

  /** posição proporcional (0..1) -> ponto real do vídeo, dentro de um trecho aproveitável */
  const locate = (rs: Run[], frac: number, len: number) => {
    let g = Math.max(0, Math.min(0.9999, frac)) * total(rs);
    for (let k = 0; k < rs.length; k++) {
      const r = rs[k];
      const L = r.b - r.a;
      if (g <= L || k === rs.length - 1) {
        let start = r.a + Math.min(g, L);
        if (start + len > r.b) {
          // não cabe até o fim deste trecho: encosta no fim dele ou usa o próximo trecho que caiba
          if (L >= len) start = r.b - len;
          else {
            const nx = rs.slice(k + 1).find((x) => x.b - x.a >= len) ?? rs.find((x) => x.b - x.a >= len);
            start = nx ? nx.a : r.a;
            return { clip: nx ? nx.clip : r.clip, start: Math.max(0, start) };
          }
        }
        return { clip: r.clip, start: Math.max(0, start) };
      }
      g -= L;
    }
    return { clip: rs[0].clip, start: rs[0].a };
  };

  /**
   * Escolhe o trecho de cada corte percorrendo o vídeo inteiro em ordem (sem repetir cenas):
   * o momento do clipe final vira a mesma proporção do vídeo. Planos longos e destaques
   * procuram o melhor ponto só na vizinhança, para continuar em ordem.
   */
  const pick = (slotIndex: number, slotStart: number, len: number, mode: 'normal' | 'highlight' | 'sustained') => {
    if (!usable.length) return { clip: 0, start: 0 };
    const rs = recipe.clipOrder === 'mix' && usable.length > 1 ? runsByClip[slotIndex % usable.length] : allRuns;
    const T = total(rs);
    const frac = recipe.clipOrder === 'random' ? rand() : (slotStart + 0.01) / Math.max(0.01, duration);
    const searchWide = mode !== 'normal' || recipe.clipOrder === 'highlights';
    // vizinhança pequena: o suficiente para achar um bom ponto sem sair da ordem do vídeo
    const spare = Math.max(0, T - duration); // sobra de vídeo além do tempo da música
    const neigh = searchWide ? Math.min(Math.max(len * 0.8, 3) + spare / Math.max(1, slots.length) * 4, T * 0.15) / Math.max(0.01, T) : 0;
    let best = locate(rs, frac, len);
    let bestScore = -Infinity;
    const N = searchWide ? 24 : 1;
    for (let k = 0; k < N; k++) {
      const f = N === 1 ? frac : frac - neigh / 2 + (neigh * k) / (N - 1);
      const cand = locate(rs, f, len);
      const c = clips[cand.clip];
      let score = 0;
      if (mode === 'sustained') {
        const i0 = Math.floor(cand.start / c.motionStep);
        const i1 = Math.max(i0 + 1, Math.ceil((cand.start + len) / c.motionStep));
        const m = c.motion.slice(i0, i1);
        const mean = m.reduce((a, b) => a + b, 0) / Math.max(1, m.length);
        const sd = Math.sqrt(m.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, m.length));
        score = mean - 0.6 * sd;
      } else if (searchWide) score = motionBetween(c, cand.start, cand.start + len);
      score += -dashPenalty(c, cand.start, len) - (overlaps(cand.clip, cand.start, cand.start + len) ? 3 : 0) - Math.abs(f - frac) * 0.5;
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }
    // ainda sobrepõe um trecho já usado? anda um pouco pra frente
    // (perto do fim do vídeo, tenta para trás)
    const step = (len + 0.2) / Math.max(0.01, total(rs));
    for (let n = 1; n <= 40 && overlaps(best.clip, best.start, best.start + len); n++) {
      const k = Math.ceil(n / 2) * (n % 2 ? 1 : -1);
      const nf = frac + step * k;
      if (nf < 0 || nf > 0.9999) continue;
      best = locate(rs, nf, len);
    }
    return best;
  };

  let playIdx = 0;
  slots.forEach((slot, i) => {
    if (recipe.noCuts && !slot.replay && usable.length) {
      // trecho corrido: segue o vídeo em velocidade normal a partir do ponto proporcional;
      // só "pula" se cair num trecho de painel (aí emenda no próximo trecho com pista)
      const rs = recipe.clipOrder === 'mix' && usable.length > 1 ? runsByClip[playIdx % usable.length] : allRuns;
      playIdx++;
      const loc = locate(rs, slot.start / Math.max(0.01, duration), 0.5);
      let ri = Math.max(0, rs.findIndex((r) => r.clip === loc.clip && loc.start >= r.a - 0.01 && loc.start <= r.b));
      let pos = loc.start;
      let t = slot.start;
      let remaining = slot.duration;
      let first = true;
      let guard = 0;
      while (remaining > 0.04 && guard++ < 200) {
        const r = rs[ri];
        const avail = r.b - pos;
        if (avail < 0.3) {
          ri = (ri + 1) % rs.length;
          pos = rs[ri].a;
          continue;
        }
        const take = Math.min(remaining, avail);
        segments.push({
          id: `s${i}-${guard}-${recipe.seed}`,
          clip: r.clip,
          srcStart: pos,
          speed: 1,
          start: t,
          duration: take,
          effects: [],
          transition: first && i > 0 ? (recipe.transitions.includes('flash') ? 'flash' : 'cut') : 'cut',
          long: true,
        });
        used.push([r.clip, pos, pos + take]);
        t += take;
        remaining -= take;
        pos += take;
        first = false;
      }
      return;
    }
    const nextIsReplay = slots[i + 1]?.replay;
    let speed = 1;
    const effects: EffectName[] = [];
    let transition: TransitionName = i === 0 ? 'cut' : choice(recipe.transitions);
    let clip: number;
    let srcStart: number;

    if (slot.long) {
      // plano longo: a pilotagem na íntegra (sem corte), no trecho de ação mais constante.
      // efeitos continuam valendo (na batida), só não corta.
      const t = pick(i, slot.start, slot.duration, 'sustained');
      clip = t.clip;
      srcStart = t.start;
      const pool = recipe.effects.filter((e) => !['freeze', 'strobe', 'mirror', 'bw', 'kenburns'].includes(e));
      if (pool.length && rand() < Math.max(0.5, recipe.effectChance)) effects.push(choice(pool));
      transition = i === 0 ? 'cut' : recipe.transitions.includes('fade') ? 'fade' : 'cut';
    } else if (slot.replay && segments.length) {
      // replay: repete o final do trecho anterior em câmera lenta
      const prev = segments[segments.length - 1];
      clip = prev.clip;
      speed = recipe.replaySpeed;
      const srcLen = slot.duration * speed;
      const prevEnd = prev.srcStart + prev.duration * prev.speed;
      srcStart = Math.max(0, Math.min(prevEnd - srcLen, clips[clip].duration - srcLen));
      transition = recipe.transitions.includes('flash') ? 'flash' : choice(recipe.transitions);
      effects.push('kenburns');
      if (recipe.intensity > 0.6 && recipe.effects.includes('rgb')) effects.push('rgb');
    } else {
      const r = rand();
      if (r < recipe.slowmoChance) speed = recipe.slowmoSpeed;
      else if (r < recipe.slowmoChance + recipe.fastChance && slot.energy > 0.4) speed = recipe.fastSpeed;
      if (nextIsReplay) speed = 1;
      const want = slot.duration * speed;
      const t = pick(i, slot.start, want, nextIsReplay ? 'highlight' : 'normal');
      clip = t.clip;
      srcStart = t.start;
      if (rand() < recipe.effectChance && recipe.effects.length) {
        const pool = recipe.effects.filter((e) => e !== 'freeze' || i < slots.length - 1);
        const n = slot.energy > 0.7 && rand() < 0.5 ? 2 : 1;
        for (let k = 0; k < n && pool.length; k++) {
          const e = choice(pool);
          if (!effects.includes(e)) effects.push(e);
        }
      }
    }

    // garante que o trecho cabe no vídeo de origem
    const c = clips[clip];
    if (c) {
      if (slot.duration * speed > c.duration) speed = c.duration / slot.duration;
      srcStart = Math.max(0, Math.min(srcStart, c.duration - slot.duration * speed - 0.02));
      used.push([clip, srcStart, srcStart + slot.duration * speed]);
    }

    segments.push({
      id: `s${i}-${recipe.seed}`,
      clip,
      srcStart,
      speed: Math.round(speed * 1000) / 1000,
      start: slot.start,
      duration: slot.duration,
      effects,
      transition,
      replay: slot.replay || undefined,
      long: slot.long || undefined,
    });
  });

  // final: vídeo continua depois que a música acaba (câmera lenta + escurece)
  if (tail > 0.05 && segments.length) {
    const last = segments[segments.length - 1];
    const c = clips[last.clip];
    let speed = 0.5;
    let srcStart = last.srcStart + last.duration * last.speed;
    if (c && srcStart + tail * speed > c.duration) {
      srcStart = Math.max(0, c.duration - tail * speed - 0.02);
      if (srcStart === 0) speed = Math.max(0.1, c.duration / tail);
    }
    segments.push({
      id: `tail-${recipe.seed}`,
      clip: last.clip,
      srcStart,
      speed: Math.round(speed * 1000) / 1000,
      start: duration,
      duration: tail,
      effects: ['kenburns'],
      transition: recipe.transitions.includes('fade') ? 'fade' : 'flash',
    });
  }

  return {
    segments,
    duration: duration + (segments.length ? tail : 0),
    musicStart,
    beats,
    texts: resolveTexts(recipe.texts, duration + (segments.length ? tail : 0), tail, beats),
    filter: recipe.filter,
    fit: recipe.fit,
    beatEffects: recipe.beatEffects,
    intensity: recipe.intensity,
    originalAudio: recipe.originalAudio,
  };
}

/** Converte textos "ao longo do clipe" e "no final" em tempos concretos. */
function resolveTexts(texts: EditRecipe['texts'], total: number, tail: number, beats: number[]) {
  const spread = texts.filter((t) => t.at === 'spread' && t.style !== 'lyric');
  let k = 0;
  const endStart = Math.max(0, total - tail - 2.5);
  // letra: linhas na ordem, espalhadas pela parte com música, começando sempre numa batida
  const lyrics = texts.filter((t) => t.style === 'lyric' && t.at !== 'time');
  const musicEnd = Math.max(2, total - tail);
  const snap = (t: number) => beats.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b), t);
  const lyricStart = new Map<EditRecipe['texts'][number], number>();
  lyrics.forEach((t, i) => lyricStart.set(t, snap(0.5 + ((musicEnd - 1) * i) / lyrics.length)));
  const gap = (musicEnd - 1) / Math.max(1, lyrics.length);
  return texts
    .map((t) => {
      if (t.style === 'lyric' && t.at !== 'time') {
        const words = t.text.split(/\s+/).length;
        const dur = Math.min(gap * 0.92, Math.max(2.5, 1.2 + words * 0.55));
        return { ...t, start: lyricStart.get(t) ?? 0, duration: dur };
      }
      if (t.at === 'end' || t.style === 'endcard') return { ...t, style: 'endcard' as const, start: endStart, duration: total - endStart };
      if (t.at === 'spread') {
        k++;
        const span = Math.max(1, endStart - 3.5);
        return { ...t, start: 3.5 + (span * (k - 0.5)) / spread.length, duration: Math.min(t.duration || 3.5, span / spread.length) };
      }
      return t;
    })
    .filter((t) => t.start < total);
}

/** Recalcula os inícios depois de editar durações manualmente. */
export function reflow(t: Timeline): Timeline {
  let s = 0;
  const segments = t.segments.map((seg) => {
    const out = { ...seg, start: s };
    s += seg.duration;
    return out;
  });
  return { ...t, segments, duration: Math.max(s, 0.5) };
}
