import { Router, type Request, type Response } from 'express';
import { capabilities } from '../config.js';
import { ObjectId, audioBucket, posts } from '../db.js';
import { identifyCaller, publishPost, recommendFor, searchPosts } from '../memory.js';

const router = Router();

/** Never ship 1024-float vectors to the browser. */
const PROJECTION = { embedding: 0 } as const;

router.get('/health', (_req, res) => {
  res.json({ ok: true, ...capabilities });
});

/** Newest first — the public wall. */
router.get('/posts', async (_req, res) => {
  const docs = await posts()
    .find({ parentId: null }, { projection: PROJECTION })
    .sort({ createdAt: -1 })
    .limit(50)
    .toArray();
  res.json(docs);
});

router.get('/posts/:id/replies', async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'bad id' });
  const docs = await posts()
    .find({ parentId: new ObjectId(req.params.id) }, { projection: PROJECTION })
    .sort({ createdAt: 1 })
    .toArray();
  res.json(docs);
});

/** Semantic search across every murmur, powered by Atlas Vector Search. */
router.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json([]);
  try {
    const results = await searchPosts(q, 20);
    res.json(results.map(({ embedding, ...rest }) => rest));
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * The personalized feed for one pseudonym — the same ranking the phone line uses
 * when it decides what to play you. Pass any string as `phone`; it is hashed the
 * same way a real caller ID would be.
 */
router.get('/for-me', async (req: Request, res: Response) => {
  const phone = String(req.query.phone || '').trim();
  if (!phone) return res.status(400).json({ error: 'phone required' });

  const { caller, returning } = await identifyCaller(phone);
  const picks = await recommendFor(caller, 10);
  res.json({
    caller: {
      handle: caller.handle,
      callCount: caller.callCount,
      postCount: caller.postCount,
      lastTopics: caller.lastTopics,
      lastQuote: caller.lastQuote || null,
      hasMemory: Boolean(caller.interestEmbedding),
      returning,
    },
    picks: picks.map(({ embedding, ...rest }) => rest),
  });
});

/**
 * Browser-recorded murmur. Runs the identical pipeline as a phone call, so the
 * web demo and the phone line are never out of sync.
 * Body is a raw WAV; `phone` stands in for caller ID.
 */
router.post('/murmur', async (req: Request, res: Response) => {
  const phone = String(req.query.phone || '').trim();
  const parentIdRaw = String(req.query.parentId || '');
  if (!phone) return res.status(400).json({ error: 'phone required' });
  if (!Buffer.isBuffer(req.body) || req.body.length < 44) {
    return res.status(400).json({ error: 'expected a WAV body' });
  }

  try {
    const { caller } = await identifyCaller(phone);
    const parentId = ObjectId.isValid(parentIdRaw) ? new ObjectId(parentIdRaw) : null;
    const transcript = String(req.query.transcript || '').slice(0, 4000);
    const { embedding, ...post } = await publishPost({
      caller,
      wav: req.body,
      parentId,
      transcript,
    });
    res.json({ post, handle: caller.handle });
  } catch (err) {
    console.error('[feed] murmur failed:', err);
    res.status(500).json({ error: (err as Error).message });
  }
});

/** Stream anonymized audio straight out of GridFS. */
export async function streamAudio(req: Request, res: Response): Promise<void> {
  const id = req.params.id.replace(/\.wav$/, '');
  if (!ObjectId.isValid(id)) {
    res.status(400).end();
    return;
  }
  res.type('audio/wav');
  audioBucket()
    .openDownloadStream(new ObjectId(id))
    .on('error', () => res.status(404).end())
    .pipe(res);
}

export default router;
