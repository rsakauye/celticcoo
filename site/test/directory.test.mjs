import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  DIRECTORY_INSERT_SQL,
  handleDirectoryRequest,
  directoryStoreFromEnv,
  validateDirectory,
} from '../src/lib/directory.js';
import { issueFormStamp } from '../src/lib/form-stamp.js';
import { LISTED_PERFORMERS_SQL, handleListingRequest, handlePerformersRequest, listingStoreFromEnv } from '../src/lib/listing.js';

const here = dirname(fileURLToPath(import.meta.url));
const site = join(here, '..');
const root = join(site, '..');
const NOW = new Date('2026-11-30T18:00:00.000Z');
const ENV = { TURNSTILE_SECRET: 'test-secret', TURNSTILE_HOSTNAMES: 'celticcoo.ca' };
const passTurnstile = async () => ({ ok: true });

function migrated() {
  const db = new DatabaseSync(':memory:');
  for (const name of readdirSync(join(site, 'migrations')).filter((file) => file.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(site, 'migrations', name), 'utf8'));
  }
  return db;
}

function d1(db) {
  const plain = (row) => (row ? { ...row } : null);
  return {
    raw: db,
    prepare(sql) {
      const make = (args) => ({
        bind: (...next) => make(next),
        async first() { return plain(db.prepare(sql).get(...args)); },
        async all() { return { results: db.prepare(sql).all(...args).map(plain) }; },
        async run() { const result = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(result.changes) } }; },
      });
      return make([]);
    },
  };
}

function post(fields, extra = {}) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  return new Request('https://celticcoo.ca/api/directory', {
    method: 'POST',
    headers: { accept: 'application/json', origin: 'https://celticcoo.ca', ...(extra.headers || {}) },
    body,
  });
}

const gmail = ['organizer', 'gmail.com'].join('@');

function eventFields(extra = {}) {
  return {
    kind: 'event',
    name: 'Foothills Highland Games',
    dates: '2027-07-10 to 2027-07-11',
    venue: 'Millarville Fairgrounds',
    city: 'Millarville',
    province: 'AB',
    url: 'https://foothillsgames.example.ca/vendors',
    submitter_name: 'Sample Organizer',
    email: gmail,
    role: 'organizer',
    directory_hp: '',
    'cf-turnstile-response': 'token-ok',
    ...extra,
  };
}

async function ready(fields, now = NOW) {
  const stamp = await issueFormStamp(ENV, fields.kind || 'event', now.getTime() - 5_000);
  return { ...fields, form_stamp: stamp };
}

test('an event needs a public link, dates, venue, and city, and a free-mail address is accepted', async () => {
  assert.equal(validateDirectory({
    kind: 'event', name: 'Games', dates: '2027-08-01', venue: 'The field', city: 'Red Deer', province: 'AB',
    url: 'https://games.example.ca/', email: gmail, submitterName: 'Sample Organizer',
  }).ok, true);
  for (const drop of ['url', 'dates', 'venue', 'city']) {
    const input = {
      kind: 'event', name: 'Games', dates: '2027-08-01', venue: 'The field', city: 'Red Deer', province: 'AB',
      url: 'https://games.example.ca/', email: gmail, submitterName: 'Sample Organizer',
    };
    input[drop] = '';
    assert.equal(validateDirectory(input).ok, false, drop);
    assert.ok(validateDirectory(input).errors[drop], drop);
  }
  assert.equal(validateDirectory({
    kind: 'event', name: 'Games', dates: 'soon', venue: 'The field', city: 'Red Deer', province: 'AB',
    url: 'javascript:alert(1)', email: gmail, submitterName: 'Sample Organizer',
  }).ok, false);
});

test('a shop needs a public link and a city, not a venue or dates', () => {
  const shop = validateDirectory({
    kind: 'vendor', name: 'Sample Kiltmaker', city: 'Calgary', province: 'AB',
    url: 'https://kilts.example.ca/', email: gmail, submitterName: 'Sample Maker',
  });
  assert.equal(shop.ok, true);
  assert.equal(validateDirectory({
    kind: 'vendor', name: 'Sample Kiltmaker', city: '', province: 'AB',
    url: 'https://kilts.example.ca/', email: gmail, submitterName: 'Sample Maker',
  }).errors.city, 'Add the city.');
});

