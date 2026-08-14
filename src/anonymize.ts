import { config } from './config.js';
import { decodeWav, encodeWav, pitchShift, ratioForSeed } from './audio.js';

/**
 * ElevenLabs voices used as anonymization targets. The caller's words survive;
 * the voice is replaced wholesale. Seed picks one, so a pseudonym keeps the
 * same synthetic voice across calls.
 */
const TARGET_VOICES = [
  '21m00Tcm4TlvDq8ikWAM', // Rachel
  'AZnzlk1XvdvUeBnXmlld', // Domi
  'EXAVITQu4vr4xnSDxMaL', // Bella
  'TxGEqnHWrfWFTfGW9XjX', // Josh
  'VR6AewLTigWG4xSOukaG', // Arnold
  'pNInz6obpgDQGcFmaJgB', // Adam
];

export type AnonymizerUsed = 'elevenlabs-sts' | 'dsp-pitch-shift';

export interface AnonymizeResult {
  wav: Buffer;
  method: AnonymizerUsed;
}

/**
 * Strip the caller's voice identity from a recording.
 *
 * Preferred path is ElevenLabs speech-to-speech (full voice replacement). If no
 * key is configured we fall back to a local pitch/formant shift, which needs no
 * network and cannot fail mid-demo. Either way the original audio is discarded.
 */
export async function anonymize(input: Buffer, voiceSeed: number): Promise<AnonymizeResult> {
  if (config.elevenKey) {
    try {
      return { wav: await elevenLabsSts(input, voiceSeed), method: 'elevenlabs-sts' };
    } catch (err) {
      // Never drop a caller's post because a vendor blipped — degrade instead.
      console.warn('[anonymize] ElevenLabs failed, using DSP fallback:', (err as Error).message);
    }
  }
  return { wav: dspShift(input, voiceSeed), method: 'dsp-pitch-shift' };
}

function dspShift(input: Buffer, voiceSeed: number): Buffer {
  const pcm = decodeWav(input);
  return encodeWav(pitchShift(pcm, ratioForSeed(voiceSeed)));
}

async function elevenLabsSts(input: Buffer, voiceSeed: number): Promise<Buffer> {
  const voiceId = TARGET_VOICES[voiceSeed % TARGET_VOICES.length];
  const form = new FormData();
  form.append('audio', new Blob([new Uint8Array(input)], { type: 'audio/wav' }), 'input.wav');
  form.append('model_id', 'eleven_multilingual_sts_v2');
  form.append('remove_background_noise', 'true');

  const res = await fetch(
    `https://api.elevenlabs.io/v1/speech-to-speech/${voiceId}?output_format=pcm_16000`,
    { method: 'POST', headers: { 'xi-api-key': config.elevenKey }, body: form },
  );
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${await res.text()}`);

  // pcm_16000 is raw headerless PCM16 — wrap it so browsers and Twilio can play it.
  const raw = Buffer.from(await res.arrayBuffer());
  const samples = new Float32Array(raw.length / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = raw.readInt16LE(i * 2) / 32768;
  return encodeWav({ samples, sampleRate: 16000 });
}
