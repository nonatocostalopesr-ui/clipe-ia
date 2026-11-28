/** Ferramentas para editar a música: decodificar, cortar um pedaço e salvar em WAV. */

export async function decode(file: Blob): Promise<AudioBuffer> {
  const ctx = new AudioContext();
  try {
    return await ctx.decodeAudioData(await file.arrayBuffer());
  } finally {
    void ctx.close();
  }
}

/** Remove o trecho [a, b] (segundos) com uma emenda suave (crossfade) para não estalar. */
export function cutRange(buf: AudioBuffer, a: number, b: number, fadeSec = 0.012): AudioBuffer {
  const sr = buf.sampleRate;
  const i0 = Math.max(0, Math.floor(Math.min(a, b) * sr));
  const i1 = Math.min(buf.length, Math.floor(Math.max(a, b) * sr));
  const fade = Math.min(Math.floor(fadeSec * sr), i0, buf.length - i1);
  const len = buf.length - (i1 - i0);
  const out = new AudioBuffer({ length: len, numberOfChannels: buf.numberOfChannels, sampleRate: sr });
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const src = buf.getChannelData(ch);
    const dst = out.getChannelData(ch);
    dst.set(src.subarray(0, i0), 0);
    dst.set(src.subarray(i1), i0);
    // crossfade: mistura o fim antes do corte com o começo depois do corte
    for (let k = 0; k < fade; k++) {
      const g = k / fade;
      dst[i0 - fade + k] = src[i0 - fade + k] * (1 - g) + src[i1 - fade + k] * g;
    }
  }
  return out;
}

/** Converte para WAV 16 bits. */
export function toWav(buf: AudioBuffer): Blob {
  const nch = buf.numberOfChannels;
  const sr = buf.sampleRate;
  const len = buf.length;
  const data = new DataView(new ArrayBuffer(44 + len * nch * 2));
  const w = (o: number, s: string) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  data.setUint32(4, 36 + len * nch * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, nch, true);
  data.setUint32(24, sr, true);
  data.setUint32(28, sr * nch * 2, true);
  data.setUint16(32, nch * 2, true);
  data.setUint16(34, 16, true);
  w(36, 'data');
  data.setUint32(40, len * nch * 2, true);
  const chans = Array.from({ length: nch }, (_, c) => buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < nch; c++) {
      const v = Math.max(-1, Math.min(1, chans[c][i]));
      data.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([data], { type: 'audio/wav' });
}

let previewCtx: AudioContext | null = null;
let previewSrc: AudioBufferSourceNode | null = null;

/** Toca um pedaço do buffer (para ouvir antes/depois do corte). */
export function playSegment(buf: AudioBuffer, from: number, to: number) {
  stopPreview();
  previewCtx ??= new AudioContext();
  void previewCtx.resume();
  const s = previewCtx.createBufferSource();
  s.buffer = buf;
  s.connect(previewCtx.destination);
  s.start(0, Math.max(0, from), Math.max(0.05, to - from));
  previewSrc = s;
}

export function stopPreview() {
  try {
    previewSrc?.stop();
  } catch {
    /* já parou */
  }
  previewSrc = null;
}

/** Desenha a forma de onda de [from, to] com a seleção [a, b] destacada. */
export function drawZoomWave(canvas: HTMLCanvasElement, buf: AudioBuffer, from: number, to: number, a: number, b: number) {
  const c = canvas.getContext('2d')!;
  const W = (canvas.width = canvas.clientWidth * devicePixelRatio || 600);
  const H = (canvas.height = canvas.clientHeight * devicePixelRatio || 120);
  c.fillStyle = '#0d0f14';
  c.fillRect(0, 0, W, H);
  const sr = buf.sampleRate;
  const d = buf.getChannelData(0);
  const x = (t: number) => ((t - from) / (to - from)) * W;
  c.fillStyle = '#ff3d6e44';
  c.fillRect(x(Math.min(a, b)), 0, x(Math.max(a, b)) - x(Math.min(a, b)), H);
  c.strokeStyle = '#3dd6ff';
  c.beginPath();
  for (let px = 0; px < W; px++) {
    const t0 = from + (px / W) * (to - from);
    const t1 = from + ((px + 1) / W) * (to - from);
    let mn = 0;
    let mx = 0;
    for (let i = Math.floor(t0 * sr); i < Math.floor(t1 * sr) && i < d.length; i++) {
      if (i < 0) continue;
      mn = Math.min(mn, d[i]);
      mx = Math.max(mx, d[i]);
    }
    c.moveTo(px + 0.5, H / 2 - mx * H * 0.48);
    c.lineTo(px + 0.5, H / 2 - mn * H * 0.48);
  }
  c.stroke();
  // marcas de 0,1 s
  c.fillStyle = '#8b93a7';
  c.font = `${10 * devicePixelRatio}px system-ui`;
  for (let t = Math.ceil(from * 10) / 10; t < to; t += 0.1) {
    const xx = x(t);
    c.fillRect(xx, H - 6, 1, 6);
    if (Math.round(t * 10) % 5 === 0) c.fillText(t.toFixed(1) + 's', xx + 2, H - 8);
  }
  c.fillStyle = '#ff3d6e';
  c.fillRect(x(a) - 1, 0, 2, H);
  c.fillRect(x(b) - 1, 0, 2, H);
}
