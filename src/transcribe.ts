import { config } from './config.js';

/**
 * Speech to text. We transcribe the ANONYMIZED audio, never the original — the
 * raw recording is deleted before this runs, so no vendor ever receives the
 * caller's real voice.
 *
 * Fireworks and OpenAI share the same multipart contract, so one code path
 * covers both. Fireworks is preferred because the hackathon hands out credits.
 */

interface Endpoint {
  url: string;
  key: string;
  model: string;
}

function endpoints(): Endpoint[] {
  const list: Endpoint[] = [];

  if (config.fireworksKey) {
    // Fireworks serves audio from a dedicated host; the general inference host
    // has carried it too. Try both rather than betting the demo on one URL.
    list.push({
      url: 'https://audio-prod.us-virginia-1.direct.fireworks.ai/v1/audio/transcriptions',
      key: config.fireworksKey,
      model: 'whisper-v3-turbo',
    });
    list.push({
      url: 'https://api.fireworks.ai/inference/v1/audio/transcriptions',
      key: config.fireworksKey,
      model: 'whisper-v3',
    });
  }

  if (config.openaiKey) {
    list.push({
      url: 'https://api.openai.com/v1/audio/transcriptions',
      key: config.openaiKey,
      model: 'whisper-1',
    });
  }

  return list;
}

export function transcriptionAvailable(): boolean {
  return endpoints().length > 0;
}

/** Returns '' when no provider is configured or every provider fails. */
export async function transcribe(wav: Buffer): Promise<string> {
  for (const ep of endpoints()) {
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'audio.wav');
      form.append('model', ep.model);
      form.append('response_format', 'json');

      const res = await fetch(ep.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ep.key}` },
        body: form,
      });

      if (!res.ok) {
        console.warn(`[transcribe] ${new URL(ep.url).host} -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
        continue;
      }

      const json = (await res.json()) as { text?: string };
      const text = (json.text || '').trim();
      if (text) return text;
    } catch (err) {
      console.warn(`[transcribe] ${new URL(ep.url).host} threw:`, (err as Error).message);
    }
  }
  return '';
}
