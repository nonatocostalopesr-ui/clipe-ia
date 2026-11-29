export const EFFECTS = [
  'zoom', // zoom pulsando na batida
  'shake', // tremida de câmera
  'flash', // flash branco na batida
  'rgb', // separação de cores RGB
  'glitch', // fatias deslocadas
  'vhs', // linhas e ruído analógico
  'kenburns', // zoom lento contínuo
  'strobe', // pisca-pisca
  'bw', // preto e branco no trecho
  'mirror', // espelhado
  'freeze', // congela o quadro no fim do trecho
  'blur', // desfoque de movimento
] as const;
export type EffectName = (typeof EFFECTS)[number];

export const TRANSITIONS = ['cut', 'fade', 'flash', 'zoom', 'whip', 'glitch', 'slide', 'spin'] as const;
export type TransitionName = (typeof TRANSITIONS)[number];

export const FILTERS = ['none', 'cinema', 'vivid', 'cold', 'warm', 'bw', 'vintage', 'neon', 'night'] as const;
export type FilterName = (typeof FILTERS)[number];

export const BEAT_EFFECTS = ['zoom', 'flash', 'shake', 'rgb'] as const;
export type BeatEffect = (typeof BEAT_EFFECTS)[number];

export type FitMode = 'cover' | 'blur' | 'contain';
export type ClipOrder = 'sequential' | 'mix' | 'random' | 'highlights';

export interface TextOverlay {
  text: string;
  start: number; // segundos no clipe final
  duration: number;
  style: 'title' | 'caption' | 'badge' | 'endcard' | 'lyric';
  /** 'time' = usa start/duration; 'spread' = distribuído ao longo do clipe; 'end' = tela final */
  at?: 'time' | 'spread' | 'end';
}

/** Receita de edição: o que a IA (Claude ou local) gera a partir do prompt. */
export interface EditRecipe {
  title: string;
  style: string;
  duration: number; // segundos de música usados (0 = música inteira)
  tail: number; // segundos extras de vídeo depois que a música termina (final)
  musicStart: number; // onde começa a música (s)
  cutEveryBeats: number; // corte a cada N batidas (trechos normais)
  dropCutEveryBeats: number; // corte a cada N batidas nos trechos de alta energia (refrão / drop)
  replays: number; // quantos replays inserir
  longTakes: number; // quantos planos longos sem corte
  longTakeBeats: number; // duração de cada plano longo, em batidas
  noCuts: boolean; // sem cortes: o vídeo corre direto e só corta para os replays
  avoidDash: boolean; // pular trechos com a câmera virada pro painel (sem ver a pista)
  replaySpeed: number; // velocidade do replay (0.25 a 1)
  slowmoChance: number; // 0..1 chance de um trecho ficar em câmera lenta
  slowmoSpeed: number;
  fastChance: number; // 0..1 chance de um trecho acelerar
  fastSpeed: number;
  effects: EffectName[]; // efeitos sorteados nos trechos
  effectChance: number; // 0..1
  beatEffects: BeatEffect[]; // efeitos em toda batida
  intensity: number; // 0..1
  transitions: TransitionName[];
  filter: FilterName;
  fit: FitMode;
  clipOrder: ClipOrder;
  originalAudio: number; // volume do áudio original dos vídeos 0..1
  texts: TextOverlay[];
  seed: number;
}

export interface Segment {
  id: string;
  clip: number;
  srcStart: number; // início no vídeo de origem (s)
  speed: number; // 0.25 = câmera lenta, 2 = acelerado
  start: number; // início no clipe final (s)
  duration: number; // duração no clipe final (s)
  effects: EffectName[];
  transition: TransitionName; // transição de entrada
  replay?: boolean;
  long?: boolean; // plano longo sem corte (mostra a pilotagem na íntegra)
}

export interface Timeline {
  segments: Segment[];
  duration: number;
  musicStart: number;
  /** momento do clipe em que a música para (o resto é final extra) */
  musicEnd?: number;
  /** tamanho de uma volta da música: se o vídeo for maior, a música recomeça */
  musicLoop?: number;
  /** some a música no fim (quando ela é cortada no meio) */
  musicFade?: boolean;
  beats: number[]; // batidas relativas ao clipe final
  texts: TextOverlay[];
  filter: FilterName;
  fit: FitMode;
  beatEffects: BeatEffect[];
  intensity: number;
  originalAudio: number;
}

export interface AudioAnalysis {
  duration: number;
  bpm: number;
  beats: number[]; // tempos absolutos na música
  beatEnergy: number[]; // 0..1, energia em cada batida
  peaks: number[]; // forma de onda para a interface (0..1)
}

export interface ClipInfo {
  name: string;
  url: string;
  duration: number;
  width: number;
  height: number;
  thumb: string;
  motion: number[]; // pontuação de movimento por amostra
  view: number[]; // 0..1 por amostra: 1 = mostra a pista; 0 = câmera virada pro painel / parada
  motionStep: number; // segundos entre amostras
  /** trechos removidos pelo usuário (segundos no vídeo de origem) */
  cuts?: [number, number][];
}
