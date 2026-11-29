import { useEffect, useRef, useState } from 'react';
import type { ClipInfo } from '../lib/types';

type Range = [number, number];

const fmt = (s: number) => {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, '0')}`;
};

/** junta trechos que se encostam ou se sobrepõem */
export function mergeRanges(rs: Range[]): Range[] {
  const sorted = rs
    .map(([a, b]) => [Math.min(a, b), Math.max(a, b)] as Range)
    .filter(([a, b]) => b - a >= 0.1)
    .sort((x, y) => x[0] - y[0]);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 0.05) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out.map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100]);
}

/** trechos em que a análise achou a câmera virada pro painel */
function dashRanges(c: ClipInfo): Range[] {
  const out: Range[] = [];
  if (!c.view?.length) return out;
  let a = -1;
  c.view.forEach((v, k) => {
    const bad = v < 0.5;
    if (bad && a < 0) a = Math.max(0, (k - 0.5) * c.motionStep);
    if (!bad && a >= 0) {
      out.push([a, Math.min(c.duration, (k + 0.5) * c.motionStep)]);
      a = -1;
    }
  });
  if (a >= 0) out.push([a, c.duration]);
  return out.filter(([x, y]) => y - x >= 0.5);
}

interface Props {
  clip: ClipInfo;
  color: string;
  onChange: (cuts: Range[]) => void;
  onClose: () => void;
}

/** Ferramenta para o usuário remover trechos do vídeo (ex.: câmera virada pro painel). */
export default function ClipTrimmer({ clip, color, onChange, onClose }: Props) {
  const vRef = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState(0);
  const [a, setA] = useState<number | null>(null);
  const [b, setB] = useState<number | null>(null);
  const [skip, setSkip] = useState(true);
  const cuts = clip.cuts ?? [];
  const dash = dashRanges(clip);
  const D = Math.max(0.01, clip.duration);
  const removed = cuts.reduce((s, [x, y]) => s + y - x, 0);

  useEffect(() => {
    const v = vRef.current;
    if (!v) return;
    let raf = 0;
    const loop = () => {
      setT(v.currentTime);
      if (skip && !v.paused) {
        // na prévia, pula os trechos removidos (mostra como vai ficar)
        const c = cuts.find(([x, y]) => v.currentTime >= x && v.currentTime < y - 0.05);
        if (c) v.currentTime = Math.min(D, c[1]);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [skip, cuts, D]);

  const seek = (s: number) => {
    const v = vRef.current;
    if (v) v.currentTime = Math.max(0, Math.min(D, s));
    setT(Math.max(0, Math.min(D, s)));
  };
  const nudge = (d: number) => {
    vRef.current?.pause();
    seek(t + d);
  };

  const addCut = () => {
    if (a === null || b === null || Math.abs(b - a) < 0.1) return;
    onChange(mergeRanges([...cuts, [a, b]]));
    setA(null);
    setB(null);
  };

  const pct = (s: number) => `${(s / D) * 100}%`;

  return (
    <div className="trim-overlay" onClick={onClose}>
      <div className="trim" onClick={(e) => e.stopPropagation()}>
        <div className="trim-head">
          <b style={{ color }}>✂ Cortar trechos: {clip.name}</b>
          <button className="x" onClick={onClose} title="Fechar">
            ×
          </button>
        </div>
        <video ref={vRef} src={clip.url} playsInline controls className="trim-video" />

        <div
          className="trim-bar"
          onPointerDown={(e) => {
            const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
            seek(((e.clientX - r.left) / r.width) * D);
          }}
        >
          {dash.map(([x, y], i) => (
            <div key={`d${i}`} className="trim-dash" style={{ left: pct(x), width: pct(y - x) }} title="painel detectado" />
          ))}
          {cuts.map(([x, y], i) => (
            <div key={`c${i}`} className="trim-cut" style={{ left: pct(x), width: pct(y - x) }} />
          ))}
          {a !== null && b !== null && <div className="trim-sel" style={{ left: pct(Math.min(a, b)), width: pct(Math.abs(b - a)) }} />}
          {a !== null && <div className="trim-mark" style={{ left: pct(a) }} />}
          {b !== null && <div className="trim-mark" style={{ left: pct(b) }} />}
          <div className="trim-head-line" style={{ left: pct(t) }} />
        </div>
        <div className="trim-legend muted">
          <span>
            <i className="sw cut" /> removido
          </span>
          <span>
            <i className="sw dash" /> painel detectado
          </span>
          <span>
            {fmt(t)} / {fmt(D)}
          </span>
        </div>

        <div className="row wrap">
          <button onClick={() => nudge(-1)}>−1s</button>
          <button onClick={() => nudge(-0.1)}>−0,1</button>
          <button onClick={() => nudge(0.1)}>+0,1</button>
          <button onClick={() => nudge(1)}>+1s</button>
        </div>
        <div className="row wrap">
          <button className="trim-a" onClick={() => setA(t)}>
            [ Início {a !== null ? fmt(a) : ''}
          </button>
          <button className="trim-b" onClick={() => setB(t)}>
            Fim {b !== null ? fmt(b) : ''} ]
          </button>
          <button className="primary trim-add" disabled={a === null || b === null || Math.abs((b ?? 0) - (a ?? 0)) < 0.1} onClick={addCut}>
            ✂ Remover trecho
          </button>
        </div>

        <div className="row wrap">
          {dash.length > 0 && (
            <button className="trim-dashcut" onClick={() => onChange(mergeRanges([...cuts, ...dash]))} title="Transforma o que a análise achou de painel em cortes (depois você ajusta)">
              Cortar o painel detectado ({dash.length})
            </button>
          )}
          {cuts.length > 0 && <button onClick={() => onChange([])}>Limpar cortes</button>}
          <label className="check">
            <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} /> Prévia pulando os cortes
          </label>
        </div>

        <ul className="trim-list">
          {cuts.length === 0 && <li className="muted">Nenhum trecho removido. Marque Início e Fim e toque em Remover trecho.</li>}
          {cuts.map(([x, y], i) => (
            <li key={i}>
              <span>
                {fmt(x)} → {fmt(y)} <span className="muted">({(y - x).toFixed(1)}s)</span>
              </span>
              <button onClick={() => seek(Math.max(0, x - 1.5))}>▶ ver</button>
              <button
                onClick={() => {
                  setA(x);
                  setB(y);
                  onChange(cuts.filter((_, k) => k !== i));
                }}
                title="Volta o trecho para ajustar Início/Fim"
              >
                ajustar
              </button>
              <button className="x" onClick={() => onChange(cuts.filter((_, k) => k !== i))} title="Desfazer corte">
                ×
              </button>
            </li>
          ))}
        </ul>
        <p className="muted small">
          Fica no clipe: {fmt(D - removed)} de {fmt(D)}. No modo sem cortes, tudo o que sobrou roda inteiro, em ordem, pelo menos uma vez.
        </p>
        <button className="primary" onClick={onClose}>
          Pronto
        </button>
      </div>
    </div>
  );
}
