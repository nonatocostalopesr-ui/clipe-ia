import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { BEAT_EFFECTS, EFFECTS, FILTERS, TRANSITIONS, type EditRecipe } from './types';
import { defaultRecipe, EFFECT_LABEL, FILTER_LABEL, recipeToPrompt, sanitizeRecipe, TRANSITION_LABEL, type PromptContext } from './recipe';

const MODEL = 'claude-opus-5-5';

function client(apiKey: string) {
  // A chave fica só no navegador do usuário e vai direto para a API da Anthropic.
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
}

function contextText(ctx: PromptContext) {
  const parts: string[] = [];
  if (ctx.bpm) parts.push(`Música (Suno): ~${ctx.bpm} BPM, duração ${Math.round(ctx.songDuration ?? 0)}s.`);
  if (ctx.clips.length) parts.push(`Vídeos enviados: ${ctx.clips.map((c) => `"${c.name}" (${Math.round(c.duration)}s)`).join(', ')}.`);
  return parts.join('\n') || 'Ainda não há música nem vídeos enviados.';
}

const VOCAB = `Efeitos disponíveis: ${EFFECTS.map((e) => EFFECT_LABEL[e]).join(', ')}.
Efeitos na batida: zoom, flash, tremida, RGB.
Transições: ${TRANSITIONS.map((t) => TRANSITION_LABEL[t]).join(', ')}.
Filtros: ${FILTERS.map((f) => FILTER_LABEL[f]).join(', ')}.
Enquadramento: fundo desfocado, preencher (cortar), inteiro com bordas.
Ordem dos vídeos: mixar (alternar vídeos), em sequência, aleatória, melhores momentos.`;

