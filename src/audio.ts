/**
 * Minimal WAV (PCM16) read/write plus a granular pitch shifter.
 *
 * Deliberately dependency-free: no ffmpeg, no native modules, nothing to install
 * on a demo machine. Twilio hands us 8 kHz mono PCM WAV, which is exactly what
 * this handles.
 */

export interface Pcm {
  samples: Float32Array;
  sampleRate: number;
}

export function decodeWav(buf: Buffer): Pcm {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Not a RIFF/WAVE file');
  }

  let sampleRate = 8000;
  let channels = 1;
  let bits = 16;
  let dataStart = -1;
  let dataLen = 0;

  // Walk the chunk list rather than assuming a 44-byte header — Twilio and
  // ElevenLabs both emit extra chunks (LIST, fact) that would break that guess.
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataStart = body;
      dataLen = Math.min(size, buf.length - body);
      break;
    }
    off = body + size + (size % 2); // chunks are word-aligned
  }

  if (dataStart < 0) throw new Error('WAV has no data chunk');
  if (bits !== 16) throw new Error(`Only PCM16 supported, got ${bits}-bit`);

  const frames = Math.floor(dataLen / 2 / channels);
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    // Downmix to mono by taking the first channel; phone audio is mono anyway.
    out[i] = buf.readInt16LE(dataStart + i * 2 * channels) / 32768;
  }
  return { samples: out, sampleRate };
}

export function encodeWav({ samples, sampleRate }: Pcm): Buffer {
  const header = Buffer.alloc(44);
  const dataBytes = samples.length * 2;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);       // fmt chunk size
  header.writeUInt16LE(1, 20);        // PCM
  header.writeUInt16LE(1, 22);        // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32);        // block align
  header.writeUInt16LE(16, 34);       // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);

  const body = Buffer.alloc(dataBytes);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    body.writeInt16LE(Math.round(clamped * 32767), i * 2);
  }
  return Buffer.concat([header, body]);
}

/**
 * Granular (overlap-add) pitch shift that preserves duration.
 *
 * We read each grain at a fractional step of `ratio` but advance the write head
 * by a fixed hop, so the clip stays the same length while the pitch moves. This
 * shifts formants along with pitch, which is what actually defeats casual voice
 * recognition — a plain resample would just make someone sound sped up.
 */
export function pitchShift(pcm: Pcm, ratio: number): Pcm {
  const { samples, sampleRate } = pcm;
  const grain = Math.max(64, Math.round(sampleRate * 0.04)); // 40 ms
  const hop = Math.floor(grain / 2);
  const out = new Float32Array(samples.length);

  const window = new Float32Array(grain);
  for (let i = 0; i < grain; i++) {
    window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (grain - 1)); // Hann
  }

  for (let pos = 0; pos + grain < out.length; pos += hop) {
    for (let i = 0; i < grain; i++) {
      const src = pos + i * ratio;
      const i0 = Math.floor(src);
      if (i0 + 1 >= samples.length) break;
      const frac = src - i0;
      const interpolated = samples[i0] + (samples[i0 + 1] - samples[i0]) * frac;
      out[pos + i] += interpolated * window[i];
    }
  }

  // Hann at 50% overlap sums to unity, but round-off and edge grains still clip.
  let peak = 0;
  for (const s of out) peak = Math.max(peak, Math.abs(s));
  if (peak > 1) for (let i = 0; i < out.length; i++) out[i] /= peak;

  return { samples: out, sampleRate };
}

/**
 * Map a caller's voiceSeed to a shift ratio. Stable per pseudonym (their fake
 * voice never changes) and always far enough from 1.0 to be unrecognizable.
 */
export function ratioForSeed(seed: number): number {
  const t = (seed % 1000) / 1000;
  return seed % 2 === 0
    ? 0.72 + t * 0.16  // deeper
    : 1.16 + t * 0.18; // higher
}
