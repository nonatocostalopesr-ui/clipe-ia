import type { AudioAnalysis } from './types';

/**
 * Analisa a música: detecta o andamento (BPM), as batidas e a energia de cada batida.
 * Envelope de ataques (energia em log, com ênfase nos graves) + rastreamento de batidas
 * por programação dinâmica (método de Ellis).
 */
export async function analyzeAudio(file: Blob): Promise<AudioAnalysis> {
  const ctx = new AudioContext();
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  void ctx.close();

  const sr = buf.sampleRate;
  const len = buf.length;
  const mono = new Float32Array(len);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += d[i] / buf.numberOfChannels;
  }

  const hop = 512;
  const win = 1024;
  const nFrames = Math.max(1, Math.floor((len - win) / hop));
  const fps = sr / hop;

  // passa-baixa simples para destacar bumbo/grave
  const low = new Float32Array(len);
  const a = Math.exp((-2 * Math.PI * 150) / sr);
  let y = 0;
  for (let i = 0; i < len; i++) {
    y = (1 - a) * mono[i] + a * y;
    low[i] = y;
  }

  const eFull = new Float32Array(nFrames);
  const eLow = new Float32Array(nFrames);
  for (let f = 0; f < nFrames; f++) {
    let s = 0;
    let sl = 0;
    const o = f * hop;
    for (let i = 0; i < win; i++) {
      const v = mono[o + i];
      const l = low[o + i];
      s += v * v;
      sl += l * l;
    }
    eFull[f] = Math.log(1e-6 + s / win);
    eLow[f] = Math.log(1e-6 + sl / win);
  }

  // envelope de ataques
  const onset = new Float32Array(nFrames);
  for (let f = 1; f < nFrames; f++) {
    onset[f] = Math.max(0, eFull[f] - eFull[f - 1]) + 1.5 * Math.max(0, eLow[f] - eLow[f - 1]);
  }
  // remove a média móvel e normaliza
  const w = Math.round(fps * 0.5);
  const env = new Float32Array(nFrames);
  let acc = 0;
  for (let f = 0; f < nFrames; f++) {
    acc += onset[f];
    if (f >= w) acc -= onset[f - w];
    const mean = acc / Math.min(f + 1, w);
    env[f] = Math.max(0, onset[f] - mean);
  }
  let sd = 0;
  for (let f = 0; f < nFrames; f++) sd += env[f] * env[f];
  sd = Math.sqrt(sd / nFrames) || 1;
  for (let f = 0; f < nFrames; f++) env[f] /= sd;

  // andamento por autocorrelação, com preferência por ~120 BPM
  const minLag = Math.floor((fps * 60) / 180);
  const maxLag = Math.ceil((fps * 60) / 70);
  let bestLag = Math.round((fps * 60) / 120);
  let bestScore = -Infinity;
  const ac: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let f = lag; f < nFrames; f++) s += env[f] * env[f - lag];
    s /= nFrames - lag;
    ac[lag] = s;
    const bpm = (fps * 60) / lag;
    const weight = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    if (s * weight > bestScore) {
      bestScore = s * weight;
      bestLag = lag;
    }
  }
  // refinamento parabólico
  let period = bestLag;
  const y0 = ac[bestLag - 1];
  const y2 = ac[bestLag + 1];
  if (y0 !== undefined && y2 !== undefined) {
    const den = y0 - 2 * ac[bestLag] + y2;
    if (den !== 0) period = bestLag + (0.5 * (y0 - y2)) / den;
  }
  const bpm = (fps * 60) / period;

  // rastreamento de batidas por programação dinâmica
  const alpha = 100;
  const score = new Float32Array(nFrames);
  const back = new Int32Array(nFrames).fill(-1);
  for (let f = 0; f < nFrames; f++) {
    let best = 0;
    let arg = -1;
    const from = Math.round(f - 2 * period);
    const to = Math.round(f - period / 2);
    for (let j = Math.max(0, from); j <= to; j++) {
      const lr = Math.log((f - j) / period);
      const v = score[j] - alpha * lr * lr;
      if (v > best || arg < 0) {
        best = v;
        arg = j;
      }
    }
    score[f] = env[f] + (arg >= 0 ? best : 0);
    back[f] = arg;
  }
  // começa do melhor ponto no final
  let f = nFrames - 1;
  let bestEnd = -Infinity;
  for (let i = Math.max(0, nFrames - Math.round(period)); i < nFrames; i++) {
    if (score[i] > bestEnd) {
      bestEnd = score[i];
      f = i;
    }
  }
  const frames: number[] = [];
  while (f >= 0) {
    frames.push(f);
    f = back[f];
  }
  frames.reverse();
  let beats = frames.map((fr) => (fr * hop + win / 2) / sr);
  if (beats.length < 4) {
    const p = 60 / (bpm || 120);
    beats = [];
    for (let t = 0; t < buf.duration; t += p) beats.push(t);
  }

  // energia RMS em volta de cada batida (para achar refrão / drop)
  const rmsAt = (t: number) => {
    const c = Math.floor(t * sr);
    const half = Math.floor(sr * 0.25);
    let s = 0;
    let n = 0;
    for (let i = Math.max(0, c - half); i < Math.min(len, c + half); i += 8) {
      s += mono[i] * mono[i];
      n++;
    }
    return Math.sqrt(s / Math.max(1, n));
  };
  const raw = beats.map(rmsAt);
  // suaviza em 8 batidas para pegar seções
  const smooth = raw.map((_, i) => {
    let s = 0;
    let n = 0;
    for (let k = i - 4; k <= i + 4; k++) {
      if (k >= 0 && k < raw.length) {
        s += raw[k];
        n++;
      }
    }
    return s / n;
  });
  const sorted = [...smooth].sort((x, z) => x - z);
  const lo = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  const hi = sorted[Math.floor(sorted.length * 0.95)] ?? 1;
  const beatEnergy = smooth.map((v) => Math.min(1, Math.max(0, (v - lo) / (hi - lo || 1))));

  // forma de onda
  const buckets = 1200;
  const peaks: number[] = [];
  const step = Math.floor(len / buckets) || 1;
  let maxPeak = 0;
  for (let b = 0; b < buckets; b++) {
    let m = 0;
    for (let i = b * step; i < Math.min(len, (b + 1) * step); i += 4) m = Math.max(m, Math.abs(mono[i]));
    peaks.push(m);
    maxPeak = Math.max(maxPeak, m);
  }

  return {
    duration: buf.duration,
    bpm: Math.round(bpm * 10) / 10,
    beats,
    beatEnergy,
    peaks: peaks.map((p) => p / (maxPeak || 1)),
  };
}
