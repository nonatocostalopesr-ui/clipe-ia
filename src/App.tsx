import { useCallback, useEffect, useRef, useState } from 'react';
import { Engine } from './lib/engine';
import { analyzeAudio } from './lib/audio';
import { analyzeVideo } from './lib/video';
import { buildTimeline, keptRuns, reflow } from './lib/planner';
import ClipTrimmer from './components/ClipTrimmer';
import { EFFECT_LABEL, FILTER_LABEL, generatePromptLocal, parsePromptLocal, recipeToPrompt, TRANSITION_LABEL } from './lib/recipe';
import { defaultCover, renderCover, type CoverSettings, type CoverStyle } from './lib/cover';
import { BEAT_EFFECTS, EFFECTS, FILTERS, TRANSITIONS, type AudioAnalysis, type ClipInfo, type EditRecipe, type FitMode, type Segment, type TextOverlay, type Timeline } from './lib/types';
import { clipColor, TimelineView } from './components/TimelineView';
import { MusicEditor } from './components/MusicEditor';
import { decode, toWav } from './lib/audioEdit';

const safeName = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\d-]+/g, '_')
    .slice(0, 40) || 'clipe';
const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k) ?? '';
    } catch {
      return '';
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* sem armazenamento */
    }
  },
};

const EXAMPLE =
  'Clipe de ação da minha entrega de moto perto da Fernão Dias, gravação da ida. Quero replays em câmera lenta nas ultrapassagens, cortes no ritmo da batida, zoom e tremida no drop, visual cinematográfico, título "ENTREGA NA FERNÃO DIAS".';

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);

  const [clips, setClips] = useState<ClipInfo[]>([]);
  const [musicName, setMusicName] = useState('');
  const [audio, setAudio] = useState<AudioAnalysis | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const [description, setDescription] = useState(store.get('clipe.desc') || '');
  const [prompt, setPrompt] = useState(store.get('clipe.prompt') || '');
  const [apiKey, setApiKey] = useState(store.get('clipe.key'));
  const [useClaude, setUseClaude] = useState(!!store.get('clipe.key'));

  const [recipe, setRecipe] = useState<EditRecipe | null>(null);
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [selected, setSelected] = useState(-1);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [tab, setTab] = useState<'ajustes' | 'trecho' | 'capa' | 'exportar'>('ajustes');

  const [cover, setCover] = useState<CoverSettings>(defaultCover());
  const [coverUrl, setCoverUrl] = useState('');
  const coverCanvas = useRef<HTMLCanvasElement | null>(null);

  const [exportRes, setExportRes] = useState<'720' | '1080'>('1080');
  const [exportProgress, setExportProgress] = useState(-1);
  const [exported, setExported] = useState<{ url: string; name: string } | null>(null);
  const cancelRef = useRef({ cancel: false });

  // botão "Instalar app" (Android/Chrome/Edge)
  const [installEvt, setInstallEvt] = useState<(Event & { prompt: () => Promise<void> }) | null>(null);
  useEffect(() => {
    const h = (e: Event) => {
      e.preventDefault();
      setInstallEvt(e as Event & { prompt: () => Promise<void> });
    };
    window.addEventListener('beforeinstallprompt', h);
    return () => window.removeEventListener('beforeinstallprompt', h);
  }, []);

  // ---------- motor ----------
  useEffect(() => {
    const e = new Engine(canvasRef.current!);
    engineRef.current = e;
    let last = 0;
    e.onTime = (t) => {
      const now = performance.now();
      if (now - last > 66) {
        last = now;
        setTime(t);
      }
    };
    e.onEnded = () => {
      setPlaying(false);
      setSyncIdx(-1);
    };
    return () => e.destroy();
  }, []);

  useEffect(() => {
    engineRef.current?.setClips(clips);
  }, [clips]);
  useEffect(() => {
    engineRef.current?.setTimeline(timeline);
  }, [timeline]);

  useEffect(() => store.set('clipe.desc', description), [description]);
  useEffect(() => store.set('clipe.prompt', prompt), [prompt]);
  useEffect(() => store.set('clipe.key', apiKey), [apiKey]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError('');
    try {
      await fn();
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  // ---------- uploads ----------
  const onMusic = (f: File | undefined) => {
    if (!f) return;
    void run('Analisando a música e detectando as batidas…', async () => {
      const url = URL.createObjectURL(f);
      engineRef.current?.setMusic(url);
      setMusicName(f.name);
      setEditedUrl(null);
      setAudio(await analyzeAudio(f));
      setMusicBuf(await decode(f));
    });
  };

  // ---------- editar a música (cortar sílaba) ----------
  const [musicBuf, setMusicBuf] = useState<AudioBuffer | null>(null);
  const [editedUrl, setEditedUrl] = useState<string | null>(null);
  const [showMusicEdit, setShowMusicEdit] = useState(false);
  const applyMusicCut = (buf: AudioBuffer) =>
    run('Aplicando o corte na música…', async () => {
      const blob = toWav(buf);
      const url = URL.createObjectURL(blob);
      engineRef.current?.pause();
      setPlaying(false);
      engineRef.current?.setMusic(url);
      setMusicBuf(buf);
      setEditedUrl(url);
      const a = await analyzeAudio(blob);
      setAudio(a);
      if (recipe) {
        // remonta mantendo os textos/letra que já estavam no clipe
        const tl = buildTimeline(recipe, a, clips);
        setTimeline({ ...tl, texts: timeline?.texts ?? tl.texts });
      }
    });

  const onVideos = (files: FileList | null) => {
    if (!files?.length) return;
    const list = Array.from(files);
    void run('Lendo os vídeos…', async () => {
      const out: ClipInfo[] = [];
      for (let i = 0; i < list.length; i++) {
        out.push(
          await analyzeVideo(list[i], (p) => setBusy(`Analisando movimento do vídeo ${i + 1}/${list.length}… ${Math.round(p * 100)}%`)),
        );
      }
      setClips((c) => [...c, ...out]);
    });
  };

  const [trimIdx, setTrimIdx] = useState(-1);
  const setClipCuts = (i: number, cuts: [number, number][]) => {
    const next = clips.map((c, k) => (k === i ? { ...c, cuts } : c));
    setClips(next);
    if (recipe) {
      // remonta com os cortes novos, mantendo a letra/textos já ajustados
      const tl = buildTimeline(recipe, audio, next);
      setTimeline({ ...tl, texts: timeline?.texts ?? tl.texts });
      engineRef.current?.pause();
      setPlaying(false);
    }
  };

  const removeClip = (i: number) => {
    setTrimIdx(-1);
    setClips((c) => c.filter((_, k) => k !== i));
    setTimeline(null);
  };

  const ctx = () => ({ clips: clips.map((c) => ({ name: c.name, duration: c.duration })), bpm: audio?.bpm, songDuration: audio?.duration });

  // ---------- IA ----------
  const genPrompt = () =>
    run(useClaude ? 'A IA (Claude) está escrevendo o prompt de edição…' : 'Gerando o prompt de edição…', async () => {
      const text = description.trim() || EXAMPLE;
      if (!description.trim()) setDescription(EXAMPLE);
      const p = useClaude && apiKey ? await (await import('./lib/claude')).generatePromptClaude(apiKey, text, ctx()) : generatePromptLocal(text, ctx());
      setPrompt(p);
    });

  const makeEdit = (seed = Math.floor(Math.random() * 1e6)) =>
    run(useClaude ? 'A IA (Claude) está montando a edição…' : 'Montando a edição…', async () => {
      if (!clips.length) throw new Error('Envie pelo menos um vídeo.');
      const p = prompt.trim() || generatePromptLocal(description || EXAMPLE, ctx());
      if (!prompt.trim()) setPrompt(p);
      const r = useClaude && apiKey ? await (await import('./lib/claude')).planWithClaude(apiKey, p, ctx(), seed) : { ...parsePromptLocal(p), seed };
      applyRecipe(r);
    });

  const applyRecipe = useCallback(
    (r: EditRecipe) => {
      setRecipe(r);
      const tl = buildTimeline(r, audio, clips);
      setTimeline(tl);
      setSelected(-1);
      const extra = r.texts.find((t) => t.at === 'spread')?.text ?? '';
      setCover((c) => ({ ...c, title: c.title || r.title, subtitle: c.subtitle || extra, time: Math.min(tl.duration / 3, Math.max(0.5, c.time)) }));
      engineRef.current?.pause();
      setPlaying(false);
      engineRef.current?.seek(0);
    },
    [audio, clips],
  );

  const remix = () => recipe && applyRecipe({ ...recipe, seed: Math.floor(Math.random() * 1e6) });
  const updateRecipe = (patch: Partial<EditRecipe>) => recipe && applyRecipe({ ...recipe, ...patch });
  const updateTl = (patch: Partial<Timeline>) => timeline && setTimeline({ ...timeline, ...patch });

  // ---------- transporte ----------
  const togglePlay = async () => {
    const e = engineRef.current!;
    if (e.playing) {
      e.pause();
      setPlaying(false);
    } else {
      await e.play();
      setPlaying(e.playing);
    }
  };
  const seek = (t: number) => {
    engineRef.current?.seek(t);
    setTime(t);
  };

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if ((ev.target as HTMLElement).closest('input,textarea,select')) return;
      if (ev.code === 'Space') {
        ev.preventDefault();
        void togglePlay();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---------- edição de trechos ----------
  const seg = timeline && selected >= 0 ? timeline.segments[selected] : null;
  const updateSeg = (patch: Partial<Segment>, re = false) => {
    if (!timeline || selected < 0) return;
    const segments = timeline.segments.map((s, i) => (i === selected ? { ...s, ...patch } : s));
    const next = { ...timeline, segments };
    setTimeline(re ? reflow(next) : next);
  };
  const segAction = (kind: 'delete' | 'replay' | 'split' | 'dup') => {
    if (!timeline || selected < 0) return;
    const s = timeline.segments[selected];
    let segs = [...timeline.segments];
    if (kind === 'delete') segs.splice(selected, 1);
    if (kind === 'dup') segs.splice(selected + 1, 0, { ...s, id: s.id + 'd' + Date.now() });
    if (kind === 'replay') {
      const dur = Math.min(3, s.duration * 2);
      segs.splice(selected + 1, 0, {
        ...s,
        id: s.id + 'r' + Date.now(),
        replay: true,
        speed: 0.4,
        duration: dur,
        srcStart: Math.max(0, s.srcStart + s.duration * s.speed - dur * 0.4),
        transition: 'flash',
        effects: ['kenburns'],
      });
    }
    if (kind === 'split') {
      const lt = time - s.start;
      if (lt < 0.1 || lt > s.duration - 0.1) return;
      segs.splice(selected, 1, { ...s, duration: lt }, { ...s, id: s.id + 's' + Date.now(), duration: s.duration - lt, srcStart: s.srcStart + lt * s.speed, transition: 'cut' });
    }
    if (!segs.length) return;
    setTimeline(reflow({ ...timeline, segments: segs }));
    setSelected(Math.min(selected, segs.length - 1));
  };

  // ---------- letra: marcar o tempo de cada frase tocando um botão ----------
  const [syncIdx, setSyncIdx] = useState(-1);
  const lyricIdx = timeline ? timeline.texts.map((t, i) => (t.style === 'lyric' ? i : -1)).filter((i) => i >= 0) : [];
  const startSync = async () => {
    if (!timeline || !lyricIdx.length) return;
    seek(0);
    setSyncIdx(0);
    await engineRef.current!.play();
    setPlaying(true);
  };
  const markLyric = () => {
    if (!timeline || syncIdx < 0) return;
    const t = engineRef.current!.time;
    const texts = timeline.texts.map((x) => ({ ...x }));
    const cur = texts[lyricIdx[syncIdx]];
    cur.start = +t.toFixed(2);
    cur.at = 'time';
    cur.duration = Math.max(2.5, 1.2 + cur.text.split(/\s+/).length * 0.55);
    if (syncIdx > 0) {
      const prev = texts[lyricIdx[syncIdx - 1]];
      prev.duration = +Math.max(0.6, t - prev.start - 0.05).toFixed(2);
    }
    updateTl({ texts });
    setSyncIdx(syncIdx + 1 < lyricIdx.length ? syncIdx + 1 : -1);
  };

  // ---------- textos ----------
  const setText = (i: number, patch: Partial<TextOverlay>) => updateTl({ texts: timeline!.texts.map((t, k) => (k === i ? { ...t, ...patch } : t)) });

  // ---------- capa ----------
  const makeCover = () =>
    run('Gerando a capa…', async () => {
      const e = engineRef.current!;
      setPlaying(false);
      const frame = await e.captureFrame(cover.time, 1080, 1920);
      const c = renderCover(frame, cover);
      coverCanvas.current = c;
      setCoverUrl(c.toDataURL('image/jpeg', 0.92));
    });
  const coverFromPlayhead = () => setCover((c) => ({ ...c, time }));
  useEffect(() => {
    if (tab === 'capa' && timeline && !coverUrl) void makeCover();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, timeline]);

  // ---------- exportar ----------
  const doExport = () =>
    run('', async () => {
      const e = engineRef.current!;
      cancelRef.current = { cancel: false };
      setExported(null);
      let coverImg: HTMLCanvasElement | null = null;
      const [w, h] = exportRes === '1080' ? [1080, 1920] : [720, 1280];
      if (cover.inVideo) {
        const frame = await e.captureFrame(cover.time, w, h);
        coverImg = renderCover(frame, cover);
      }
      setExportProgress(0);
      setPlaying(true);
      const res = await e.exportVideo({ width: w, height: h, fps: 30, onProgress: setExportProgress, signal: cancelRef.current, cover: coverImg, coverSeconds: 0.4 });
      setPlaying(false);
      setExportProgress(-1);
      if (res) {
        const name = `${safeName(recipe?.title || 'clipe')}.${res.ext}`;
        setExported({ url: URL.createObjectURL(res.blob), name });
      }
    });

  const hasMedia = clips.length > 0;

  return (
    <div className="app">
      <header>
        <div className="logo">
          <span className="dot">▶</span> Clipe<b>IA</b>
        </div>
        <div className="sub">Editor de clipes musicais verticais com IA</div>
        <div className="spacer" />
        {installEvt && (
          <button
            className="primary"
            onClick={async () => {
              await installEvt.prompt();
              setInstallEvt(null);
            }}
          >
            📲 Instalar app
          </button>
        )}
        {audio && (
          <div className="chip">
            ♪ {audio.bpm} BPM • {fmt(audio.duration)}
          </div>
        )}
      </header>

      <main>
        {/* ---------- coluna esquerda: mídia + IA ---------- */}
        <section className="panel left">
          <h2>
            <span className="n">1</span> Mídia
          </h2>
          <label className={`drop ${musicName ? 'ok' : ''}`}>
            <input type="file" accept="audio/*,.mp3,.wav,.m4a" onChange={(e) => onMusic(e.target.files?.[0])} />
            <b>🎵 Música do Suno</b>
            <span>{musicName || 'MP3 / WAV — a batida guia os cortes'}</span>
          </label>
          {musicBuf && (
            <button className="link" onClick={() => setShowMusicEdit((v) => !v)}>
              ✂ {showMusicEdit ? 'Fechar edição da música' : 'Editar música (cortar sílaba/trecho)'}
            </button>
          )}
          {musicBuf && showMusicEdit && (
            <MusicEditor
              buffer={musicBuf}
              cursor={(timeline?.musicStart ?? 0) + time}
              onApply={applyMusicCut}
              downloadUrl={editedUrl}
              downloadName={`${safeName(musicName.replace(/\.[^.]+$/, ''))}_editada.wav`}
            />
          )}
          <label className="drop">
            <input type="file" accept="video/*" multiple onChange={(e) => onVideos(e.target.files)} />
            <b>🎬 Vídeos</b>
            <span>Dashcam, celular, GoPro… pode enviar vários</span>
          </label>
          {clips.length > 0 && (
            <ul className="clips">
              {clips.map((c, i) => (
                <li key={c.url}>
                  <img src={c.thumb} alt="" style={{ borderColor: clipColor(i) }} />
                  <div>
                    <b>{c.name}</b>
                    <span>
                      {fmt(c.duration)} • {c.width}×{c.height}
                      {c.view?.length ? ` • pista visível ${Math.round((c.view.filter((v) => v >= 0.5).length / c.view.length) * 100)}%` : ''}
                      {c.cuts?.length ? ` • ✂ ${c.cuts.length} corte(s), −${fmt(c.cuts.reduce((s, [a, b]) => s + b - a, 0))}` : ''}
                    </span>
                  </div>
                  <button className="cut-btn" onClick={() => setTrimIdx(i)} title="Cortar trechos deste vídeo">
                    ✂ Cortar
                  </button>
                  <button className="x" onClick={() => removeClip(i)} title="Remover">
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}

          <h2>
            <span className="n">2</span> Descreva o clipe
          </h2>
          <textarea rows={5} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={EXAMPLE} />
          <div className="ai-mode">
            <label>
              <input type="checkbox" checked={useClaude} onChange={(e) => setUseClaude(e.target.checked)} /> Usar Claude (IA na nuvem)
            </label>
            {useClaude && (
              <input
                type="password"
                placeholder="Chave da API Anthropic (sk-ant-…)"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value.trim())}
              />
            )}
            <small>{useClaude ? 'A chave fica salva só neste navegador.' : 'Sem chave: usa a IA local, que entende palavras-chave em português.'}</small>
          </div>
          <button className="primary" onClick={genPrompt} disabled={!!busy || (useClaude && !apiKey)}>
            ✨ Gerar prompt de edição
          </button>

          <h2>
            <span className="n">3</span> Prompt de edição
          </h2>
          <textarea
            className="mono"
            rows={12}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Cole aqui o prompt gerado (ou escreva o seu) e clique em Montar edição."
          />
          <div className="row">
            <button className="primary big" onClick={() => makeEdit()} disabled={!!busy || !hasMedia}>
              🎬 Montar edição
            </button>
            <button onClick={remix} disabled={!recipe || !!busy} title="Mesma ideia, outra montagem">
              🔀 Remixar
            </button>
          </div>
          {!hasMedia && <small className="hint">Envie os vídeos (e a música) para montar.</small>}
          {recipe && (
            <button className="link" onClick={() => setPrompt(recipeToPrompt({ ...recipe, texts: timeline?.texts ?? recipe.texts }, description))}>
              Atualizar o prompt com os ajustes atuais
            </button>
          )}
        </section>

        {/* ---------- centro: prévia ---------- */}
        <section className="center">
          <div className="stage">
            <canvas ref={canvasRef} className="preview" onClick={togglePlay} />
            {!timeline && (
              <div className="empty">
                <p>1. Envie a música e os vídeos</p>
                <p>2. Descreva o clipe e gere o prompt</p>
                <p>3. Clique em “Montar edição”</p>
              </div>
            )}
            {busy && (
              <div className="busy">
                <div className="spin" />
                {busy}
              </div>
            )}
          </div>
          <div className="transport">
            <button className="play" onClick={togglePlay} disabled={!timeline || exportProgress >= 0}>
              {playing ? '❚❚' : '▶'}
            </button>
            <span className="time">
              {fmt(time)} / {fmt(timeline?.duration ?? 0)}
            </span>
            <input
              type="range"
              min={0}
              max={timeline?.duration ?? 1}
              step={0.01}
              value={time}
              onChange={(e) => seek(parseFloat(e.target.value))}
              disabled={!timeline}
            />
          </div>
          {syncIdx >= 0 && timeline && (
            <button className="primary big sync-btn" onClick={markLyric}>
              🎤 Toque quando começar: “{timeline.texts[lyricIdx[syncIdx]]?.text}”
              <small>
                frase {syncIdx + 1} de {lyricIdx.length}
              </small>
            </button>
          )}
          {error && <div className="error">⚠ {error}</div>}
        </section>

        {/* ---------- direita: ajustes ---------- */}
        <section className="panel right">
          <nav className="tabs">
            {(['ajustes', 'trecho', 'capa', 'exportar'] as const).map((t) => (
              <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
                {t === 'ajustes' ? 'Ajustes' : t === 'trecho' ? 'Trecho' : t === 'capa' ? 'Capa' : 'Exportar'}
              </button>
            ))}
          </nav>

          {!timeline && <p className="muted">Monte a edição para liberar os ajustes.</p>}

          {timeline && recipe && tab === 'ajustes' && (
            <div className="form">
              <h3>Ritmo e montagem</h3>
              <Field label={`Duração: ${recipe.duration ? recipe.duration + 's' : 'música inteira'}`}>
                <input type="range" min={0} max={Math.ceil(audio?.duration ?? 120)} step={1} value={recipe.duration} onChange={(e) => updateRecipe({ duration: +e.target.value })} />
              </Field>
              <Field label={`Final extra depois da música: ${recipe.tail}s`}>
                <input type="range" min={0} max={10} step={0.5} value={recipe.tail} onChange={(e) => updateRecipe({ tail: +e.target.value })} />
              </Field>
              <Field label={`Início da música: ${recipe.musicStart}s`}>
                <input type="range" min={0} max={Math.max(0, Math.floor((audio?.duration ?? 10) - 5))} step={0.5} value={recipe.musicStart} onChange={(e) => updateRecipe({ musicStart: +e.target.value })} />
              </Field>
              <Field label="Cortar a cada">
                <select value={recipe.cutEveryBeats} onChange={(e) => updateRecipe({ cutEveryBeats: +e.target.value })}>
                  {[0.5, 1, 2, 4, 8].map((v) => (
                    <option key={v} value={v}>
                      {v} batida(s)
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="No refrão / drop">
                <select value={recipe.dropCutEveryBeats} onChange={(e) => updateRecipe({ dropCutEveryBeats: +e.target.value })}>
                  {[0.5, 1, 2, 4].map((v) => (
                    <option key={v} value={v}>
                      {v} batida(s)
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={`Planos longos sem corte: ${recipe.longTakes} de ${recipe.longTakeBeats} batidas (~${audio ? Math.round((recipe.longTakeBeats * 60) / audio.bpm) : '?'}s)`}>
                <div className="row">
                  <input type="range" min={0} max={12} value={recipe.longTakes} onChange={(e) => updateRecipe({ longTakes: +e.target.value })} />
                  <select value={recipe.longTakeBeats} onChange={(e) => updateRecipe({ longTakeBeats: +e.target.value })}>
                    {[8, 12, 16, 24, 32].map((v) => (
                      <option key={v} value={v}>
                        {v} batidas
                      </option>
                    ))}
                  </select>
                </div>
              </Field>
              <label className="check">
                <input type="checkbox" checked={!!recipe.noCuts} onChange={(e) => updateRecipe({ noCuts: e.target.checked })} /> Sem cortes: o vídeo inteiro roda na íntegra primeiro; os replays entram depois, até a música acabar
              </label>
              <label className="check">
                <input type="checkbox" checked={recipe.avoidDash !== false} onChange={(e) => updateRecipe({ avoidDash: e.target.checked })} /> Pular sozinho os trechos de painel (só no modo com cortes; no modo sem cortes use ✂ Cortar)
              </label>
              <Field label={`Replays: ${recipe.replays} a ${recipe.replaySpeed}x`}>
                <div className="row">
                  <input type="range" min={0} max={8} value={recipe.replays} onChange={(e) => updateRecipe({ replays: +e.target.value })} />
                  <select value={recipe.replaySpeed} onChange={(e) => updateRecipe({ replaySpeed: +e.target.value })}>
                    {[0.25, 0.35, 0.4, 0.5, 0.75].map((v) => (
                      <option key={v} value={v}>
                        {v}x
                      </option>
                    ))}
                  </select>
                </div>
              </Field>
              <Field label={`Câmera lenta: ${Math.round(recipe.slowmoChance * 100)}% dos trechos`}>
                <input type="range" min={0} max={1} step={0.05} value={recipe.slowmoChance} onChange={(e) => updateRecipe({ slowmoChance: +e.target.value })} />
              </Field>
              <Field label={`Acelerado: ${Math.round(recipe.fastChance * 100)}% dos trechos`}>
                <input type="range" min={0} max={1} step={0.05} value={recipe.fastChance} onChange={(e) => updateRecipe({ fastChance: +e.target.value })} />
              </Field>
              <Field label="Ordem dos vídeos">
                <select value={recipe.clipOrder} onChange={(e) => updateRecipe({ clipOrder: e.target.value as EditRecipe['clipOrder'] })}>
                  <option value="mix">Mixar (alterna os vídeos, cada um percorrido inteiro)</option>
                  <option value="sequential">Em ordem, percorrendo o vídeo todo</option>
                  <option value="highlights">Melhores momentos (em ordem)</option>
                  <option value="random">Aleatória</option>
                </select>
              </Field>
              <Field label="Efeitos sorteados nos trechos">
                <Chips all={EFFECTS} value={recipe.effects} label={(e) => EFFECT_LABEL[e]} onChange={(effects) => updateRecipe({ effects })} />
              </Field>
              <Field label="Transições">
                <Chips all={TRANSITIONS} value={recipe.transitions} label={(e) => TRANSITION_LABEL[e]} onChange={(transitions) => updateRecipe({ transitions: transitions.length ? transitions : ['cut'] })} />
              </Field>

              <h3>Visual (aplica na hora)</h3>
              <Field label="Filtro">
                <select value={timeline.filter} onChange={(e) => updateTl({ filter: e.target.value as Timeline['filter'] })}>
                  {FILTERS.map((f) => (
                    <option key={f} value={f}>
                      {FILTER_LABEL[f]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Enquadramento 9:16">
                <select value={timeline.fit} onChange={(e) => updateTl({ fit: e.target.value as FitMode })}>
                  <option value="blur">Fundo desfocado</option>
                  <option value="cover">Preencher (cortar)</option>
                  <option value="contain">Inteiro com bordas</option>
                </select>
              </Field>
              <Field label="Efeitos em toda batida">
                <Chips all={BEAT_EFFECTS} value={timeline.beatEffects} label={(e) => ({ zoom: 'zoom', flash: 'flash', shake: 'tremida', rgb: 'RGB' })[e]} onChange={(beatEffects) => updateTl({ beatEffects })} />
              </Field>
              <Field label={`Intensidade: ${Math.round(timeline.intensity * 100)}%`}>
                <input type="range" min={0} max={1} step={0.05} value={timeline.intensity} onChange={(e) => updateTl({ intensity: +e.target.value })} />
              </Field>
              <Field label={`Áudio original dos vídeos: ${Math.round(timeline.originalAudio * 100)}%`}>
                <input type="range" min={0} max={1} step={0.05} value={timeline.originalAudio} onChange={(e) => updateTl({ originalAudio: +e.target.value })} />
              </Field>

              <h3>Letra (frases entre aspas)</h3>
              {lyricIdx.length === 0 ? (
                <p className="muted">Escreva trechos da letra entre aspas na descrição, ou adicione abaixo.</p>
              ) : (
                <>
                  <p className="muted">
                    {lyricIdx.length} frase(s). Elas são espalhadas pela música automaticamente; para acertar o tempo, toque em “Marcar tempo” e aperte o botão quando cada frase começar a ser cantada.
                  </p>
                  <button className="primary" onClick={startSync} disabled={syncIdx >= 0}>
                    🎤 Marcar tempo da letra
                  </button>
                </>
              )}
              <button
                onClick={() =>
                  updateTl({ texts: [...timeline.texts, { text: 'Nova frase da letra', start: +time.toFixed(1), duration: 3, style: 'lyric', at: 'time' }] })
                }
              >
                + Frase da letra no tempo atual
              </button>

              <h3>Textos</h3>
              {timeline.texts.map((t, i) => (
                <div className="text-row" key={i}>
                  <input value={t.text} onChange={(e) => setText(i, { text: e.target.value })} />
                  <div className="row">
                    <select value={t.style} onChange={(e) => setText(i, { style: e.target.value as TextOverlay['style'] })}>
                      <option value="title">Título</option>
                      <option value="caption">Legenda</option>
                      <option value="badge">Selo</option>
                      <option value="endcard">Encerramento</option>
                      <option value="lyric">Letra (karaokê)</option>
                    </select>
                    <input type="number" step={0.1} value={t.start} onChange={(e) => setText(i, { start: +e.target.value })} title="Início (s)" />
                    <input type="number" step={0.1} value={t.duration} onChange={(e) => setText(i, { duration: +e.target.value })} title="Duração (s)" />
                    <button className="x" onClick={() => updateTl({ texts: timeline.texts.filter((_, k) => k !== i) })}>
                      ×
                    </button>
                  </div>
                </div>
              ))}
              <button onClick={() => updateTl({ texts: [...timeline.texts, { text: 'Novo texto', start: +time.toFixed(1), duration: 2.5, style: 'caption' }] })}>+ Texto no tempo atual</button>
            </div>
          )}

          {timeline && tab === 'trecho' && (
            <div className="form">
              {!seg && <p className="muted">Clique num trecho da linha do tempo para editar.</p>}
              {seg && (
                <>
                  <h3>
                    Trecho {selected + 1} de {timeline.segments.length} {seg.replay && <span className="tag">REPLAY</span>}
                  </h3>
                  <Field label="Vídeo">
                    <select value={seg.clip} onChange={(e) => updateSeg({ clip: +e.target.value, srcStart: 0 })}>
                      {clips.map((c, i) => (
                        <option key={i} value={i}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={`Início no vídeo: ${seg.srcStart.toFixed(2)}s`}>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, (clips[seg.clip]?.duration ?? 1) - seg.duration * seg.speed)}
                      step={0.05}
                      value={seg.srcStart}
                      onChange={(e) => updateSeg({ srcStart: +e.target.value })}
                    />
                  </Field>
                  <Field label="Velocidade">
                    <select value={seg.speed} onChange={(e) => updateSeg({ speed: +e.target.value })}>
                      {[0.25, 0.35, 0.5, 0.75, 1, 1.5, 2, 3].map((v) => (
                        <option key={v} value={v}>
                          {v}x {v < 1 ? '(câmera lenta)' : v > 1 ? '(acelerado)' : ''}
                        </option>
                      ))}
                      {![0.25, 0.35, 0.5, 0.75, 1, 1.5, 2, 3].includes(seg.speed) && <option value={seg.speed}>{seg.speed}x</option>}
                    </select>
                  </Field>
                  <Field label={`Duração: ${seg.duration.toFixed(2)}s`}>
                    <input type="range" min={0.2} max={8} step={0.05} value={seg.duration} onChange={(e) => updateSeg({ duration: +e.target.value }, true)} />
                  </Field>
                  <Field label="Transição de entrada">
                    <select value={seg.transition} onChange={(e) => updateSeg({ transition: e.target.value as Segment['transition'] })}>
                      {TRANSITIONS.map((t) => (
                        <option key={t} value={t}>
                          {TRANSITION_LABEL[t]}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Efeitos">
                    <Chips all={EFFECTS} value={seg.effects} label={(e) => EFFECT_LABEL[e]} onChange={(effects) => updateSeg({ effects })} />
                  </Field>
                  <label className="check">
                    <input type="checkbox" checked={!!seg.replay} onChange={(e) => updateSeg({ replay: e.target.checked || undefined })} /> Mostrar selo de REPLAY
                  </label>
                  <div className="grid2">
                    <button onClick={() => segAction('replay')}>⟲ Inserir replay</button>
                    <button onClick={() => segAction('split')}>✂ Dividir no cursor</button>
                    <button onClick={() => segAction('dup')}>⧉ Duplicar</button>
                    <button className="danger" onClick={() => segAction('delete')}>
                      🗑 Excluir
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {timeline && tab === 'capa' && (
            <div className="form">
              <h3>Thumb de capa</h3>
              <div className="cover-preview">{coverUrl ? <img src={coverUrl} alt="Capa" /> : <div className="ph">Gerando…</div>}</div>
              <Field label={`Quadro: ${fmt(cover.time)}`}>
                <div className="row">
                  <input type="range" min={0} max={timeline.duration} step={0.05} value={cover.time} onChange={(e) => setCover({ ...cover, time: +e.target.value })} />
                  <button onClick={coverFromPlayhead} title="Usar o quadro do cursor">
                    ⌖ cursor
                  </button>
                </div>
              </Field>
              <Field label="Título">
                <input value={cover.title} onChange={(e) => setCover({ ...cover, title: e.target.value })} />
              </Field>
              <Field label="Subtítulo / selo">
                <input value={cover.subtitle} placeholder="ex.: PARTE 1, 🔥 VIRAL, BR-381" onChange={(e) => setCover({ ...cover, subtitle: e.target.value })} />
              </Field>
              <div className="row">
                <Field label="Estilo">
                  <select value={cover.style} onChange={(e) => setCover({ ...cover, style: e.target.value as CoverStyle })}>
                    <option value="impacto">Impacto</option>
                    <option value="neon">Neon</option>
                    <option value="noticia">Notícia / faixa</option>
                    <option value="limpo">Limpo</option>
                  </select>
                </Field>
                <Field label="Posição">
                  <select value={cover.position} onChange={(e) => setCover({ ...cover, position: e.target.value as CoverSettings['position'] })}>
                    <option value="top">Em cima</option>
                    <option value="center">Centro</option>
                    <option value="bottom">Embaixo</option>
                  </select>
                </Field>
                <Field label="Cor">
                  <input type="color" value={cover.color} onChange={(e) => setCover({ ...cover, color: e.target.value })} />
                </Field>
              </div>
              <label className="check">
                <input type="checkbox" checked={cover.boost} onChange={(e) => setCover({ ...cover, boost: e.target.checked })} /> Realçar cores do quadro
              </label>
              <label className="check">
                <input type="checkbox" checked={cover.inVideo} onChange={(e) => setCover({ ...cover, inVideo: e.target.checked })} /> Colocar a capa no início do vídeo
              </label>
              <div className="row">
                <button className="primary" onClick={makeCover} disabled={!!busy}>
                  ↻ Atualizar capa
                </button>
                {coverUrl && (
                  <a className="button" href={coverUrl} download={`capa_${safeName(cover.title || 'clipe')}.jpg`}>
                    ⬇ Baixar capa
                  </a>
                )}
              </div>
            </div>
          )}

          {timeline && tab === 'exportar' && (
            <div className="form">
              <h3>Exportar vídeo vertical</h3>
              <Field label="Resolução">
                <select value={exportRes} onChange={(e) => setExportRes(e.target.value as '720' | '1080')}>
                  <option value="1080">1080 × 1920 (Full HD)</option>
                  <option value="720">720 × 1280 (mais leve)</option>
                </select>
              </Field>
              <p className="muted">
                A exportação grava o clipe em tempo real ({fmt(timeline.duration)}). Deixe esta aba aberta e visível até terminar. Sai em MP4 no Chrome/Edge recentes; nos outros, em WebM.
              </p>
              {exportProgress < 0 ? (
                <button className="primary big" onClick={doExport} disabled={!!busy}>
                  ⬇ Exportar clipe
                </button>
              ) : (
                <>
                  <div className="progress">
                    <div style={{ width: `${Math.round(exportProgress * 100)}%` }} />
                  </div>
                  <button onClick={() => (cancelRef.current.cancel = true)}>Cancelar</button>
                </>
              )}
              {exported && (
                <div className="exported">
                  <video src={exported.url} controls playsInline />
                  <a className="button primary" href={exported.url} download={exported.name}>
                    ⬇ Baixar {exported.name}
                  </a>
                </div>
              )}
            </div>
          )}
        </section>
      </main>

      {/* ---------- linha do tempo ---------- */}
      <footer className="panel bottom">
        <div className="tl-head">
          <b>Linha do tempo</b>
          {timeline && (
            <span className="muted">
              {timeline.segments.length} trechos • {timeline.segments.filter((s) => s.replay).length} replays • {timeline.beats.length} batidas
              {(() => {
                if (recipe?.noCuts) {
                  const kept = clips.reduce((t, c, i) => t + keptRuns(c, i, false).reduce((s, r) => s + r.b - r.a, 0), 0);
                  const loops = timeline.musicLoop ? ' • a música recomeça para acompanhar o vídeo' : '';
                  const nr = timeline.segments.filter((x) => x.replay).length;
                  return ` • ✅ vídeo inteiro (${fmt(kept)}) sem cortes${nr ? `, depois ${nr} replays até a música acabar` : ''}${loops}`;
                }
                const good = clips.reduce((t, c) => t + c.duration * (c.view?.length ? c.view.filter((v) => v >= 0.5).length / c.view.length : 1), 0);
                return good < timeline.duration * 0.95 ? ` • ⚠ só ${fmt(good)} de vídeo aproveitável para ${fmt(timeline.duration)} de clipe: algumas cenas vão repetir` : ` • usa ${fmt(Math.min(good, timeline.duration))} de ${fmt(good)} de vídeo aproveitável, em ordem`;
              })()}
            </span>
          )}
          <div className="spacer" />
          <label className="zoom">
            🔍
            <input type="range" min={0.3} max={4} step={0.1} value={zoom} onChange={(e) => setZoom(+e.target.value)} />
          </label>
        </div>
        {timeline ? (
          <TimelineView
            timeline={timeline}
            audio={audio}
            clips={clips}
            time={time}
            selected={selected}
            zoom={zoom}
            onSeek={seek}
            onSelect={(i) => {
              setSelected(i);
              setTab('trecho');
            }}
          />
        ) : (
          <div className="tl-empty">A montagem aparece aqui: trechos de vídeo, textos, forma de onda e batidas da música.</div>
        )}
      </footer>
      {trimIdx >= 0 && clips[trimIdx] && (
        <ClipTrimmer clip={clips[trimIdx]} color={clipColor(trimIdx)} onChange={(c) => setClipCuts(trimIdx, c)} onClose={() => setTrimIdx(-1)} />
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Chips<T extends string>({ all, value, label, onChange }: { all: readonly T[]; value: T[]; label: (v: T) => string; onChange: (v: T[]) => void }) {
  return (
    <div className="chips">
      {all.map((v) => (
        <button
          type="button"
          key={v}
          className={value.includes(v) ? 'on' : ''}
          onClick={(e) => {
            e.preventDefault();
            onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
          }}
        >
          {label(v)}
        </button>
      ))}
    </div>
  );
}
