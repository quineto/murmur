/**
 * Populates the wall with murmurs across a few distinct topic clusters, so the
 * vector search has something to actually discriminate between during a demo.
 * Audio is a synthesized placeholder — the transcripts are what matter here.
 *
 *   npm run seed
 */
import { Readable } from 'node:stream';
import { audioBucket, callers, close, connect, posts, ObjectId, type Post } from '../db.js';
import { personaFor, pseudonymId } from '../identity.js';
import { embed, normalize } from '../voyage.js';
import { encodeWav } from '../audio.js';
import { quoteFrom, topicsFrom } from '../memory.js';

const SEEDS: { phone: string; lines: string[] }[] = [
  {
    phone: '+15550000001',
    lines: [
      'I have not told anyone at work that I am running on about four hours of sleep. Every standup I just say things are on track and then I go sit in my car.',
      'The thing nobody warns you about burnout is how boring it is. I thought it would feel dramatic. It just feels like nothing is interesting anymore.',
    ],
  },
  {
    phone: '+15550000002',
    lines: [
      'My rent went up four hundred dollars this year and my landlord called it a market adjustment. I am looking at moving two hours out just to keep breathing.',
      'Third apartment viewing this week where forty people showed up for one unit. Everyone pretending this is normal.',
    ],
  },
  {
    phone: '+15550000003',
    lines: [
      'My daughter asked me why I am always tired and I did not have a good answer for her. That one stayed with me all week.',
      'Being a parent at this age means constantly choosing which thing to do badly today. Nobody tells you that part.',
    ],
  },
  {
    phone: '+15550000004',
    lines: [
      'I moved here six years ago and I still dream in my first language. My kids answer me in English and something small breaks every time.',
      'I called my mother today and realized I have started translating my own thoughts before I speak to her.',
    ],
  },
  {
    phone: '+15550000005',
    lines: [
      'I quit the job with no plan. Everyone keeps asking what is next and I genuinely do not know, and honestly that is the first honest thing in years.',
      'Two months unemployed and I sleep better than I have since I was twenty five. Make of that what you will.',
    ],
  },
];

await connect();

/** A short breathy buzz so the player has something to render. */
function placeholderAudio(seed: number, seconds = 3): Buffer {
  const sampleRate = 8000;
  const samples = new Float32Array(sampleRate * seconds);
  const base = 90 + (seed % 60);
  for (let i = 0; i < samples.length; i++) {
    const t = i / sampleRate;
    const envelope = Math.min(1, t * 4) * Math.max(0, 1 - (t - (seconds - 0.5)) * 2);
    samples[i] =
      envelope * 0.18 *
      (Math.sin(2 * Math.PI * base * t) * 0.6 +
        Math.sin(2 * Math.PI * base * 2.4 * t) * 0.25 +
        (Math.random() - 0.5) * 0.3) *
      (0.6 + 0.4 * Math.sin(2 * Math.PI * 3.5 * t));
  }
  return encodeWav({ samples, sampleRate });
}

// Clear any previous seed first — otherwise a re-run (or a run that died partway
// through on a rate limit) leaves duplicate murmurs on the wall.
const seedIds = SEEDS.map((s) => pseudonymId(s.phone));
const stale = await posts().find({ callerId: { $in: seedIds } }).toArray();
for (const doc of stale) {
  await audioBucket().delete(doc.audioFileId).catch(() => {}); // file may already be gone
}
if (stale.length > 0) {
  await posts().deleteMany({ callerId: { $in: seedIds } });
  console.log(`cleared ${stale.length} murmur(s) from a previous seed`);
}

// One batched embed call for every line in the file. On the free tier this is
// the difference between 1 request and 5 — i.e. between working and 429.
const allLines = SEEDS.flatMap((s) => s.lines);
console.log(`embedding ${allLines.length} lines in a single Voyage request…`);
const allVectors = await embed(allLines, 'document');
const vectorFor = new Map(allLines.map((line, i) => [line, allVectors[i]]));

let created = 0;
const now = Date.now();

for (const { phone, lines } of SEEDS) {
  const id = pseudonymId(phone);
  const { handle, voiceSeed } = personaFor(id);
  const vectors = lines.map((line) => vectorFor.get(line)!);

  await callers().updateOne(
    { _id: id },
    {
      $set: {
        handle,
        voiceSeed,
        lastSeenAt: new Date(),
        lastTopics: topicsFrom(lines.join(' ')),
        lastQuote: quoteFrom(lines[lines.length - 1]),
        interestEmbedding: normalize(
          vectors[0].map((_, i) => vectors.reduce((sum, v) => sum + v[i], 0) / vectors.length),
        ),
        postCount: lines.length,
      },
      $setOnInsert: { createdAt: new Date(), callCount: 1, heardPostIds: [] },
    },
    { upsert: true },
  );

  for (let i = 0; i < lines.length; i++) {
    const fileId = new ObjectId();
    await new Promise<void>((resolve, reject) => {
      Readable.from(placeholderAudio(voiceSeed + i))
        .pipe(audioBucket().openUploadStreamWithId(fileId, `${fileId}.wav`, {
          contentType: 'audio/wav',
          metadata: { anonymizedWith: 'seed-placeholder' },
        }))
        .on('finish', () => resolve())
        .on('error', reject);
    });

    const post: Post = {
      callerId: id,
      handle,
      audioFileId: fileId,
      durationSec: 3,
      transcript: lines[i],
      embedding: normalize(vectors[i]),
      parentId: null,
      replyCount: 0,
      playCount: 0,
      createdAt: new Date(now - created * 7 * 60_000),
    };
    await posts().insertOne(post);
    created++;
  }
}

console.log(`✓ seeded ${created} murmurs across ${SEEDS.length} pseudonyms`);
console.log('  Try: curl "http://localhost:3000/api/search?q=I%20cannot%20afford%20my%20apartment"');
await close();
