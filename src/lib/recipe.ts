import {
  BEAT_EFFECTS,
  EFFECTS,
  FILTERS,
  TRANSITIONS,
  type BeatEffect,
  type ClipOrder,
  type EditRecipe,
  type EffectName,
  type FilterName,
  type FitMode,
  type TextOverlay,
  type TransitionName,
} from './types';

export function defaultRecipe(): EditRecipe {
  return {
    title: 'Meu clipe',
    style: 'ação',
    duration: 0,
    tail: 3,
    musicStart: 0,
    cutEveryBeats: 2,
    dropCutEveryBeats: 1,
    replays: 2,
    longTakes: 3,
    longTakeBeats: 16,
    avoidDash: true,
    noCuts: true,
    replaySpeed: 0.4,
    slowmoChance: 0.15,
    slowmoSpeed: 0.5,
    fastChance: 0.1,
    fastSpeed: 2,
    effects: ['zoom', 'shake', 'rgb', 'glitch', 'kenburns'],
    effectChance: 0.5,
    beatEffects: ['zoom', 'flash'],
    intensity: 0.7,
    transitions: ['cut', 'flash', 'zoom', 'whip', 'glitch'],
    filter: 'cinema',
    fit: 'blur',
    clipOrder: 'sequential',
    originalAudio: 0,
    texts: [],
    seed: 1,
  };
}

// ---------- nomes em português ----------
export const EFFECT_LABEL: Record<EffectName, string> = {
  zoom: 'zoom na batida',
  shake: 'tremida',
  flash: 'flash',
  rgb: 'RGB / aberração cromática',
  glitch: 'glitch',
  vhs: 'VHS',
  kenburns: 'zoom lento',
  strobe: 'strobo',
  bw: 'preto e branco',
  mirror: 'espelho',
  freeze: 'congelar quadro',
  blur: 'desfoque de movimento',
};
export const TRANSITION_LABEL: Record<TransitionName, string> = {
  cut: 'corte seco',
  fade: 'dissolver',
  flash: 'flash',
  zoom: 'zoom',
  whip: 'chicote (whip)',
  glitch: 'glitch',
  slide: 'deslizar',
  spin: 'giro',
};
export const FILTER_LABEL: Record<FilterName, string> = {
  none: 'nenhum',
  cinema: 'cinematográfico',
  vivid: 'vívido',
  cold: 'frio',
  warm: 'quente',
  bw: 'preto e branco',
  vintage: 'vintage',
  neon: 'neon',
  night: 'noturno',
};
const FIT_LABEL: Record<FitMode, string> = { blur: 'fundo desfocado', cover: 'preencher (cortar)', contain: 'inteiro com bordas' };
const ORDER_LABEL: Record<ClipOrder, string> = {
  mix: 'mixar (alternar vídeos)',
  sequential: 'em ordem, percorrendo o vídeo todo',
  random: 'aleatória',
  highlights: 'melhores momentos',
};
const BEAT_LABEL: Record<BeatEffect, string> = { zoom: 'zoom', flash: 'flash', shake: 'tremida', rgb: 'RGB' };

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

