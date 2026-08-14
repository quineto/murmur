import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { capabilities, config } from './config.js';
import { connect } from './db.js';
import voiceRouter from './routes/voice.js';
import feedRouter, { streamAudio } from './routes/feed.js';

const here = dirname(fileURLToPath(import.meta.url));

const app = express();

// Twilio posts form-encoded; the browser recorder posts a raw WAV.
app.use(express.urlencoded({ extended: false }));
app.use('/api/murmur', express.raw({ type: '*/*', limit: '25mb' }));
app.use(express.json());

app.use('/voice', voiceRouter);
app.use('/api', feedRouter);
app.get('/audio/:id', streamAudio);
app.use(express.static(join(here, '..', 'public')));

const server = await connect().then(() =>
  app.listen(config.port, () => {
    console.log(`\n  Murmur listening on http://localhost:${config.port}`);
    console.log(`  public url        ${config.publicUrl}`);
    console.log(`  embeddings        ${capabilities.embeddings ? 'voyage' : 'OFF — set VOYAGE_API_KEY'}`);
    console.log(`  transcription     ${capabilities.transcription}`);
    console.log(`  anonymizer        ${capabilities.anonymizer}`);
    console.log(`  telephony         ${capabilities.telephony ? 'twilio' : 'off (web demo only)'}`);
    console.log(`\n  Point your Twilio number's Voice webhook at:`);
    console.log(`  ${config.publicUrl}/voice/incoming\n`);
  }),
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
