import { MongoClient, GridFSBucket, type Db, type Collection, ObjectId } from 'mongodb';
import { config } from './config.js';

/** A pseudonymous caller. The raw phone number is never stored — only its HMAC. */
export interface Caller {
  _id: string;              // HMAC(phone, IDENTITY_SALT)
  handle: string;           // "Amber Heron 4821"
  voiceSeed: number;        // drives a stable-but-fake voice for this pseudonym
  createdAt: Date;
  lastSeenAt: Date;
  callCount: number;
  postCount: number;
  /** The persistent context vector: an EMA of everything this caller has ever said. */
  interestEmbedding?: number[];
  lastTopics: string[];
  /** Opening words of their most recent murmur, quoted back on the next call. */
  lastQuote?: string;
  heardPostIds: ObjectId[];
}

export interface Post {
  _id?: ObjectId;
  callerId: string;
  handle: string;
  audioFileId: ObjectId;    // GridFS id of the ANONYMIZED audio
  durationSec: number;
  transcript: string;
  /** Omitted when there is no transcript to embed — see publishPost. */
  embedding?: number[];
  parentId: ObjectId | null;
  replyCount: number;
  playCount: number;
  createdAt: Date;
}

let client: MongoClient;
let db: Db;

export async function connect(): Promise<Db> {
  if (db) return db;
  client = new MongoClient(config.mongoUri);
  await client.connect();
  db = client.db(config.dbName);
  return db;
}

export const callers = (): Collection<Caller> => db.collection<Caller>('callers');
export const posts = (): Collection<Post> => db.collection<Post>('posts');
export const audioBucket = (): GridFSBucket => new GridFSBucket(db, { bucketName: 'audio' });

export async function close(): Promise<void> {
  await client?.close();
}

export { ObjectId };
