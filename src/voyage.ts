import { config } from './config.js';

type InputType = 'document' | 'query';

/**
 * Voyage AI embeddings. `document` for things we store, `query` for things we
 * search with — Voyage is asymmetric and the accuracy difference is real.
 */
export async function embed(texts: string[], inputType: InputType): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (!config.voyageKey) {
    throw new Error('VOYAGE_API_KEY is not set — get one free at https://dash.voyageai.com/');
  }
  const body = JSON.stringify({
    input: texts.map((t) => t.slice(0, 8000)),
    model: config.voyageModel,
    input_type: inputType,
  });

  // The free tier without a card on file is 3 requests/minute, so a burst of
  // posts will hit 429. Back off and retry rather than losing a caller's murmur.
  let lastError = '';
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch('https://api.voyageai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.voyageKey}`,
      },
      body,
    });

    if (res.ok) {
      const json = (await res.json()) as { data: { index: number; embedding: number[] }[] };
      return json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
    }

    lastError = `Voyage ${res.status}: ${(await res.text()).slice(0, 300)}`;
    if (res.status !== 429 && res.status < 500) break; // real error — don't retry

    const waitMs = 21_000 * (attempt + 1); // 3 RPM means waiting out a ~20s slot
    console.warn(`[voyage] ${res.status}, retrying in ${waitMs / 1000}s (attempt ${attempt + 1}/5)`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
  throw new Error(lastError);
}

export async function embedOne(text: string, inputType: InputType): Promise<number[]> {
  const [v] = await embed([text], inputType);
  return v;
}

export function normalize(v: number[]): number[] {
  const mag = Math.hypot(...v) || 1;
  return v.map((x) => x / mag);
}

/**
 * Fold a new utterance into a caller's long-lived interest vector.
 * Exponential moving average: recent calls matter more, but nothing is forgotten.
 */
export function blend(previous: number[] | undefined, next: number[], alpha = 0.35): number[] {
  if (!previous || previous.length !== next.length) return normalize(next);
  return normalize(previous.map((p, i) => p * (1 - alpha) + next[i] * alpha));
}
