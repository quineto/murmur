import { createHmac } from 'node:crypto';
import { config } from './config.js';

/**
 * Phone number -> stable pseudonym. One-way: we HMAC with a server-side salt and
 * never persist the number. Same caller always lands on the same handle and the
 * same fake voice, so threads feel continuous without anyone being identifiable.
 */
export function pseudonymId(phone: string): string {
  return createHmac('sha256', config.identitySalt).update(phone.trim()).digest('hex');
}

const ADJECTIVES = [
  'Amber', 'Quiet', 'Copper', 'Hollow', 'Velvet', 'Northern', 'Paper', 'Glass',
  'Salt', 'Ember', 'Wander', 'Slate', 'Marble', 'Dusk', 'Iron', 'Feather',
];
const ANIMALS = [
  'Heron', 'Otter', 'Fox', 'Moth', 'Wren', 'Lynx', 'Crane', 'Hare',
  'Finch', 'Marten', 'Raven', 'Seal', 'Vole', 'Ibis', 'Stoat', 'Kite',
];

/** Deterministic handle + voice seed derived from the HMAC — no extra storage. */
export function personaFor(id: string): { handle: string; voiceSeed: number } {
  const a = parseInt(id.slice(0, 4), 16);
  const b = parseInt(id.slice(4, 8), 16);
  const c = parseInt(id.slice(8, 12), 16);
  const handle = `${ADJECTIVES[a % ADJECTIVES.length]} ${ANIMALS[b % ANIMALS.length]} ${String(c % 9000 + 1000)}`;
  return { handle, voiceSeed: parseInt(id.slice(12, 20), 16) };
}
