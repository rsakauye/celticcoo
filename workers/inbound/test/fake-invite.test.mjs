import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessFakeInvite, scoreFakeInvite, suspectedFakeSection } from '../src/fake-invite.js';
import { handleInboundEmail } from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const examples = JSON.parse(readFileSync(join(root, 'data/intake/fake-invite-examples.json'), 'utf8'));

function score(input) {
  return scoreFakeInvite(input, examples.examples);
}

test('the example file is labelled, has the three seeds, and has no full address', () => {
  assert.equal(examples.version, 1);
  const fakes = examples.examples.filter((row) => row.label === 'fake');
  assert.equal(fakes.length, 3);
  assert.deepEqual(fakes.map((row) => row.event_name), [
    'Edmonton Lunar New Year Extravaganza 2027',
    'Canadian Western Agribition 2026',
    'Market Collective Holiday Market 2026',
  ]);
  const raw = readFileSync(join(root, 'data/intake/fake-invite-examples.json'), 'utf8');
  assert.equal(raw.includes('@'), false);
  assert.match(readFileSync(join(root, 'data/intake/README.md'), 'utf8'), /label/);
  assert.match(readFileSync(join(root, 'data/intake/README.md'), 'utf8'), /`fake` or `legit`/);
});

test('the three seeded invites are flagged and a real organization domain is not', () => {
  const lunar = score({
    subject: 'Edmonton Lunar New Year Extravaganza 2027',
    text: 'Dear vendor, You are invited to apply for the Edmonton Lunar New Year Extravaganza 2027. The application is https://docs.google.com/forms/d/e/example/viewform',
    senderDomain: 'gmail.com',
  });
  const agri = score({
    subject: 'Canadian Western Agribition 2026',
    text: 'Dear exhibitor, Join Canadian Western Agribition 2026. The booth fee is due with the application at https://docs.google.com/forms/d/e/example/viewform',
    senderDomain: 'outlook.com',
    localPart: 'canadianwesternagribiton',
  });
  const market = score({
    subject: 'Market Collective Holiday Market 2026',
    text: 'Dear vendor, We are writing to invite you to Market Collective Holiday Market 2026.',
    senderDomain: 'yahoo.com',
  });
  const legit = score({
    subject: 'Call for vendors: Foothills Highland Games 2027',
    text: 'Dear Celtic Coo, the Foothills Highland Games invite The Celtic Coo to take a booth. The vendor package is at https://foothillsgames.example.ca/vendors',
    senderDomain: 'foothillsgames.example.ca',
    localPart: 'vendors',
  });
  for (const result of [lunar, agri, market]) {
    assert.equal(result.flagged, true, result.reasons.join(','));
    assert.equal(result.flag, 'suspected_fake');
    assert.ok(result.score >= 7);
  }
  assert.equal(lunar.reasons.includes('free_mail'), true);
  assert.equal(lunar.reasons.includes('google_form') || lunar.features.google_form, true);
  assert.equal(agri.reasons.includes('lookalike_local'), true);
  assert.equal(agri.reasons.includes('booth_fee'), true);
  assert.equal(legit.flagged, false, legit.reasons.join(','));
  assert.equal(legit.features.free_mail, false);
});

test('a free-mail address on its own is not enough', () => {
  const note = score({
    subject: 'Question about a piper',
    text: 'Hello, can you suggest a piper for a family wedding in Calgary?',
    senderDomain: 'gmail.com',
  });
  assert.equal(note.flagged, false);
});

test('a flagged invite is stored as exhibitor_invitation and nothing is drafted or sent', async () => {
  const from = ['desk', 'gmail.com'].join('@');
  const sent = [];
  const inserts = [];
  const db = {
    prepare() {
      return {
        bind(...args) {
          return {
            async first() { return null; },
            async run() {
              inserts.push(args);
              return { success: true };
            },
          };
        },
      };
    },
  };
  const subject = 'Edmonton Lunar New Year Extravaganza 2027';
  const text = 'Dear vendor, You are invited to apply for the Edmonton Lunar New Year Extravaganza 2027. The application is https://docs.google.com/forms/d/e/example/viewform';
  const result = await handleInboundEmail({
    from,
    to: 'hello@celticcoo.ca',
    headers: new Headers({
      subject,
      from,
      'message-id': '<lunar-1@example.com>',
    }),
    raw: '',
    rawSize: 80,
    async forward() {},
    async reply() { sent.push('reply'); },
  }, {
    FORWARD_TO: 'owner@example.com',
    INTAKE_DB: db,
    ACK_REPLIES: 'on',
    CLARIFY_DRAFTS: 'drafts',
    EXHIBITOR_AUTO_SEND: 'on',
    EMAIL: { send: async () => { sent.push('email'); } },
  }, {
    parse: async () => ({
      subject,
      text,
      fromHeader: from,
      replyTo: '',
      messageId: '<lunar-1@example.com>',
      receivedAt: '2026-11-23T18:00:00.000Z',
      attachmentNote: '',
      attachmentCount: 0,
      parseError: '',
    }),
    classify: async () => ({
      category: 'other',
      confidence: 0.4,
      summary: 'Other message.',
      event: {},
      classifier: 'rules',
      reason: 'ai_ok',
    }),
  });
  assert.equal(result.outcome.category, 'exhibitor_invitation');
  assert.match(result.outcome.draftSkip, /suspected_fake/);
  assert.equal(sent.length, 0);
  const stored = inserts.find((args) => args.includes('exhibitor_invitation'));
  assert.ok(stored);
  assert.equal(stored.includes('pending_approval'), false);
  const flags = inserts.map((args) => args.find((value) => typeof value === 'string' && value.includes('suspected_fake'))).find(Boolean);
  assert.match(flags, /suspected_fake/);
  assert.equal(flags.includes('@'), false);
});

test('the manual organizer reply is a file and no send path loads it', () => {
  const template = readFileSync(join(root, 'data/replies/organizer-submission.txt'), 'utf8');
  assert.match(template, /https:\/\/celticcoo\.ca\/submit\//);
  assert.doesNotMatch(template, /@/);
  const srcDir = join(here, '../src');
  const blob = readdirSync(srcDir).filter((name) => name.endsWith('.js')).map((name) => readFileSync(join(srcDir, name), 'utf8')).join('\n');
  assert.equal(blob.includes('organizer-submission'), false);
});

test('the suspected-fake section lists a flagged row and skips the rest', () => {
  const text = suspectedFakeSection([
    { category: 'booking_inquiry', created_at: '2026-11-01T00:00:00.000Z', draft_skip_reason: '', red_flags: '{}' },
    {
      category: 'exhibitor_invitation',
      created_at: '2026-11-23T18:00:00.000Z',
      draft_skip_reason: 'suspected_fake',
      red_flags: JSON.stringify({ suspected_fake: true, suspected_fake_score: 9, suspected_fake_reasons: 'free_mail,generic_greeting' }),
    },
  ]);
  assert.match(text, /Suspected fake invites/);
  assert.match(text, /exhibitor_invitation/);
  assert.match(text, /score 9/);
  assert.match(text, /free_mail,generic_greeting/);
  assert.doesNotMatch(text, /booking_inquiry/);
  assert.equal(text.includes('@'), false);
});

test('assessFakeInvite fails closed when the input cannot be scored', () => {
  const result = assessFakeInvite(null);
  assert.equal(result.flagged, false);
});
