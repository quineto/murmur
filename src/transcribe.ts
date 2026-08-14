import { config } from './config.js';

/**
 * Speech to text. We transcribe the ANONYMIZED audio, never the original — the
 * raw recording is deleted before this runs, so no vendor ever receives the
 * caller's real voice.
 *
 * Fireworks and OpenAI share the same multipart contract, so one code path covers
 * both; Fireworks is preferred because the hackathon hands out credits for it.
 */
export async function transcribe(wav: Buffer): Promise<string> {
  const provider = config.fireworksKey
    ? {
        url: 'https://api.fireworks.ai/inference/v1/audio/transcriptions',
        key: config.fireworksKey,
        model: 'whisper-v3',
      }
    : config.openaiKey
      ? {
          url: 'https://api.openai.com/v1/audio/transcriptions',
          key: config.openaiKey,
          model: 'whisper-1',
        }
      : null;

  if (!provider) return '';

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', provider.model);
  form.append('response_format', 'json');

  const res = await fetch(provider.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${provider.key}` },
    body: form,
  });
  if (!res.ok) {
    console.warn('[transcribe] failed:', res.status, await res.text());
    return '';
  }
  const json = (await res.json()) as { text?: string };
  return (json.text || '').trim();
}
