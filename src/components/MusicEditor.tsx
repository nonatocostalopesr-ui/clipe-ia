import { useEffect, useRef, useState } from 'react';
import { cutRange, drawZoomWave, playSegment, stopPreview } from '../lib/audioEdit';

interface Props {
  buffer: AudioBuffer;
  cursor: number; // tempo atual na música (s)
  onApply: (b: AudioBuffer) => Promise<void> | void;
  downloadUrl: string | null;
  downloadName: string;
}

const r2 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Corta um pedacinho da música (ex.: uma sílaba). Mostra a forma de onda ampliada,
 * deixa ajustar o início/fim em centésimos e ouvir antes e depois do corte.
 */
export function MusicEditor({ buffer, cursor, onApply, downloadUrl, downloadName }: Props) {
  const [a, setA] = useState(() => r2(cursor));
  const [b, setB] = useState(() => r2(cursor + 0.15));
  const [center, setCenter] = useState(cursor);
  const [span, setSpan] = useState(2);
  const ref = useRef<HTMLCanvasElement>(null);
  const dur = buffer.duration;
  const from = Math.max(0, center - span / 2);
  const to = Math.min(dur, from + span);

  useEffect(() => {
    if (ref.current) drawZoomWave(ref.current, buffer, from, to, a, b);
  }, [buffer, from, to, a, b]);
  useEffect(() => () => stopPreview(), []);

  const lo = Math.min(a, b);
  const hi = Math.max(a, b);

  const clickWave = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = r2(from + ((e.clientX - r.left) / r.width) * (to - from));
    // clique perto do início move A, senão move B
    if (Math.abs(t - a) <= Math.abs(t - b)) setA(t);
    else setB(t);
  };

  const nudge = (which: 'a' | 'b', d: number) => (which === 'a' ? setA((v) => r2(Math.max(0, v + d))) : setB((v) => r2(Math.min(dur, v + d))));

  return (
    <div className="music-editor">
      <p className="muted">
        Para trocar uma sílaba (ex.: “uma” → “um”): vá até a frase, toque em “Ir para o cursor”, marque o início (A) e o fim (B) só do pedacinho a tirar, ouça e aplique.
      </p>
      <div className="row">
        <button onClick={() => setCenter(cursor)}>⌖ Ir para o cursor ({cursor.toFixed(1)}s)</button>
        <label className="field" style={{ flex: 1 }}>
          <span>Zoom: {span.toFixed(1)}s</span>
          <input type="range" min={0.5} max={8} step={0.1} value={span} onChange={(e) => setSpan(+e.target.value)} />
        </label>
      </div>
      <canvas ref={ref} className="zoom-wave" onClick={clickWave} />
      <label className="field">
        <span>Posição na música: {center.toFixed(2)}s (arraste para achar a frase e toque em “Ouvir a janela”)</span>
        <input type="range" min={0} max={dur} step={0.01} value={center} onChange={(e) => setCenter(+e.target.value)} />
      </label>
      <div className="grid2">
        <div className="ab">
          <b>A (início) {a.toFixed(2)}s</b>
          <div className="row">
            <button onClick={() => nudge('a', -0.01)}>−</button>
            <button onClick={() => setA(r2(cursor))}>cursor</button>
            <button onClick={() => nudge('a', 0.01)}>+</button>
          </div>
        </div>
        <div className="ab">
          <b>B (fim) {b.toFixed(2)}s</b>
          <div className="row">
            <button onClick={() => nudge('b', -0.01)}>−</button>
            <button onClick={() => setB(r2(cursor))}>cursor</button>
            <button onClick={() => nudge('b', 0.01)}>+</button>
          </div>
        </div>
      </div>
      <small className="muted">Trecho selecionado: {((hi - lo) * 1000).toFixed(0)} ms</small>
      <div className="grid2">
        <button onClick={() => playSegment(buffer, from, to)}>▶ Ouvir a janela</button>
        <button
          onClick={() => {
            const m = r2((from + to) / 2);
            setA(m);
            setB(r2(Math.min(dur, m + 0.15)));
          }}
        >
          ⇥ A/B no meio da janela
        </button>
        <button onClick={() => playSegment(buffer, lo - 1.5, hi + 1)}>▶ Ouvir original</button>
        <button onClick={() => playSegment(cutRange(buffer, lo, hi), lo - 1.5, lo + 1)}>▶ Ouvir com corte</button>
        <button onClick={() => playSegment(buffer, lo, hi)}>▶ Só o pedaço</button>
        <button onClick={stopPreview}>■ Parar</button>
      </div>
      <button className="primary" disabled={hi - lo < 0.01} onClick={() => onApply(cutRange(buffer, lo, hi))}>
        ✂ Aplicar corte na música
      </button>
      {downloadUrl && (
        <a className="button" href={downloadUrl} download={downloadName}>
          ⬇ Baixar música editada (WAV)
        </a>
      )}
    </div>
  );
}