test('honeypot, missing Turnstile, a fast fill, and a missing field are logged and not stored', async () => {
  const db = d1(migrated());
  const store = await directoryStoreFromEnv({ ...ENV, INTAKE_DB: db });
  const count = () => db.raw.prepare('SELECT COUNT(*) AS n FROM directory_submissions').get().n;
  const reasons = () => db.raw.prepare('SELECT reason, source FROM submission_failures').all();

  const honey = await handleDirectoryRequest(post(await ready(eventFields({ directory_hp: 'bot' }))), {
    env: ENV, verify: passTurnstile, store, now: () => NOW,
  });
  assert.equal(honey.status, 200);
  assert.equal(count(), 0);

  const bare = await handleDirectoryRequest(post(await ready(eventFields())), { env: ENV, store, now: () => NOW });
  assert.equal(bare.status, 403);
  assert.equal((await bare.json()).code, 'turnstile_not_configured');

  const fastStamp = await issueFormStamp(ENV, 'event', NOW.getTime());
  const fast = await handleDirectoryRequest(post(eventFields({ form_stamp: fastStamp })), {
    env: ENV, verify: passTurnstile, store, now: () => NOW,
  });
  assert.equal(fast.status, 400);
  assert.equal((await fast.json()).code, 'too_fast');

  const missingVenue = await handleDirectoryRequest(post(await ready(eventFields({ venue: '' }))), {
    env: ENV, verify: passTurnstile, store, now: () => NOW,
  });
  assert.equal(missingVenue.status, 400);
  assert.equal(count(), 0);
  const logged = reasons().map((row) => `${row.source}:${row.reason}`);
  for (const code of ['directory:honeypot', 'directory:turnstile_not_configured', 'directory:too_fast', 'directory:validation']) {
    assert.equal(logged.includes(code), true, code);
  }
});

test('a stored event stays pending and cannot be published from the form', async () => {
  const db = d1(migrated());
  const store = await directoryStoreFromEnv({ ...ENV, INTAKE_DB: db });
  const res = await handleDirectoryRequest(post(await ready(eventFields())), {
    env: ENV, verify: passTurnstile, store, now: () => NOW,
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'pending');
  const row = db.raw.prepare('SELECT status, kind, public_url, submitter_email FROM directory_submissions').get();
  assert.equal(row.status, 'pending');
  assert.equal(row.kind, 'event');
  assert.equal(row.public_url, 'https://foothillsgames.example.ca/vendors');
  assert.equal(row.submitter_email, gmail);
  assert.throws(() => db.raw.prepare("UPDATE directory_submissions SET status = 'listed'").run());
  assert.match(DIRECTORY_INSERT_SQL, /'pending'/);
  assert.doesNotMatch(readFileSync(join(site, 'src/lib/directory.js'), 'utf8'), /status\s*=\s*'listed'/);
  assert.doesNotMatch(readFileSync(join(site, 'src/lib/data.js'), 'utf8'), /directory_submissions/);
  assert.doesNotMatch(readFileSync(join(root, 'data/events_manual.json'), 'utf8'), /Foothills Highland Games 2099/);
  const page = readFileSync(join(site, 'src/pages/submit/index.astro'), 'utf8');
  assert.match(page, /DirectoryForm kind="event"/);
  assert.match(page, /DirectoryForm kind="vendor"/);
  assert.match(page, /data-directory-turnstile|directory-turnstile/);
  const form = readFileSync(join(site, 'src/components/DirectoryForm.astro'), 'utf8');
  assert.match(form, /name="directory_hp"/);
  assert.match(form, /name="form_stamp"/);
  assert.match(form, /name="dates"/);
  assert.match(form, /name="venue"/);
});

test('a performer listing is not public until a person marks it listed', async () => {
  const db = d1(migrated());
  const store = listingStoreFromEnv({ INTAKE_DB: db });
  const fields = {
    kind: 'performer', name: 'Foothills Piper', acts: ['solo-piper'], size: 'solo', city: 'Okotoks', province: 'AB',
    travel: 'province', services: ['weddings'], blurb: 'Solo piper for weddings and Burns suppers across southern Alberta.',
    links: 'https://piper.example.ca/', email: 'piper@example.com', submitter_name: 'Sample Submitter', role: 'self',
    adult_confirm: 'yes', terms_confirm: 'yes', 'cf-turnstile-response': 'token-ok',
  };
  function listingRequest() {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    return new Request('https://celticcoo.ca/api/listing', {
      method: 'POST',
      headers: { accept: 'application/json', origin: 'https://celticcoo.ca' },
      body,
    });
  }
  const saved = await handleListingRequest(listingRequest(), { verify: passTurnstile, store, now: () => NOW });
  assert.equal(saved.status, 200);
  assert.equal(db.raw.prepare('SELECT status FROM listings').get().status, 'pending');
  const hidden = await handlePerformersRequest(new Request('https://celticcoo.ca/api/performers'), { INTAKE_DB: db });
  assert.equal((await hidden.json()).listings.length, 0);
  assert.match(LISTED_PERFORMERS_SQL, /status = 'listed'/);
  const skipped = await handleListingRequest(listingRequest(), { store, now: () => NOW });
  assert.equal(skipped.status, 403);
  assert.equal((await skipped.json()).code, 'turnstile_not_configured');
});
