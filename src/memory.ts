import { Readable } from 'node:stream';
import { audioBucket, callers, posts, ObjectId, type Caller, type Post } from './db.js';
import { personaFor, pseudonymId } from './identity.js';
import { anonymize } from './anonymize.js';
import { transcribe } from './transcribe.js';
import { blend, embedOne, normalize } from './voyage.js';
import { decodeWav } from './audio.js';
import { config } from './config.js';

export const VECTOR_INDEX = 'posts_vector';

/* ------------------------------------------------------------------ callers */

/**
 * Resolve a phone number to its pseudonym, creating it on first call.
 * Returns whether we've heard from this person before — that flag is what turns
 * a cold IVR into something that greets you by your history.
 */
export async function identifyCaller(phone: string): Promise<{ caller: Caller; returning: boolean }> {
  const id = pseudonymId(phone);
  const { handle, voiceSeed } = personaFor(id);
  const now = new Date();

  const existing = await callers().findOne({ _id: id });
  if (existing) {
    await callers().updateOne({ _id: id }, { $set: { lastSeenAt: now }, $inc: { callCount: 1 } });
    return { caller: { ...existing, callCount: existing.callCount + 1 }, returning: true };
  }

  const fresh: Caller = {
    _id: id,
    handle,
    voiceSeed,
    createdAt: now,
    lastSeenAt: now,
    callCount: 1,
    postCount: 0,
    lastTopics: [],
    heardPostIds: [],
  };
  await callers().insertOne(fresh);
  return { caller: fresh, returning: false };
}

/* -------------------------------------------------------------------- posts */

export interface PublishInput {
  caller: Caller;
  wav: Buffer;
  parentId?: ObjectId | null;
}

/**
 * The full ingest loop: anonymize -> transcribe -> embed -> store -> update the
 * caller's long-term interest vector. Everything that persists is derived from
 * the anonymized audio; the original never reaches disk.
 */
export async function publishPost({ caller, wav, parentId = null }: PublishInput): Promise<Post> {
  const { wav: cleaned, method } = await anonymize(wav, caller.voiceSeed);

  let durationSec = 0;
  try {
    const pcm = decodeWav(cleaned);
    durationSec = Math.round((pcm.samples.length / pcm.sampleRate) * 10) / 10;
  } catch {
    /* duration is cosmetic — never block a post on it */
  }

  const transcript = await transcribe(cleaned);

  // Store the anonymized audio in GridFS so the entire app — blobs included —
  // lives in Atlas. No object store to configure, nothing to leak.
  const fileId = new ObjectId();
  await new Promise<void>((resolve, reject) => {
    Readable.from(cleaned)
      .pipe(audioBucket().openUploadStreamWithId(fileId, `${fileId}.wav`, {
        contentType: 'audio/wav',
        metadata: { anonymizedWith: method },
      }))
      .on('finish', () => resolve())
      .on('error', reject);
  });

  const embedding = transcript
    ? normalize(await embedOne(transcript, 'document'))
    : new Array(config.voyageDims).fill(0);

  const post: Post = {
    callerId: caller._id,
    handle: caller.handle,
    audioFileId: fileId,
    durationSec,
    transcript,
    embedding,
    parentId,
    replyCount: 0,
    playCount: 0,
    createdAt: new Date(),
  };
  const { insertedId } = await posts().insertOne(post);
  post._id = insertedId;

  if (parentId) {
    await posts().updateOne({ _id: parentId }, { $inc: { replyCount: 1 } });
  }

  // This is the persistent context: fold what they just said into who they are.
  if (transcript) {
    await callers().updateOne(
      { _id: caller._id },
      {
        $set: {
          interestEmbedding: blend(caller.interestEmbedding, embedding),
          lastTopics: topicsFrom(transcript),
        },
        $inc: { postCount: 1 },
      },
    );
  }

  return post;
}

/* ------------------------------------------------------------ retrieval */

export interface Recommendation extends Post {
  score: number;
}

/**
 * What should this caller hear next?
 *
 * Atlas Vector Search over every post, using the caller's accumulated interest
 * vector as the query — so the feed is personal from call two onward without
 * anyone ever picking a topic, following an account, or being identified.
 */
export async function recommendFor(caller: Caller, limit = 5): Promise<Recommendation[]> {
  const heard = new Set((caller.heardPostIds || []).map(String));

  // Cold start: no history yet, so fall back to what's newest.
  if (!caller.interestEmbedding) {
    const recent = await posts()
      .find({ callerId: { $ne: caller._id }, parentId: null })
      .sort({ createdAt: -1 })
      .limit(limit * 3)
      .toArray();
    return recent.filter((p) => !heard.has(String(p._id))).slice(0, limit).map((p) => ({ ...p, score: 0 }));
  }

  const results = await posts()
    .aggregate<Recommendation>([
      {
        $vectorSearch: {
          index: VECTOR_INDEX,
          path: 'embedding',
          queryVector: caller.interestEmbedding,
          numCandidates: Math.max(100, limit * 30),
          limit: limit * 4, // over-fetch so JS-side "already heard" pruning still fills the page
          filter: { callerId: { $ne: caller._id } },
        },
      },
      { $addFields: { score: { $meta: 'vectorSearchScore' } } },
    ])
    .toArray();

  return results.filter((p) => !heard.has(String(p._id))).slice(0, limit);
}

/** Free-text semantic search, used by the web feed. */
export async function searchPosts(query: string, limit = 20): Promise<Recommendation[]> {
  const vector = normalize(await embedOne(query, 'query'));
  return posts()
    .aggregate<Recommendation>([
      {
        $vectorSearch: {
          index: VECTOR_INDEX,
          path: 'embedding',
          queryVector: vector,
          numCandidates: 200,
          limit,
        },
      },
      { $addFields: { score: { $meta: 'vectorSearchScore' } } },
    ])
    .toArray();
}

export async function markHeard(callerId: string, postIds: ObjectId[]): Promise<void> {
  if (postIds.length === 0) return;
  await callers().updateOne(
    { _id: callerId },
    { $addToSet: { heardPostIds: { $each: postIds } } },
  );
  await posts().updateMany({ _id: { $in: postIds } }, { $inc: { playCount: 1 } });
}

/* ------------------------------------------------------------------- utils */

const STOPWORDS = new Set([
  'about', 'after', 'again', 'because', 'been', 'before', 'being', 'could', 'doing',
  'from', 'have', 'just', 'like', 'more', 'much', 'other', 'really', 'should', 'some',
  'that', 'their', 'them', 'then', 'there', 'these', 'they', 'thing', 'things', 'this',
  'those', 'through', 'time', 'very', 'want', 'were', 'what', 'when', 'where', 'which',
  'while', 'with', 'would', 'your', 'know', 'think', 'going', 'gonna', 'yeah',
]);

/** Cheap keyword pull so the greeting can say "last time you mentioned X". */
export function topicsFrom(text: string, limit = 3): string[] {
  const counts = new Map<string, number>();
  for (const word of text.toLowerCase().match(/[a-z][a-z'-]{3,}/g) || []) {
    if (STOPWORDS.has(word)) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, limit)
    .map(([w]) => w);
}