const EFFECT_WORDS: [RegExp, EffectName][] = [
  [/ken ?burns|zoom lento|zoom suave/, 'kenburns'],
  [/\bzoom\b|punch/, 'zoom'],
  [/trem|shake|chacoalh|balanc/, 'shake'],
  [/flash/, 'flash'],
  [/rgb|cromatic|split/, 'rgb'],
  [/glitch|falha|bug/, 'glitch'],
  [/vhs|fita|analogic/, 'vhs'],
  [/strob|pisca/, 'strobe'],
  [/preto e branco|p&b|p\/b|\bpb\b|monocrom/, 'bw'],
  [/espelh|mirror/, 'mirror'],
  [/congel|freeze/, 'freeze'],
  [/desfoque|blur|borrad/, 'blur'],
];
const TRANSITION_WORDS: [RegExp, TransitionName][] = [
  [/corte seco|\bcut\b|corte direto/, 'cut'],
  [/fade|dissolv|esmaec/, 'fade'],
  [/flash/, 'flash'],
  [/zoom/, 'zoom'],
  [/whip|chicote|swipe|passada/, 'whip'],
  [/glitch|falha/, 'glitch'],
  [/slide|desliz/, 'slide'],
  [/giro|spin|rotac|girar/, 'spin'],
];
const FILTER_WORDS: [RegExp, FilterName][] = [
  [/nenhum|sem filtro|natural/, 'none'],
  [/cinema|cinematograf|filme/, 'cinema'],
  [/vivid|saturad|vibrante/, 'vivid'],
  [/frio|azulad|cold/, 'cold'],
  [/quente|dourad|warm|por do sol/, 'warm'],
  [/preto e branco|p&b|monocrom/, 'bw'],
  [/vintage|retro|antig/, 'vintage'],
  [/neon|cyber/, 'neon'],
  [/noturn|noite|night|escur/, 'night'],
];

function pick<T>(text: string, table: [RegExp, T][]): T[] {
  const out: T[] = [];
  for (const [re, v] of table) if (re.test(text) && !out.includes(v)) out.push(v);
  return out;
}

function num(s: string | undefined, def: number) {
  if (!s) return def;
  const v = parseFloat(s.replace(',', '.'));
  return isFinite(v) ? v : def;
}

function parseSeconds(t: string): number | undefined {
  const m = t.match(/(\d+[.,]?\d*)\s*(min|minuto|m\b)/);
  const s = t.match(/(\d+[.,]?\d*)\s*(s\b|seg|segundo)/);
  let total = 0;
  if (m) total += num(m[1], 0) * 60;
  if (s) total += num(s[1], 0);
  if (!m && !s) {
    const mmss = t.match(/(\d+):(\d{2})/);
    if (mmss) total = num(mmss[1], 0) * 60 + num(mmss[2], 0);
  }
  return total || undefined;
}

function percent(t: string): number | undefined {
  const m = t.match(/(\d+[.,]?\d*)\s*%/);
  return m ? Math.min(1, num(m[1], 0) / 100) : undefined;
}

function speedIn(t: string): number | undefined {
  const m = t.match(/(\d+[.,]?\d*)\s*x/);
  return m ? num(m[1], 1) : undefined;
}

// ---------- 1) descrição -> prompt de edição (IA local) ----------
export interface PromptContext {
  clips: { name: string; duration: number }[];
  bpm?: number;
  songDuration?: number;
}

