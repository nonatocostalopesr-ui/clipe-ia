export type CoverStyle = 'impacto' | 'neon' | 'limpo' | 'noticia';

export interface CoverSettings {
  time: number; // quadro do clipe usado na capa (s)
  title: string;
  subtitle: string;
  style: CoverStyle;
  color: string; // cor de destaque
  position: 'top' | 'center' | 'bottom';
  boost: boolean; // realça contraste/cores do quadro
  inVideo: boolean; // coloca a capa no início do vídeo exportado
}

export function defaultCover(title = ''): CoverSettings {
  return { time: 1, title, subtitle: '', style: 'impacto', color: '#ff3d6e', position: 'center', boost: true, inVideo: true };
}

function wrap(c: CanvasRenderingContext2D, text: string, max: number) {
  const words = text.split(/\s+/).filter(Boolean);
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

/** Desenha a capa (thumb) a partir de um quadro capturado. */
export function renderCover(frame: HTMLCanvasElement, s: CoverSettings): HTMLCanvasElement {
  const W = frame.width;
  const H = frame.height;
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const c = out.getContext('2d')!;
  c.filter = s.boost ? 'contrast(1.18) saturate(1.3) brightness(1.03)' : 'none';
  c.drawImage(frame, 0, 0);
  c.filter = 'none';
  const k = W / 1080;

  const cy = s.position === 'top' ? H * 0.22 : s.position === 'bottom' ? H * 0.74 : H * 0.5;
  // escurece a região do texto para dar leitura
  const g = c.createLinearGradient(0, cy - H * 0.3, 0, cy + H * 0.3);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.5, 'rgba(0,0,0,0.5)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = g;
  c.fillRect(0, cy - H * 0.3, W, H * 0.6);

  const title = s.style === 'limpo' ? s.title : s.title.toUpperCase();
  const size = (s.style === 'limpo' ? 96 : 140) * k;
  c.font = `900 ${size}px system-ui, "Arial Black", sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const lines = wrap(c, title, W * 0.86);
  const lh = size * 1.02;
  const top = cy - ((lines.length - 1) * lh) / 2 - (s.subtitle ? 40 * k : 0);

  if (s.style === 'noticia' && s.subtitle) {
    // faixa de destaque acima do título
    c.font = `900 ${54 * k}px system-ui, sans-serif`;
    const tw = c.measureText(s.subtitle.toUpperCase()).width + 60 * k;
    c.fillStyle = s.color;
    c.save();
    c.translate(W / 2, top - lh * 0.95);
    c.rotate(-0.04);
    c.fillRect(-tw / 2, -42 * k, tw, 84 * k);
    c.fillStyle = '#fff';
    c.fillText(s.subtitle.toUpperCase(), 0, 4 * k);
    c.restore();
    c.font = `900 ${size}px system-ui, "Arial Black", sans-serif`;
  }

  lines.forEach((ln, i) => {
    const y = top + i * lh;
    if (s.style === 'impacto') {
      c.lineJoin = 'round';
      c.lineWidth = 26 * k;
      c.strokeStyle = '#000';
      c.strokeText(ln, 0 + W / 2, y);
      c.fillStyle = s.color;
      c.fillText(ln, W / 2 + 8 * k, y + 8 * k);
      c.fillStyle = '#fff';
      c.fillText(ln, W / 2, y);
    } else if (s.style === 'neon') {
      c.shadowColor = s.color;
      c.shadowBlur = 50 * k;
      c.lineWidth = 6 * k;
      c.strokeStyle = s.color;
      c.strokeText(ln, W / 2, y);
      c.shadowBlur = 20 * k;
      c.fillStyle = '#fff';
      c.fillText(ln, W / 2, y);
      c.shadowBlur = 0;
    } else if (s.style === 'limpo') {
      const tw = c.measureText(ln).width + 60 * k;
      c.fillStyle = '#fff';
      c.fillRect(W / 2 - tw / 2, y - lh / 2, tw, lh);
      c.fillStyle = '#111';
      c.fillText(ln, W / 2, y + 4 * k);
    } else {
      c.lineWidth = 18 * k;
      c.strokeStyle = '#000';
      c.strokeText(ln, W / 2, y);
      c.fillStyle = '#ffd60a';
      c.fillText(ln, W / 2, y);
    }
  });

  if (s.subtitle && s.style !== 'noticia') {
    const y = top + lines.length * lh + 10 * k;
    c.font = `800 ${56 * k}px system-ui, sans-serif`;
    const tw = c.measureText(s.subtitle).width + 60 * k;
    c.fillStyle = s.style === 'limpo' ? '#111' : s.color;
    c.beginPath();
    c.roundRect(W / 2 - tw / 2, y - 40 * k, tw, 80 * k, 40 * k);
    c.fill();
    c.fillStyle = '#fff';
    c.fillText(s.subtitle, W / 2, y + 2 * k);
  }
  return out;
}
