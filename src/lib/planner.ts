import type { AudioAnalysis, ClipInfo, EditRecipe, EffectName, Segment, Timeline, TransitionName } from './types';
import { motionBetween } from './video';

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

  // ---- posições dos replays (espalhados, preferindo trechos fortes) ----
  if (recipe.replays > 0 && slots.length > 4 && clips.length) {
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
  const cursor = clips.map(() => 0);
  const used: [number, number, number][] = []; // clip, a, b
  let seqClip = 0;

  const overlaps = (ci: number, a: number, b: number) => used.some(([c, x, y]) => c === ci && a < y && b > x);

  // escolhe a janela com mais movimento, evitando repetir o mesmo vídeo em sequência (mixa os vídeos)
  const bestWindow = (len: number): { clip: number; start: number } => {
    const lastClip = segments.length ? segments[segments.length - 1].clip : -1;
    let best = { clip: usable[0].i, start: 0 };
    let bestScore = -Infinity;
    for (const { c, i } of usable) {
      const l = Math.min(len, c.duration);
      const step = Math.max(0.25, c.motionStep);
      for (let s = 0; s + l <= c.duration; s += step) {
        const score =
          motionBetween(c, s, s + l) - (overlaps(i, s, s + l) ? 2 : 0) - (usable.length > 1 && i === lastClip ? 0.45 : 0) + rand() * 0.15;
        if (score > bestScore) {
          bestScore = score;
          best = { clip: i, start: s };
        }
      }
    }
    return best;
  };

  // janela com movimento alto e constante (pilotagem contínua), sem repetir trechos já usados
  const sustainedWindow = (len: number): { clip: number; start: number } => {
    let best = { clip: usable[0]?.i ?? 0, start: 0 };
    let bestScore = -Infinity;
    for (const { c, i } of usable) {
      const l = Math.min(len, c.duration);
      const step = Math.max(0.5, c.motionStep);
      for (let s = 0; s + l <= c.duration + 0.01; s += step) {
        const i0 = Math.floor(s / c.motionStep);
        const i1 = Math.max(i0 + 1, Math.ceil((s + l) / c.motionStep));
        const m = c.motion.slice(i0, i1);
        const mean = m.reduce((a, b) => a + b, 0) / m.length;
        const sd = Math.sqrt(m.reduce((a, b) => a + (b - mean) ** 2, 0) / m.length);
        const score = mean - 0.6 * sd - (overlaps(i, s, s + l) ? 3 : 0) + (l < len ? -1 : 0) + rand() * 0.05;
        if (score > bestScore) {
          bestScore = score;
          best = { clip: i, start: s };
        }
      }
    }
    return best;
  };

  const take = (slotIndex: number, len: number, highlight: boolean): { clip: number; start: number } => {
    if (!usable.length) return { clip: 0, start: 0 };
    if (highlight || recipe.clipOrder === 'highlights') return bestWindow(len);
    let ci: number;
    if (recipe.clipOrder === 'random') {
      ci = choice(usable).i;
      const c = clips[ci];
      return { clip: ci, start: rand() * Math.max(0, c.duration - len) };
    }
    if (recipe.clipOrder === 'mix') ci = usable[slotIndex % usable.length].i;
    else {
      ci = usable[seqClip % usable.length].i;
      if (cursor[ci] + len > clips[ci].duration) {
        cursor[ci] = 0;
        seqClip++;
        ci = usable[seqClip % usable.length].i;
      }
    }
    const c = clips[ci];
    if (cursor[ci] + len > c.duration) cursor[ci] = rand() * Math.max(0, Math.min(c.duration - len, c.duration * 0.3));
    const start = cursor[ci];
    cursor[ci] += len;
    return { clip: ci, start };
  };

  slots.forEach((slot, i) => {
    const nextIsReplay = slots[i + 1]?.replay;
    let speed = 1;
    const effects: EffectName[] = [];
    let transition: TransitionName = i === 0 ? 'cut' : choice(recipe.transitions);
    let clip: number;
    let srcStart: number;

    if (slot.long) {
      // plano longo: a pilotagem na íntegra (sem corte), no trecho de ação mais constante.
      // efeitos continuam valendo (na batida), só não corta.
      const t = sustainedWindow(slot.duration);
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
      const t = take(i, want, !!nextIsReplay);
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
