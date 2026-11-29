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

  // ---- modo na íntegra: todo o vídeo (menos o que o usuário cortou) roda uma vez sem cortes ----
  if (recipe.noCuts && clips.some((c) => c.duration > 0.3)) {
    return buildIntegral(recipe, clips, { musicStart, musicLen, tail, beats, period, rand });
  }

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
  const runsOf = (ci: number) => keptRuns(clips[ci], ci, avoid);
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

type Run = { clip: number; a: number; b: number };

/** tira de [a,b] os trechos removidos pelo usuário */
function subtractCuts(runs: Run[], cuts: [number, number][] | undefined): Run[] {
  if (!cuts?.length) return runs;
  let out = runs;
  for (const [x, y] of cuts) {
    const next: Run[] = [];
    for (const r of out) {
      if (y <= r.a || x >= r.b) next.push(r);
      else {
        if (x > r.a) next.push({ ...r, b: x });
        if (y < r.b) next.push({ ...r, a: y });
      }
    }
    out = next;
  }
  return out.filter((r) => r.b - r.a >= 0.3);
}

/**
 * Trechos aproveitáveis de um vídeo, em ordem: sem os cortes manuais e
 * (se avoid) sem os momentos em que a câmera está virada pro painel.
 */
export function keptRuns(c: ClipInfo, ci: number, avoid: boolean): Run[] {
  let out: Run[] = [];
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
    out = out.filter((r) => r.b - r.a >= 0.4);
  }
  if (!out.length) out = [{ clip: ci, a: 0, b: c.duration }];
  const kept = subtractCuts(out, c.cuts);
  return kept.length || c.cuts?.length ? kept : out;
}

/**
 * Montagem na íntegra: primeiro todo o vídeo (menos os cortes manuais) roda em ordem, em
 * velocidade normal, sem nenhum corte. Depois que a íntegra acaba, entram os replays em câmera
 * lenta dos melhores momentos (esses sim com cortes) até completar a música + final extra.
 * Se o vídeo for maior que a música, a música recomeça e some no final.
 */
