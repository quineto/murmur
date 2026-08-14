/**
 * Creates the Atlas Vector Search index plus supporting b-tree indexes.
 * Safe to re-run. Run once against the hackathon sandbox cluster:  npm run init
 */
import { config } from '../config.js';
import { close, connect, posts, callers } from '../db.js';
import { VECTOR_INDEX } from '../memory.js';

await connect();

await posts().createIndex({ createdAt: -1 });
await posts().createIndex({ parentId: 1, createdAt: 1 });
await callers().createIndex({ lastSeenAt: -1 });
console.log('✓ standard indexes');

const existing = await posts().listSearchIndexes().toArray();
if (existing.some((i) => i.name === VECTOR_INDEX)) {
  console.log(`✓ vector index "${VECTOR_INDEX}" already exists`);
} else {
  await posts().createSearchIndex({
    name: VECTOR_INDEX,
    type: 'vectorSearch',
    definition: {
      fields: [
        {
          type: 'vector',
          path: 'embedding',
          numDimensions: config.voyageDims,
          similarity: 'cosine',
        },
        { type: 'filter', path: 'callerId' },
        { type: 'filter', path: 'parentId' },
      ],
    },
  });
  console.log(`✓ vector index "${VECTOR_INDEX}" created (${config.voyageDims} dims)`);
  console.log('  Atlas builds it in the background — usually ready in under a minute.');
}

await close();