export function generatePromptLocal(description: string, ctx: PromptContext): string {
  const d = norm(description);
  const r = defaultRecipe();

  const energetic = /acao|adrenalin|rapid|moto|corrida|racha|grau|drift|veloc|radical|pesad|trap|funk|phonk|drill|treta/.test(d);
  const chill = /calm|suave|romant|tranquil|lofi|lo-fi|paisag|viagem|relax|emocion|triste|lento/.test(d);
  const aggressive = /phonk|trap|drill|pesad|agressiv|insano|brabo|treta/.test(d);
  const delivery = /entrega|motoboy|ifood|delivery|dashcam|gravac|camera|rodovia|estrada|fernao|br-|bra?r? ?\d/.test(d);

  if (chill && !energetic) {
    Object.assign(r, {
      style: 'cinematográfico suave',
      cutEveryBeats: 4,
      dropCutEveryBeats: 2,
      slowmoChance: 0.35,
      slowmoSpeed: 0.6,
      fastChance: 0,
      effects: ['kenburns', 'blur'] as EffectName[],
      effectChance: 0.5,
      beatEffects: [] as BeatEffect[],
      intensity: 0.35,
      transitions: ['fade', 'zoom', 'slide'] as TransitionName[],
      filter: 'warm' as FilterName,
    });
  } else if (aggressive) {
    Object.assign(r, {
      style: 'agressivo / phonk',
      cutEveryBeats: 1,
      dropCutEveryBeats: 1,
      slowmoChance: 0.15,
      fastChance: 0.2,
      effects: ['zoom', 'shake', 'rgb', 'glitch', 'strobe', 'bw'] as EffectName[],
      effectChance: 0.7,
      beatEffects: ['zoom', 'shake', 'flash'] as BeatEffect[],
      intensity: 0.9,
      transitions: ['cut', 'glitch', 'flash', 'whip', 'spin'] as TransitionName[],
      filter: 'night' as FilterName,
    });
  } else if (energetic) {
    r.style = 'ação / adrenalina';
  }

  // sem cortes: os replays são os únicos cortes; ~1 a cada 20 s para percorrer o vídeo todo
  if (ctx.songDuration) r.replays = Math.max(r.replays, Math.round(ctx.songDuration / 20));
  // planos longos sem corte: ~1 a cada 25 s de música (a pilotagem precisa respirar)
  if (ctx.songDuration) r.longTakes = Math.max(3, Math.round(ctx.songDuration / 25));
  if (chill && !energetic) r.longTakeBeats = 24;
  if (/sem corte|plano longo|planos longos|na integra|integra|pilotagem/.test(d)) r.longTakes += 2;

  if (delivery) {
    r.replays = 3;
    r.replaySpeed = 0.35;
    r.clipOrder = 'sequential';
    r.fit = 'blur';
  }

  const filters = pick(d, FILTER_WORDS);
  if (filters.length) r.filter = filters[0];
  const fx = pick(d, EFFECT_WORDS);
  if (fx.length) r.effects = Array.from(new Set([...fx, ...r.effects])).slice(0, 7);
  if (/vhs|retro|antig/.test(d)) r.effects = Array.from(new Set(['vhs' as EffectName, ...r.effects]));

  const dur = parseSeconds(d);
  if (dur) r.duration = dur;
  const rep = d.match(/(\d+)\s*replays?/);
  if (rep) r.replays = parseInt(rep[1]);
  else if (/replay|repeti|de novo|reprise/.test(d)) r.replays = Math.max(r.replays, 2);
  if (/camera lenta|slow/.test(d)) r.slowmoChance = Math.max(r.slowmoChance, 0.3);
  if (/sem texto/.test(d)) r.texts = [];
  if (/audio original|som do video|som original|barulho do motor|ronco/.test(d)) r.originalAudio = 0.35;

  // frases entre aspas são trechos da letra: viram legenda karaokê, na ordem, exatamente como escritas
  const quotes = extractQuotes(description);
  r.title = description.replace(/["“”«»][^"“”«»]*["“”«»]/g, '').split(/[.,\n]/)[0].trim().slice(0, 40) || 'Meu clipe';
  r.texts = quotesToTexts(quotes);

  const lines = recipeToPrompt(r, description).split('\n');
  const info: string[] = [];
  if (ctx.bpm) info.push(`Música: ~${ctx.bpm} BPM, ${fmtSec(ctx.songDuration ?? 0)} no total.`);
  if (ctx.clips.length) info.push(`Vídeos: ${ctx.clips.map((c) => `${c.name} (${fmtSec(c.duration)})`).join(', ')}.`);
  return [...lines, ...(info.length ? ['', ...info] : [])].join('\n');
}

/** Extrai todos os textos entre aspas ("..." ou “...”), sem repetir. */
export function extractQuotes(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/["“”«»]([^"“”«»]{1,120})["“”«»]/g)) {
    const q = m[1].trim();
    if (q && !out.includes(q)) out.push(q);
  }
  return out;
}

/** Cada frase entre aspas vira uma linha de letra (karaokê), distribuída ao longo da música. */
export function quotesToTexts(quotes: string[]): TextOverlay[] {
  return quotes.map((q) => ({ text: q, start: 0, duration: 0, style: 'lyric' as const, at: 'spread' as const }));
}

const fmtSec = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/** Converte a receita no texto de prompt que o usuário pode ler, ajustar e colar. */
export function recipeToPrompt(r: EditRecipe, description?: string): string {
  const L: string[] = [];
  L.push('### PROMPT DE EDIÇÃO — CLIPE VERTICAL 9:16');
  if (description) L.push(`IDEIA: ${description.trim().replace(/\n+/g, ' ')}`);
  L.push(`TÍTULO: ${r.title}`);
  L.push(`ESTILO: ${r.style}`);
  L.push(`DURAÇÃO: ${r.duration ? `${r.duration}s` : 'música inteira'}`);
  L.push(`FINAL EXTRA: ${r.tail}s de vídeo depois que a música termina`);
  L.push(`INÍCIO DA MÚSICA: ${r.musicStart}s`);
  if (r.noCuts) L.push('CORTES: sem cortes, o vídeo inteiro roda na íntegra e os replays entram depois, até a música acabar');
  else L.push(`CORTES: a cada ${r.cutEveryBeats} batida(s); no refrão/drop a cada ${r.dropCutEveryBeats} batida(s)`);
  L.push(`PLANOS LONGOS: ${r.longTakes} trecho(s) de ${r.longTakeBeats} batidas sem corte mostrando a pilotagem (com efeitos na batida)`);
  L.push(`REPLAYS: ${r.replays} replay(s) dos melhores momentos em câmera lenta ${r.replaySpeed}x`);
  L.push(`CÂMERA LENTA: ${Math.round(r.slowmoChance * 100)}% dos trechos a ${r.slowmoSpeed}x`);
  L.push(`ACELERADO: ${Math.round(r.fastChance * 100)}% dos trechos a ${r.fastSpeed}x`);
  L.push(`EFEITOS: ${r.effects.map((e) => EFFECT_LABEL[e]).join(', ') || 'nenhum'} (em ${Math.round(r.effectChance * 100)}% dos trechos)`);
  L.push(`EFEITOS NA BATIDA: ${r.beatEffects.map((e) => BEAT_LABEL[e]).join(', ') || 'nenhum'}`);
  L.push(`INTENSIDADE: ${Math.round(r.intensity * 100)}%`);
  L.push(`TRANSIÇÕES: ${r.transitions.map((t) => TRANSITION_LABEL[t]).join(', ')}`);
  L.push(`FILTRO: ${FILTER_LABEL[r.filter]}`);
  L.push(`ENQUADRAMENTO: ${FIT_LABEL[r.fit]}`);
  L.push(`ORDEM DOS VÍDEOS: ${ORDER_LABEL[r.clipOrder]}`);
  L.push(`ÁUDIO ORIGINAL: ${Math.round(r.originalAudio * 100)}%`);
  for (const t of r.texts) {
    if (t.style === 'lyric') L.push(t.at === 'time' ? `LETRA: "${t.text}" aos ${+t.start.toFixed(2)}s por ${+t.duration.toFixed(2)}s` : `LETRA: "${t.text}"`);
    else if (t.at === 'end' || t.style === 'endcard') L.push(`TEXTO: "${t.text}" no final (encerramento)`);
    else if (t.at === 'spread') L.push(`TEXTO: "${t.text}" ao longo do clipe (${t.style === 'badge' ? 'selo' : 'legenda'})`);
    else L.push(`TEXTO: "${t.text}" aos ${t.start}s por ${t.duration}s (${t.style === 'title' ? 'título' : t.style === 'badge' ? 'selo' : 'legenda'})`);
  }
  return L.join('\n');
}

// ---------- 2) prompt -> receita (IA local) ----------
export function parsePromptLocal(prompt: string, base = defaultRecipe()): EditRecipe {
  const r: EditRecipe = { ...base, texts: [] };
  const lines = prompt.split('\n');
  let structured = false;
  for (const raw of lines) {
    const m = raw.match(/^\s*[-*#]*\s*([A-Za-zÀ-ú /]+?)\s*:\s*(.+)$/);
    if (!m) continue;
    const key = norm(m[1]).trim();
    const val = m[2].trim();
    const v = norm(val);
    structured = true;
    if (key === 'titulo') r.title = val;
    else if (key === 'estilo') r.style = val;
    else if (key.startsWith('duracao')) r.duration = /inteira|toda|completa/.test(v) ? 0 : (parseSeconds(v) ?? num(v.match(/\d+[.,]?\d*/)?.[0], r.duration));
    else if (key.startsWith('final extra') || key === 'final') r.tail = parseSeconds(v) ?? num(v.match(/\d+[.,]?\d*/)?.[0], r.tail);
    else if (key.startsWith('inicio')) r.musicStart = parseSeconds(v) ?? num(v.match(/\d+[.,]?\d*/)?.[0], 0);
    else if (key === 'cortes') {
      r.noCuts = /sem corte|so (corta )?nos? replays?|direto/.test(v);
      const all = [...v.matchAll(/a cada (\d+[.,]?\d*)/g)].map((x) => num(x[1], 2));
      if (all[0]) r.cutEveryBeats = all[0];
      if (all[1]) r.dropCutEveryBeats = all[1];
      else if (all[0]) r.dropCutEveryBeats = Math.max(0.5, all[0] / 2);
    } else if (key.startsWith('planos longos') || key.startsWith('plano longo')) {
      r.longTakes = /nenhum|sem plano|^0/.test(v) ? 0 : parseInt(v.match(/\d+/)?.[0] ?? '3');
      const b = v.match(/(\d+)\s*batida/);
      if (b) r.longTakeBeats = parseInt(b[1]);
    } else if (key.startsWith('replay')) {
      r.replays = /nenhum|sem|nao/.test(v) ? 0 : parseInt(v.match(/\d+/)?.[0] ?? '2');
      r.replaySpeed = speedIn(v) ?? r.replaySpeed;
    } else if (key.startsWith('camera lenta') || key === 'slow motion') {
      r.slowmoChance = percent(v) ?? (/nenhum|sem|nao/.test(v) ? 0 : r.slowmoChance);
      r.slowmoSpeed = speedIn(v) ?? r.slowmoSpeed;
    } else if (key.startsWith('acelerado')) {
      r.fastChance = percent(v) ?? (/nenhum|sem|nao/.test(v) ? 0 : r.fastChance);
      r.fastSpeed = speedIn(v) ?? r.fastSpeed;
    } else if (key === 'efeitos na batida') {
      r.beatEffects = /nenhum/.test(v) ? [] : pick(v, [[/zoom/, 'zoom'], [/flash/, 'flash'], [/trem|shake/, 'shake'], [/rgb/, 'rgb']] as [RegExp, BeatEffect][]);
    } else if (key === 'efeitos') {
      r.effects = /^nenhum/.test(v) ? [] : pick(v, EFFECT_WORDS);
      r.effectChance = percent(v) ?? r.effectChance;
    } else if (key === 'intensidade') r.intensity = percent(v) ?? r.intensity;
    else if (key.startsWith('transic')) {
      const t = pick(v, TRANSITION_WORDS);
      if (t.length) r.transitions = t;
    } else if (key === 'filtro') r.filter = pick(v, FILTER_WORDS)[0] ?? r.filter;
    else if (key === 'enquadramento') r.fit = /desfoc|blur/.test(v) ? 'blur' : /borda|inteiro|contain/.test(v) ? 'contain' : 'cover';
    else if (key.startsWith('ordem')) r.clipOrder = /mix|altern/.test(v) ? 'mix' : /melhor|destaque|highlight/.test(v) ? 'highlights' : /aleat|random/.test(v) ? 'random' : 'sequential';
    else if (key.startsWith('audio original')) r.originalAudio = percent(v) ?? (/sem|nao|mudo/.test(v) ? 0 : 0.3);
    else if (key === 'letra') {
      const q = val.match(/["“”]([^"“”]+)["“”]/);
      const nums = [...v.matchAll(/(\d+[.,]?\d*)\s*s/g)].map((x) => num(x[1], 0));
      const text = q ? q[1] : val;
      if (text.trim())
        r.texts.push({ text: text.trim(), start: nums[0] ?? 0, duration: nums[1] ?? 0, style: 'lyric', at: nums.length >= 2 ? 'time' : 'spread' });
    } else if (key === 'texto' || key === 'legenda') {
      const q = val.match(/["“”]([^"“”]+)["“”]/);
      const nums = [...v.matchAll(/(\d+[.,]?\d*)\s*s/g)].map((x) => num(x[1], 0));
      if (q) {
        const end = /final|encerramento|fim\b/.test(v);
        const spread = !end && /ao longo|durante|todo o clipe/.test(v);
        r.texts.push({
          text: q[1],
          start: nums[0] ?? 0.2,
          duration: nums[1] ?? (spread ? 3.5 : 2.5),
          style: end ? 'endcard' : /selo|badge/.test(v) ? 'badge' : /legenda|caption/.test(v) ? 'caption' : 'title',
          at: end ? 'end' : spread ? 'spread' : 'time',
        } as TextOverlay);
      }
    }
  }

  // prompt livre (sem linhas "CHAVE: valor"): usa as palavras-chave do texto inteiro
  if (!structured) {
    const gen = generatePromptLocal(prompt, { clips: [] });
    return parsePromptLocal(gen, base);
  }
  return sanitizeRecipe(r);
}

export function sanitizeRecipe(r: EditRecipe): EditRecipe {
  const clamp = (v: number, a: number, b: number, d: number) => (isFinite(v) ? Math.min(b, Math.max(a, v)) : d);
  return {
    ...r,
    duration: clamp(r.duration, 0, 600, 0),
    tail: clamp(r.tail ?? 3, 0, 20, 3),
    musicStart: clamp(r.musicStart, 0, 3600, 0),
    cutEveryBeats: clamp(r.cutEveryBeats, 0.5, 16, 2),
    dropCutEveryBeats: clamp(r.dropCutEveryBeats, 0.5, 16, 1),
    replays: Math.round(clamp(r.replays, 0, 10, 2)),
    longTakes: Math.round(clamp(r.longTakes ?? 3, 0, 20, 3)),
    longTakeBeats: Math.round(clamp(r.longTakeBeats ?? 16, 4, 64, 16)),
    avoidDash: r.avoidDash ?? true,
    noCuts: r.noCuts ?? true,
    replaySpeed: clamp(r.replaySpeed, 0.2, 1, 0.4),
    slowmoChance: clamp(r.slowmoChance, 0, 1, 0.15),
    slowmoSpeed: clamp(r.slowmoSpeed, 0.2, 1, 0.5),
    fastChance: clamp(r.fastChance, 0, 1, 0.1),
    fastSpeed: clamp(r.fastSpeed, 1, 4, 2),
    effectChance: clamp(r.effectChance, 0, 1, 0.5),
    intensity: clamp(r.intensity, 0, 1, 0.7),
    originalAudio: clamp(r.originalAudio, 0, 1, 0),
    effects: r.effects.filter((e) => (EFFECTS as readonly string[]).includes(e)),
    beatEffects: r.beatEffects.filter((e) => (BEAT_EFFECTS as readonly string[]).includes(e)),
    transitions: r.transitions.filter((t) => (TRANSITIONS as readonly string[]).includes(t)).length
      ? r.transitions.filter((t) => (TRANSITIONS as readonly string[]).includes(t))
      : ['cut'],
    filter: (FILTERS as readonly string[]).includes(r.filter) ? r.filter : 'none',
    texts: r.texts.filter((t) => t.text?.trim()),
  };
}