function buildIntegral(
  recipe: EditRecipe,
  clips: ClipInfo[],
  m: { musicStart: number; musicLen: number; tail: number; beats: number[]; period: number; rand: () => number },
): Timeline {
  const { musicStart, musicLen, tail, period } = m;
  const usable = clips.map((c, i) => ({ c, i })).filter((x) => x.c.duration > 0.3);
  const byClip = usable.map((u) => keptRuns(u.c, u.i, false));
  let runs: Run[];
  if (recipe.clipOrder === 'mix' && byClip.length > 1) {
    // alterna os vídeos, trecho a trecho, sem quebrar nenhum trecho
    runs = [];
    const idx = byClip.map(() => 0);
    let left = byClip.reduce((s, r) => s + r.length, 0);
    for (let k = 0; left > 0; k++) {
      const ci = k % byClip.length;
      if (idx[ci] < byClip[ci].length) {
        runs.push(byClip[ci][idx[ci]++]);
        left--;
      }
    }
  } else runs = byClip.flat();
  if (!runs.length) runs = usable.map((u) => ({ clip: u.i, a: 0, b: u.c.duration }));
  const footage = runs.reduce((s, r) => s + r.b - r.a, 0);

  const bar = Math.max(1.6, 4 * period);
  const speedR = Math.max(0.2, Math.min(1, recipe.replaySpeed || 0.5));
  // 1º o vídeo inteiro, sem nenhum corte; depois os replays até a música acabar (+ final extra)
  const minTotal = musicLen + tail;
  const fill = Math.max(0, minTotal - footage);
  const total = footage + fill;
  let musicEnd = Math.max(1, total - tail);
  // se passar só um pouquinho da música, não recomeça ela: o vídeo termina com um final extra maior
  if (musicEnd > musicLen && musicEnd - musicLen < 6) musicEnd = musicLen;
  const loops = Math.max(1, Math.ceil(musicEnd / musicLen - 1e-6));

  // batidas repetidas a cada volta da música
  const beats: number[] = [];
  for (let l = 0; l < loops; l++) for (const b of m.beats) if (b < musicLen) beats.push(b + l * musicLen);

  const segments: Segment[] = [];
  const flashOr = (alt: TransitionName): TransitionName => (recipe.transitions.includes('flash') ? 'flash' : alt);
  // ---- parte 1: a íntegra (todos os trechos em ordem, velocidade normal) ----
  let t = 0;
  for (const r of runs) {
    const len = r.b - r.a;
    if (len < 0.04) continue;
    const prev = segments[segments.length - 1];
    if (prev && prev.clip === r.clip && Math.abs(prev.srcStart + prev.duration - r.a) < 0.02) prev.duration += len;
    else
      segments.push({
        id: `p${segments.length}-${recipe.seed}`,
        clip: r.clip,
        srcStart: r.a,
        speed: 1,
        start: t,
        duration: len,
        effects: [],
        transition: 'cut',
        long: true,
      });
    t += len;
  }

  // ---- parte 2: replays (com cortes) dos melhores momentos até completar a música ----
  if (fill > 0.3) {
    // limites dos replays: no início de cada 2 compassos depois que a íntegra acaba
    const marks = [t];
    const barBeats = beats.filter((_, i) => i % 4 === 0);
    for (const bb of barBeats) if (bb > marks[marks.length - 1] + 2 * bar - 0.3 && bb < total - 1) marks.push(bb);
    if (marks.length === 1 || total - marks[marks.length - 1] > 0.3) marks.push(total);
    // se o último pedaço ficou curto demais, junta com o anterior
    if (marks.length > 2 && marks[marks.length - 1] - marks[marks.length - 2] < 1.2) marks.splice(marks.length - 2, 1);
    const n = marks.length - 1;
    // melhores momentos (mais movimento), sem repetir, espalhados pelo vídeo e em ordem
    const cands: { clip: number; s: number; score: number }[] = [];
    for (const r of runs) {
      const c = clips[r.clip];
      const w = Math.min(r.b - r.a, bar * 2 * speedR);
      for (let s0 = r.a; s0 + w <= r.b + 1e-6; s0 += Math.max(0.5, w / 2)) cands.push({ clip: r.clip, s: s0, score: motionBetween(c, s0, s0 + w) });
    }
    cands.sort((x, y) => y.score - x.score);
    const chosen: typeof cands = [];
    for (const c of cands) {
      if (chosen.length >= n) break;
      if (chosen.every((x) => x.clip !== c.clip || Math.abs(x.s - c.s) > bar * 2 * speedR + 0.5)) chosen.push(c);
    }
    const order = (x: { clip: number; s: number }) => runs.findIndex((r) => r.clip === x.clip && x.s >= r.a - 0.01 && x.s <= r.b) * 1e6 + x.s;
    chosen.sort((x, y) => order(x) - order(y));
    for (let k = 0; k < n; k++) {
      const pick = chosen.length ? chosen[k % chosen.length] : { clip: runs[0].clip, s: runs[0].a };
      const run = runs.find((r) => r.clip === pick.clip && pick.s >= r.a - 0.01 && pick.s <= r.b) ?? runs[0];
      const dur = marks[k + 1] - marks[k];
      const srcLen = Math.min(dur * speedR, run.b - pick.s);
      const sp = Math.max(0.1, Math.min(1, srcLen / dur));
      const fx: EffectName[] = ['kenburns'];
      if (recipe.intensity > 0.6 && recipe.effects.includes('rgb') && k % 2) fx.push('rgb');
      segments.push({
        id: `rp${k}-${recipe.seed}`,
        clip: pick.clip,
        srcStart: pick.s,
        speed: Math.round(sp * 1000) / 1000,
        start: marks[k],
        duration: dur,
        effects: fx,
        transition: k === 0 ? flashOr('fade') : k % 2 ? flashOr('cut') : recipe.transitions.find((x) => x !== 'cut') ?? 'cut',
        replay: true,
      });
    }
  }

  return {
    segments,
    duration: total,
    musicStart,
    musicEnd,
    musicLoop: loops > 1 ? musicLen : undefined,
    musicFade: loops > 1 || musicEnd < musicLen - 0.5,
    beats: beats.filter((b) => b < total),
    texts: resolveTexts(recipe.texts, total, total - musicEnd, beats),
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