function textOf(msg: Anthropic.Beta.BetaMessage) {
  if (msg.stop_reason === 'refusal') throw new Error('A IA recusou este pedido. Tente reformular a descrição.');
  return msg.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

/** Passo 1: transforma a descrição livre do usuário num prompt de edição detalhado. */
export async function generatePromptClaude(apiKey: string, description: string, ctx: PromptContext): Promise<string> {
  const template = recipeToPrompt(defaultRecipe(), 'descrição resumida aqui');
  const msg = await client(apiKey).beta.messages.create({
    model: MODEL,
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low' },
    system: `Você é um editor de vídeo profissional especialista em clipes musicais verticais (9:16) para Reels, TikTok e Shorts.
O usuário descreve em português o clipe que quer. Escreva um PROMPT DE EDIÇÃO em português, exatamente no formato de linhas "CHAVE: valor" do modelo abaixo, ajustando cada valor à ideia do usuário e à música.
Use só os nomes de efeitos, transições e filtros da lista.
IMPORTANTE: toda frase que o usuário escreveu entre aspas é um trecho da LETRA da música. Coloque cada uma, na mesma ordem e exatamente como escrita (sem mudar nenhuma letra), numa linha própria: LETRA: "frase". Não invente outras linhas de letra.
A duração padrão é a música inteira e o FINAL EXTRA é no mínimo 3s. Pode adicionar várias linhas TEXTO quando fizer sentido (títulos curtos, legendas de impacto).
Depois das linhas, escreva uma seção "NOTAS DO EDITOR:" com 3 a 6 linhas curtas explicando o ritmo e onde entram os replays.

Modelo:
${template}

${VOCAB}`,
    messages: [{ role: 'user', content: `${contextText(ctx)}\n\nDescrição do clipe:\n${description}` }],
  });
  return textOf(msg);
}

const RecipeSchema = z.object({
  title: z.string(),
  style: z.string(),
  duration: z.number().describe('segundos de música usados; 0 = música inteira (padrão)'),
  tail: z.number().describe('segundos de vídeo depois que a música termina; padrão 3, mínimo 3'),
  musicStart: z.number().describe('segundo da música onde o clipe começa'),
  cutEveryBeats: z.number().describe('corte a cada N batidas nos trechos normais (0.5 a 8)'),
  dropCutEveryBeats: z.number().describe('corte a cada N batidas no refrão/drop (0.5 a 8)'),
  replays: z.number().int(),
  longTakes: z.number().int().describe('planos longos sem corte mostrando a ação/pilotagem na íntegra; padrão 3 (mais em músicas longas)'),
  noCuts: z.boolean().describe('true = sem cortes: o vídeo corre direto e só corta nos replays (padrão true)'),
  avoidDash: z.boolean().describe('pular trechos com a câmera virada pro painel; padrão true'),
  longTakeBeats: z.number().int().describe('duração de cada plano longo em batidas; padrão 16'),
  replaySpeed: z.number().describe('0.2 a 1'),
  slowmoChance: z.number().describe('0 a 1'),
  slowmoSpeed: z.number().describe('0.2 a 1'),
  fastChance: z.number().describe('0 a 1'),
  fastSpeed: z.number().describe('1 a 4'),
  effects: z.array(z.enum(EFFECTS)),
  effectChance: z.number().describe('0 a 1'),
  beatEffects: z.array(z.enum(BEAT_EFFECTS)),
  intensity: z.number().describe('0 a 1'),
  transitions: z.array(z.enum(TRANSITIONS)),
  filter: z.enum(FILTERS),
  fit: z.enum(['cover', 'blur', 'contain']),
  clipOrder: z.enum(['sequential', 'mix', 'random', 'highlights']),
  originalAudio: z.number().describe('volume do áudio original dos vídeos, 0 a 1'),
  texts: z.array(
    z.object({
      text: z.string(),
      start: z.number(),
      duration: z.number(),
      style: z.enum(['title', 'caption', 'badge', 'endcard', 'lyric']),
      at: z.enum(['time', 'spread', 'end']).describe("time = usa start/duration; spread = distribuído ao longo do clipe; end = tela final de encerramento"),
    }),
  ),
});

/** Passo 2: interpreta o prompt colado e devolve a receita de edição estruturada. */
export async function planWithClaude(apiKey: string, prompt: string, ctx: PromptContext, seed: number): Promise<EditRecipe> {
  const msg = await client(apiKey).beta.messages.parse({
    model: MODEL,
    max_tokens: 8000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: betaZodOutputFormat(RecipeSchema) },
    system: `Você converte prompts de edição de clipes musicais verticais em parâmetros para um motor de edição.
Os cortes são sincronizados nas batidas da música. Interprete o prompt (pode estar em formato "CHAVE: valor" ou texto livre) e preencha todos os campos.
Mapeie nomes em português: zoom na batida=zoom, tremida=shake, RGB=rgb, zoom lento=kenburns, strobo=strobe, preto e branco=bw, espelho=mirror, congelar quadro=freeze, desfoque=blur; corte seco=cut, dissolver=fade, chicote=whip, deslizar=slide, giro=spin; cinematográfico=cinema, vívido=vivid, frio=cold, quente=warm, noturno=night; fundo desfocado=blur, preencher=cover, bordas=contain; mixar=mix, sequência=sequential, aleatória=random, melhores momentos=highlights.
Porcentagens viram frações de 0 a 1.
TEXTOS: linhas "LETRA:" são a letra da música: copie cada uma exatamente, na ordem, com style=lyric e at=spread (ou at=time se tiver tempo). "no final (encerramento)" vira style=endcard, at=end; "ao longo do clipe" vira at=spread; outros textos com tempo viram at=time.`,
    messages: [{ role: 'user', content: `${contextText(ctx)}\n\nPrompt de edição:\n${prompt}` }],
  });
  if (msg.stop_reason === 'refusal') throw new Error('A IA recusou este pedido.');
  const parsed = msg.parsed_output;
  if (!parsed) throw new Error('A IA não devolveu uma receita válida.');
  return sanitizeRecipe({ ...defaultRecipe(), ...parsed, seed });
}
