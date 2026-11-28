import type { ClipInfo } from './types';

function once(el: HTMLMediaElement, ev: string, timeout = 8000) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => {
      cleanup();
      resolve();
    }, timeout);
    const ok = () => {
      cleanup();
      resolve();
    };
    const err = () => {
      cleanup();
      reject(new Error('Não foi possível ler o vídeo'));
    };
    const cleanup = () => {
      clearTimeout(t);
      el.removeEventListener(ev, ok);
      el.removeEventListener('error', err);
    };
    el.addEventListener(ev, ok);
    el.addEventListener('error', err);
  });
}

/**
 * Lê um vídeo enviado: duração, tamanho, miniatura e uma "pontuação de movimento"
 * ao longo do tempo (diferença entre quadros). A pontuação é usada para escolher
 * os melhores momentos para replays e câmera lenta.
 */
export async function analyzeVideo(file: File, onProgress?: (p: number) => void): Promise<ClipInfo> {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  await once(v, 'loadedmetadata');
  const duration = isFinite(v.duration) ? v.duration : 0;
  const width = v.videoWidth;
  const height = v.videoHeight;

  const W = 32;
  const H = 32;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;

  const samples = Math.min(200, Math.max(2, Math.floor(duration / 0.5)));
  const step = duration / samples;
  const motion: number[] = [];
  let prev: Uint8ClampedArray | null = null;
  let thumb = '';

  for (let i = 0; i < samples; i++) {
    const t = Math.min(duration - 0.05, i * step + step / 2);
    v.currentTime = Math.max(0, t);
    await once(v, 'seeked', 3000);
    ctx.drawImage(v, 0, 0, W, H);
    const data = ctx.getImageData(0, 0, W, H).data;
    let diff = 0;
    if (prev) {
      for (let p = 0; p < data.length; p += 4) {
        diff += Math.abs(data[p] - prev[p]) + Math.abs(data[p + 1] - prev[p + 1]) + Math.abs(data[p + 2] - prev[p + 2]);
      }
      diff /= W * H * 3 * 255;
    }
    motion.push(diff);
    prev = new Uint8ClampedArray(data);
    if (i === Math.floor(samples / 3)) {
      const tc = document.createElement('canvas');
      const tw = 160;
      tc.width = tw;
      tc.height = Math.round((tw * height) / (width || 1)) || 90;
      tc.getContext('2d')!.drawImage(v, 0, 0, tc.width, tc.height);
      thumb = tc.toDataURL('image/jpeg', 0.7);
    }
    onProgress?.((i + 1) / samples);
  }
  if (motion.length > 1) motion[0] = motion[1];
  const max = Math.max(...motion, 1e-6);

  v.removeAttribute('src');
  v.load();

  return {
    name: file.name,
    url,
    duration,
    width,
    height,
    thumb,
    motion: motion.map((m) => m / max),
    motionStep: step,
  };
}

/** Pontuação média de movimento entre dois instantes do vídeo. */
export function motionBetween(clip: ClipInfo, a: number, b: number) {
  const i0 = Math.max(0, Math.floor(a / clip.motionStep));
  const i1 = Math.min(clip.motion.length - 1, Math.ceil(b / clip.motionStep));
  let s = 0;
  let n = 0;
  for (let i = i0; i <= i1; i++) {
    s += clip.motion[i];
    n++;
  }
  return n ? s / n : 0;
}
