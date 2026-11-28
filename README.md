# Clipe IA — editor de clipes musicais verticais com IA

Editor de vídeo no navegador para montar clipes **verticais (9:16)** sincronizados com a música.
Você descreve o clipe, a IA escreve o prompt de edição, e o app monta a edição com cortes na batida,
replays, câmera lenta, efeitos, transições, textos e thumb de capa.

## Como usar

1. **Mídia** — envie a música (ex.: gerada no Suno, MP3/WAV) e um ou mais vídeos (dashcam, celular…).
   O app detecta o BPM e as batidas da música e mede o movimento de cada vídeo para achar os melhores momentos.
2. **Descreva o clipe** — ex.: _“Clipe de ação da minha entrega na Fernão Dias, replays em câmera lenta nas
   ultrapassagens, glitch no drop, título "ENTREGA NA FERNÃO DIAS", 30 segundos”_ → **Gerar prompt de edição**.
3. **Prompt de edição** — revise/edite o prompt (ou cole um seu) → **Montar edição**. **Remixar** gera outra montagem com a mesma ideia.
4. **Ajustes / Trecho** — ritmo dos cortes, replays, câmera lenta, filtros, efeitos, textos; edite cada trecho
   (vídeo, ponto de início, velocidade, duração, transição, efeitos, dividir, duplicar, inserir replay).
5. **Capa** — escolha o quadro, título, subtítulo, estilo e cor; baixe a thumb 1080×1920 e, se quiser, coloque-a no início do vídeo.
6. **Exportar** — 1080×1920 ou 720×1280 (MP4 no Chrome/Edge recentes, WebM nos demais). A gravação é em tempo real: deixe a aba visível.

### IA

- **IA local (padrão, grátis)**: entende palavras-chave em português (ação, phonk, calmo, replay, câmera lenta, glitch, VHS, noturno…).
- **Claude (opcional)**: marque “Usar Claude” e informe sua chave da API Anthropic. A chave fica salva só no seu navegador
  e as chamadas vão direto do navegador para a API (modelo `claude-opus-5-5`).

### Recursos de edição

Cortes sincronizados nas batidas (mais rápidos no refrão/drop) • replays em câmera lenta com selo REPLAY •
câmera lenta e acelerado • zoom na batida, tremida, flash, RGB, glitch, VHS, zoom lento, strobo, P&B, espelho,
congelar quadro, desfoque • transições: corte seco, dissolver, flash, zoom, chicote, glitch, deslizar, giro •
filtros de cor • fundo desfocado para vídeos horizontais • mixar vários vídeos • volume do áudio original • textos animados • thumb de capa.

## Rodar no computador

```bash
npm install
npm run dev
```

## Build e publicação no GitHub

O workflow `.github/workflows/deploy.yml` compila o app no GitHub Actions a cada push na `main` e publica no
GitHub Pages. Na primeira vez, em **Settings → Pages**, escolha **Source: GitHub Actions**.
