# Murmur

**Anonymous voice threads over a phone line — that still remember who you are.**

Built for The Persistent Context Hackathon (.local SF: Build Fest) on MongoDB Atlas.

You call a number and speak. Your voice is disguised before anyone hears it and your
phone number is never stored — only a one-way HMAC. But the line still recognizes you:
it greets you by the pseudonym you had last time, recalls what you were talking about,
and plays you murmurs chosen by **Atlas Vector Search** over everything you've ever said.

Anonymity and memory are usually a trade-off. Here they aren't.

## The persistent context loop

```
inbound call ──► HMAC(number) ──► pseudonym + a stable fake voice
                                        │
   speak ──► anonymize ──► transcribe ──► Voyage embedding ──► posts (Atlas)
                                        │
                                        └──► EMA-blended into the caller's
                                             interest vector (callers.interestEmbedding)
                                                        │
   next call ──────────────────────────────────► $vectorSearch ──► what you hear
```

The caller's `interestEmbedding` is the persistent context: an exponential moving
average of every murmur they've ever left. It survives across calls, outlives any
single session, and is the query vector that personalizes their feed — without a
profile, a login, or a stored identifier.

## Privacy design

- Phone numbers are HMAC'd with a server-side salt and discarded. Rotate `IDENTITY_SALT`
  and every pseudonym becomes permanently unlinkable.
- Voice is anonymized before storage — ElevenLabs speech-to-speech when a key is present,
  otherwise a local pitch/formant shift (`src/audio.ts`, no ffmpeg, no network).
- The original recording is deleted from Twilio as soon as it's downloaded. Transcription
  runs on the *anonymized* audio, so no vendor ever receives the real voice.
- Anonymized audio lives in GridFS inside Atlas. No object store, no third-party CDN.

## Run it

```bash
npm install
cp .env.example .env    # fill in MONGODB_URI (sandbox cluster) + VOYAGE_API_KEY + IDENTITY_SALT
npm run init            # creates the Atlas Vector Search index
npm run seed            # optional: sample murmurs across distinct topics
npm run dev             # http://localhost:3000
```

The web app at `/` is a full demo on its own — record from your mic, and it runs the
identical pipeline a phone call does. No Twilio needed to see the loop work.

Transcription has no hard dependency: in Chrome the page recognizes speech locally and
publishes only the resulting text, so the loop is complete with just Atlas and Voyage.
Set `FIREWORKS_API_KEY` (or `OPENAI_API_KEY`) to transcribe server-side instead — which
the phone line needs, since there's no browser on a phone call.

### Adding the phone line

```bash
npm run tunnel          # ngrok http 3000
```

Set `PUBLIC_URL` in `.env` to the ngrok origin, restart, then point your Twilio number's
**Voice → A call comes in** webhook at `POST {PUBLIC_URL}/voice/incoming`.

## Layout

| Path | What it does |
| --- | --- |
| `src/memory.ts` | The persistent context loop — ingest, blend, `$vectorSearch` |
| `src/identity.ts` | Phone → pseudonym + stable fake voice |
| `src/anonymize.ts` | ElevenLabs STS with a dependency-free DSP fallback |
| `src/audio.ts` | WAV codec + granular pitch shifter (no ffmpeg) |
| `src/voyage.ts` | Voyage AI embeddings, asymmetric query/document |
| `src/routes/voice.ts` | Twilio TwiML call flow |
| `src/routes/feed.ts` | Web API + GridFS audio streaming |
| `public/index.html` | Feed, semantic search, in-browser recorder |

## Stack

MongoDB Atlas (documents + Vector Search + GridFS) · Voyage AI · Twilio Voice ·
ElevenLabs · Fireworks (Whisper v3) · Node 22 + TypeScript
