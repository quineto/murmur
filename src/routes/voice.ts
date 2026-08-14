import { Router, type Request, type Response } from 'express';
import twilio from 'twilio';
import { config } from '../config.js';
import { ObjectId, callers } from '../db.js';
import { identifyCaller, markHeard, publishPost, recommendFor } from '../memory.js';

const { VoiceResponse } = twilio.twiml;
const router = Router();

const client = config.twilioSid && config.twilioToken
  ? twilio(config.twilioSid, config.twilioToken)
  : null;

/** Twilio's TTS voice for everything the system itself says. */
const SAY = { voice: 'Polly.Joanna' as const };

function xml(res: Response, vr: InstanceType<typeof VoiceResponse>): void {
  res.type('text/xml').send(vr.toString());
}

function url(path: string): string {
  return `${config.publicUrl}${path}`;
}

/* ---------------------------------------------------------------- entry */

router.post('/incoming', async (req: Request, res: Response) => {
  const vr = new VoiceResponse();
  const from = String(req.body.From || 'unknown');
  const { caller, returning } = await identifyCaller(from);

  if (returning && caller.lastQuote) {
    vr.say(SAY, `Welcome back, ${caller.handle}.`);
    vr.pause({ length: 1 });
    vr.say(SAY, `Last time, you told me: ${caller.lastQuote}.`);
  } else if (returning) {
    vr.say(SAY, `Welcome back, ${caller.handle}.`);
  } else {
    vr.say(SAY,
      `Welcome to Murmur, anonymous voice threads. You are ${caller.handle}. ` +
      `Your voice is disguised before anyone hears it, and your number is never stored.`);
  }

  const gather = vr.gather({ numDigits: 1, action: url('/voice/menu'), timeout: 6 });
  gather.say(SAY, 'Press 1 to leave a murmur. Press 2 to hear what is waiting for you.');
  vr.redirect(url('/voice/incoming')); // nothing pressed — loop the menu
  xml(res, vr);
});

router.post('/menu', async (req: Request, res: Response) => {
  const vr = new VoiceResponse();
  const digit = String(req.body.Digits || '');

  if (digit === '1') {
    vr.redirect(url('/voice/record'));
  } else if (digit === '2') {
    vr.redirect(url('/voice/listen'));
  } else {
    vr.say(SAY, 'Sorry, I did not get that.');
    vr.redirect(url('/voice/incoming'));
  }
  xml(res, vr);
});

/* --------------------------------------------------------------- posting */

router.post('/record', (req: Request, res: Response) => {
  const vr = new VoiceResponse();
  const parentId = String(req.query.parentId || '');

  vr.say(SAY, parentId
    ? 'Record your reply after the tone. Press pound when you are done.'
    : 'Speak your murmur after the tone. You have sixty seconds. Press pound when you are done.');

  vr.record({
    action: url(`/voice/recorded${parentId ? `?parentId=${parentId}` : ''}`),
    method: 'POST',
    maxLength: 60,
    finishOnKey: '#',
    playBeep: true,
    trim: 'trim-silence',
  });

  vr.say(SAY, 'I did not hear anything.');
  vr.redirect(url('/voice/incoming'));
  xml(res, vr);
});

router.post('/recorded', async (req: Request, res: Response) => {
  const vr = new VoiceResponse();
  const recordingUrl = String(req.body.RecordingUrl || '');
  const recordingSid = String(req.body.RecordingSid || '');
  const from = String(req.body.From || 'unknown');
  const parentIdRaw = String(req.query.parentId || '');

  if (!recordingUrl) {
    vr.say(SAY, 'Something went wrong saving that. Please try again.');
    vr.redirect(url('/voice/incoming'));
    return xml(res, vr);
  }

  try {
    const { caller } = await identifyCaller(from);
    const wav = await downloadRecording(recordingUrl);

    // Delete Twilio's copy the moment we have it. The un-disguised voice should
    // exist in exactly one place — memory — and only for as long as this handler.
    if (client && recordingSid) {
      client.recordings(recordingSid).remove().catch((e) =>
        console.warn('[voice] could not delete recording', recordingSid, e.message));
    }

    const parentId = ObjectId.isValid(parentIdRaw) ? new ObjectId(parentIdRaw) : null;
    const post = await publishPost({ caller, wav, parentId });

    vr.say(SAY, parentId
      ? 'Your reply is live and your voice is disguised.'
      : 'Your murmur is live and your voice is disguised.');
    if (post.transcript) {
      vr.say(SAY, `I heard: ${post.transcript.slice(0, 200)}`);
    }
    vr.redirect(url('/voice/incoming'));
  } catch (err) {
    console.error('[voice] publish failed:', err);
    vr.say(SAY, 'Sorry, I could not save that one.');
    vr.redirect(url('/voice/incoming'));
  }

  xml(res, vr);
});

/* -------------------------------------------------------------- listening */

router.post('/listen', async (req: Request, res: Response) => {
  const vr = new VoiceResponse();
  const from = String(req.body.From || 'unknown');
  const { caller } = await identifyCaller(from);
  const picks = await recommendFor(caller, 3);

  if (picks.length === 0) {
    vr.say(SAY, 'Nothing new for you yet. Be the first to leave a murmur.');
    vr.redirect(url('/voice/incoming'));
    return xml(res, vr);
  }

  vr.say(SAY, caller.interestEmbedding
    ? `Here are ${picks.length} murmurs picked for you, based on what you have said before.`
    : `Here are ${picks.length} recent murmurs.`);

  for (const post of picks) {
    vr.say(SAY, `From ${post.handle}.`);
    vr.play(url(`/audio/${post.audioFileId}.wav`));
    vr.pause({ length: 1 });
  }

  await markHeard(caller._id, picks.map((p) => p._id!));

  const last = picks[picks.length - 1];
  const gather = vr.gather({ numDigits: 1, action: url(`/voice/after-listen?parentId=${last._id}`), timeout: 6 });
  gather.say(SAY, 'Press 1 to reply to the last one. Press 2 for more. Press 3 to go back.');
  vr.redirect(url('/voice/incoming'));
  xml(res, vr);
});

router.post('/after-listen', (req: Request, res: Response) => {
  const vr = new VoiceResponse();
  const digit = String(req.body.Digits || '');
  const parentId = String(req.query.parentId || '');

  if (digit === '1' && parentId) vr.redirect(url(`/voice/record?parentId=${parentId}`));
  else if (digit === '2') vr.redirect(url('/voice/listen'));
  else vr.redirect(url('/voice/incoming'));

  xml(res, vr);
});

/* ---------------------------------------------------------------- helpers */

/**
 * Twilio needs a beat to finalize a recording, so retry briefly rather than
 * failing the call. `.wav` gives us 8 kHz mono PCM, which audio.ts expects.
 */
async function downloadRecording(recordingUrl: string, attempts = 5): Promise<Buffer> {
  const auth = Buffer.from(`${config.twilioSid}:${config.twilioToken}`).toString('base64');

  for (let i = 0; i < attempts; i++) {
    const res = await fetch(`${recordingUrl}.wav`, { headers: { Authorization: `Basic ${auth}` } });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    if (res.status !== 404) throw new Error(`Recording fetch ${res.status}`);
    await new Promise((r) => setTimeout(r, 600 * (i + 1)));
  }
  throw new Error('Recording never became available');
}

export default router;
