import { useMemo, useRef } from 'react';
import type { AudioAnalysis, ClipInfo, Timeline } from '../lib/types';

const COLORS = ['#ff3d6e', '#3dd6ff', '#ffd60a', '#7cff6b', '#b06bff', '#ff9f3d', '#3dffb5', '#ff6bd5'];
export const clipColor = (i: number) => COLORS[i % COLORS.length];

interface Props {
  timeline: Timeline;
  audio: AudioAnalysis | null;
  clips: ClipInfo[];
  time: number;
  selected: number;
  zoom: number;
  onSeek: (t: number) => void;
  onSelect: (i: number) => void;
}

export function TimelineView({ timeline, audio, clips, time, selected, zoom, onSeek, onSelect }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const pps = 40 * zoom; // pixels por segundo
  const width = Math.max(timeline.duration * pps, 300);

  const wave = useMemo(() => {
    if (!audio) return '';
    const n = audio.peaks.length;
    const a = Math.floor((timeline.musicStart / audio.duration) * n);
    const b = Math.ceil(((timeline.musicStart + timeline.duration) / audio.duration) * n);
    const slice = audio.peaks.slice(a, b);
    if (!slice.length) return '';
    const pts = slice.map((p, i) => `${(i / slice.length) * 1000},${50 - p * 46}`);
    const bottom = slice.map((p, i) => `${(i / slice.length) * 1000},${50 + p * 46}`).reverse();
    return `M${pts.join(' L')} L${bottom.join(' L')} Z`;
  }, [audio, timeline.musicStart, timeline.duration]);

  const seekFromEvent = (e: React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    onSeek(Math.max(0, Math.min(timeline.duration, (e.clientX - r.left) / pps)));
  };

  const ticks: number[] = [];
  const tickStep = zoom < 0.6 ? 10 : zoom < 1.5 ? 5 : 1;
  for (let t = 0; t <= timeline.duration; t += tickStep) ticks.push(t);

  return (
    <div className="timeline-scroll">
      <div className="timeline" ref={ref} style={{ width }} onMouseDown={seekFromEvent}>
        <div className="ruler">
          {ticks.map((t) => (
            <span key={t} style={{ left: t * pps }}>
              {Math.floor(t / 60)}:{String(Math.floor(t % 60)).padStart(2, '0')}
            </span>
          ))}
        </div>
        <div className="track video-track">
          {timeline.segments.map((s, i) => (
            <div
              key={s.id + i}
              className={`seg ${i === selected ? 'sel' : ''} ${s.replay ? 'replay' : ''}`}
              style={{
                left: s.start * pps,
                width: Math.max(2, s.duration * pps - 2),
                borderColor: clipColor(s.clip),
                backgroundImage: clips[s.clip]?.thumb ? `url(${clips[s.clip].thumb})` : undefined,
              }}
              title={`${clips[s.clip]?.name ?? ''} • ${Math.floor(s.srcStart / 60)}:${String(Math.floor(s.srcStart % 60)).padStart(2, '0')} do vídeo • ${s.speed}x${s.replay ? ' • REPLAY' : ''}${s.long ? ' • plano longo' : ''}`}
              data-src={`${s.clip}:${s.srcStart.toFixed(2)}:${(s.srcStart + s.duration * s.speed).toFixed(2)}:${s.replay ? 1 : 0}`}
              onMouseDown={(e) => {
                e.stopPropagation();
                onSelect(i);
                seekFromEvent(e);
              }}
            >
              <div className="seg-tag" style={{ background: clipColor(s.clip) }}>
                {s.long ? '🎥 ' : ''}
                {s.replay ? '⟲' : s.speed < 1 ? '🐢' : s.speed > 1 ? '⚡' : ''}
                {s.speed !== 1 ? `${s.speed}x` : ''}
              </div>
              {s.effects.length > 0 && <div className="seg-fx">{s.effects.length}fx</div>}
            </div>
          ))}
        </div>
        <div className="track text-track">
          {timeline.texts.map((t, i) => (
            <div key={i} className="txt" style={{ left: t.start * pps, width: t.duration * pps }}>
              T {t.text}
            </div>
          ))}
        </div>
        <div className="track audio-track">
          <svg viewBox="0 0 1000 100" preserveAspectRatio="none" width={width} height="100%">
            <path d={wave} fill="#3dd6ff55" stroke="#3dd6ff" strokeWidth="0.5" />
          </svg>
          {timeline.beats.map((b, i) => (
            <i key={i} className="beat" style={{ left: b * pps }} />
          ))}
        </div>
        <div className="playhead" style={{ left: time * pps }} />
      </div>
    </div>
  );
}
