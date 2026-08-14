import 'dotenv/config';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var ${name}. Copy .env.example to .env and fill it in.`);
  return v;
}

export const config = {
  mongoUri: required('MONGODB_URI'),
  dbName: process.env.MONGODB_DB || 'murmur',

  // Not required at boot: index creation and the web app both start without it,
  // so a missing key blocks embedding alone rather than the whole process.
  voyageKey: process.env.VOYAGE_API_KEY || '',
  voyageModel: process.env.VOYAGE_MODEL || 'voyage-3',
  voyageDims: Number(process.env.VOYAGE_DIMS || 1024),

  identitySalt: required('IDENTITY_SALT'),

  publicUrl: (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, ''),
  port: Number(process.env.PORT || 3000),

  twilioSid: process.env.TWILIO_ACCOUNT_SID || '',
  twilioToken: process.env.TWILIO_AUTH_TOKEN || '',

  fireworksKey: process.env.FIREWORKS_API_KEY || '',
  openaiKey: process.env.OPENAI_API_KEY || '',
  elevenKey: process.env.ELEVENLABS_API_KEY || '',
};

/** Which optional capabilities are live. Surfaced on /api/health for the demo. */
export const capabilities = {
  embeddings: Boolean(config.voyageKey),
  telephony: Boolean(config.twilioSid && config.twilioToken),
  transcription: config.fireworksKey ? 'fireworks' : config.openaiKey ? 'openai' : 'none',
  anonymizer: config.elevenKey ? 'elevenlabs-sts' : 'dsp-pitch-shift',
};
