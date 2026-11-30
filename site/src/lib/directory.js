// Event and shop submissions from /submit.
// Stored in directory_submissions with status pending. The table check
// allows only pending. Nothing in this file publishes an event or a shop,
// and nothing here sends mail.
//
// Checks, in order: same origin, size, honeypot, Turnstile (action
// "directory"), the server-signed fill time, then the fields. A free-mail
// address is accepted. Refusals are submission_failures rows with source
// directory.

import listingConfig from '../../../data/listings.json' with { type: 'json' };
import { failureContext, logIntakeFailure } from './intake.js';
import { cleanUrl, listingsPaused } from './listing.js';
import { checkFormStamp } from './form-stamp.js';

export const DIRECTORY_TURNSTILE_ACTION = 'directory';
export const KINDS = ['event', 'vendor'];

const LIMITS = {
  name: 160,
  city: 80,
  venue: 160,
  dates: 80,
  role: 80,
  note: 600,
  perEmailPerDay: 3,
  perDayTotal: 30,
};

const PROVINCES = new Set(listingConfig.provinces.map(([id]) => id));

export const COPY = {
  turnstile: 'Please confirm you\'re a person, then send again.',
  tooFast: 'Please take a moment to check the form, then send it again.',
  stamp: 'Please reload the page and send the form again.',
  url: 'Add a public website or social page, starting with https://.',
  dates: 'Add the dates.',
  venue: 'Add the venue.',
  city: 'Add the city.',
  name: 'Add the name.',
  email: 'Add an email we can reply to.',
  thanks: 'Thanks. A person will check this before it goes on the site. Nothing is published from the form.',
};

export const DIRECTORY_INSERT_SQL = `INSERT INTO directory_submissions (
  id, created_at, updated_at, kind, status, name, city, province, venue, dates,
  public_url, public_json, submitter_name, submitter_email, submitter_role
) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function oneLine(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function one(formData, name) {
  if (!formData || typeof formData.get !== 'function') return '';
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

const EMAIL_RE = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

function cleanEmail(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 200 || !EMAIL_RE.test(text)) return '';
  const tld = text.split('.').pop();
  if (!/^[A-Za-z]{2,24}$/.test(tld)) return '';
  return text;
}

function datesOf(value) {
  const text = oneLine(value, LIMITS.dates + 1);
  if (!text || text.length > LIMITS.dates) return '';
  if (!/\b20\d{2}\b/.test(text)) return '';
  return text;
}

export function readDirectoryForm(formData) {
  return {
    kind: one(formData, 'kind'),
    honeypot: one(formData, 'directory_hp'),
    stamp: one(formData, 'form_stamp'),
    name: one(formData, 'name'),
    dates: one(formData, 'dates'),
    venue: one(formData, 'venue'),
    city: one(formData, 'city'),
    province: one(formData, 'province'),
    url: one(formData, 'url'),
    note: one(formData, 'note'),
    submitterName: one(formData, 'submitter_name'),
    email: one(formData, 'email'),
    role: one(formData, 'role'),
  };
}

export function validateDirectory(input) {
  const errors = {};
  const kind = KINDS.includes(input && input.kind) ? input.kind : '';
  if (!kind) errors.kind = COPY.name;
  const name = oneLine(input && input.name, LIMITS.name + 1);
  if (!name || name.length > LIMITS.name) errors.name = COPY.name;
  const city = oneLine(input && input.city, LIMITS.city + 1);
  if (!city || city.length > LIMITS.city) errors.city = COPY.city;
  const province = PROVINCES.has(input && input.province) ? input.province : '';
  const url = cleanUrl(input && input.url);
  if (!url) errors.url = COPY.url;
  let dates = '';
  let venue = '';
  if (kind === 'event') {
    dates = datesOf(input && input.dates);
    if (!dates) errors.dates = COPY.dates;
    venue = oneLine(input && input.venue, LIMITS.venue + 1);
    if (!venue || venue.length > LIMITS.venue) errors.venue = COPY.venue;
  } else {
    dates = datesOf(input && input.dates);
    venue = oneLine(input && input.venue, LIMITS.venue);
  }
  const email = cleanEmail(input && input.email);
  if (!email) errors.email = COPY.email;
  const submitterName = oneLine(input && input.submitterName, LIMITS.name + 1);
  if (!submitterName || submitterName.length > LIMITS.name) errors.submitter_name = COPY.name;
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      kind,
      name,
      city,
      province,
      venue,
      dates,
      url,
      note: oneLine(input.note, LIMITS.note),
      email,
      submitterName,
      role: oneLine(input.role, LIMITS.role),
    },
  };
}

const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...NO_STORE },
  });
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function html(status, heading, paragraphs = []) {
  const body = `<!doctype html><html lang="en-CA"><head><meta charset="utf-8"><title>${escapeHtml(heading)}</title></head><body><h1>${escapeHtml(heading)}</h1>${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}<p><a href="/submit/">Back to the form</a></p></body></html>`;
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...NO_STORE } });
}

function sameOrigin(request) {
  let url;
  try { url = new URL(request.url); } catch { return false; }
  const origin = request.headers.get('origin');
  if (origin) {
    try { return new URL(origin).host === url.host; } catch { return false; }
  }
  const site = request.headers.get('sec-fetch-site');
  if (site) return site === 'same-origin' || site === 'none';
  return true;
}

async function note(store, request, entry, token = '') {
  if (!store || typeof store.log !== 'function') return;
  try { await store.log({ ...entry, ...failureContext(request, token) }); } catch { /* logged by the caller when it matters */ }
}

function countOf(row) {
  const n = Number(row && (row.n ?? row['COUNT(*)']));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export async function directoryStoreFromEnv(env) {
  const db = env && env.INTAKE_DB;
  return {
    log: (entry) => logIntakeFailure(db, { ...entry, source: 'directory' }),
    paused: () => (db ? listingsPaused(db) : Promise.resolve(false)),
    counts: async (sinceIso, email) => {
      if (!db) return { total: 0, mine: 0 };
      try {
        const total = await db.prepare('SELECT COUNT(*) AS n FROM directory_submissions WHERE created_at >= ?').bind(sinceIso).first();
        const mine = await db.prepare('SELECT COUNT(*) AS n FROM directory_submissions WHERE created_at >= ? AND lower(submitter_email) = lower(?)').bind(sinceIso, email).first();
        return { total: countOf(total), mine: countOf(mine) };
      } catch {
        return { total: 0, mine: 0 };
      }
    },
    save: async (row) => {
      if (!db || typeof db.prepare !== 'function') {
        throw Object.assign(new Error('intake database is not configured'), { code: 'not_configured' });
      }
      const value = row.value;
      await db.prepare(DIRECTORY_INSERT_SQL).bind(
        row.id,
        row.createdAt,
        row.createdAt,
        value.kind,
        value.name,
        value.city,
        value.province,
        value.venue,
        value.dates,
        value.url,
        JSON.stringify({ name: value.name, city: value.city, province: value.province, venue: value.venue, dates: value.dates, url: value.url, note: value.note }),
        value.submitterName,
        value.email,
        value.role,
      ).run();
    },
  };
}

export async function handleDirectoryRequest(request, deps = {}) {
  const store = deps.store;
  const wants = (request.headers.get('accept') || '').includes('application/json');
  const now = deps.now ? deps.now() : new Date();
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST', ...NO_STORE } });
  }
  if (!sameOrigin(request)) {
    await note(store, request, { reason: 'origin', detail: '' });
    return wants ? json(403, { ok: false, code: 'origin' }) : html(403, 'That request did not come from this site.');
  }
  if (Number(request.headers.get('content-length') || 0) > 40000) {
    await note(store, request, { reason: 'too_large', detail: '' });
    return wants ? json(413, { ok: false, code: 'too_large' }) : html(413, 'That submission is too long.');
  }
  let formData;
  try { formData = await request.formData(); }
  catch {
    await note(store, request, { reason: 'unreadable', detail: '' });
    return wants ? json(400, { ok: false, code: 'unreadable' }) : html(400, 'We could not read that form.');
  }
  const token = one(formData, 'cf-turnstile-response');
  const input = readDirectoryForm(formData);
  const kind = KINDS.includes(input.kind) ? input.kind : 'event';
  if (input.honeypot) {
    await note(store, request, { reason: 'honeypot', detail: kind }, token);
    return wants ? json(200, { ok: true }) : html(200, 'Thanks', [COPY.thanks]);
  }
  if (typeof deps.verify !== 'function') {
    await note(store, request, { reason: 'turnstile_not_configured', detail: kind }, token);
    return wants ? json(403, { ok: false, code: 'turnstile_not_configured', errors: { turnstile: COPY.turnstile } }) : html(403, COPY.turnstile);
  }
  let verdict;
  try { verdict = await deps.verify(token, request); }
  catch { verdict = { ok: false, reason: 'turnstile_unavailable' }; }
  if (!verdict || verdict.ok !== true) {
    const reason = (verdict && verdict.reason) || 'turnstile_rejected';
    await note(store, request, { reason, detail: (verdict && verdict.detail) || '' }, token);
    return wants ? json(403, { ok: false, code: reason, errors: { turnstile: COPY.turnstile } }) : html(403, COPY.turnstile);
  }
  const stamped = await checkFormStamp(deps.env, input.stamp, kind, now.getTime());
  if (!stamped.ok) {
    await note(store, request, { reason: stamped.reason, detail: kind }, token);
    const message = stamped.reason === 'too_fast' ? COPY.tooFast : COPY.stamp;
    return wants ? json(400, { ok: false, code: stamped.reason, errors: { form_stamp: message } }) : html(400, message);
  }
  const result = validateDirectory(input);
  if (!result.ok) {
    const fields = Object.keys(result.errors).sort().join(',');
    await note(store, request, { reason: 'validation', detail: [kind, fields].filter(Boolean).join(',').slice(0, 120) }, token);
    return wants ? json(400, { ok: false, errors: result.errors }) : html(400, 'Please check the form.', Object.values(result.errors));
  }
  if (!store) {
    return wants ? json(503, { ok: false, code: 'not_configured' }) : html(503, 'The form is not available just now.');
  }
  if (await store.paused()) {
    await note(store, request, { reason: 'paused', detail: kind }, token);
    return wants ? json(503, { ok: false, code: 'paused' }) : html(503, 'The form is paused just now.');
  }
  const since = new Date(now.getTime() - 86_400_000).toISOString();
  const counts = await store.counts(since, result.value.email);
  if (counts.mine >= LIMITS.perEmailPerDay || counts.total >= LIMITS.perDayTotal) {
    const reason = counts.mine >= LIMITS.perEmailPerDay ? 'directory_sender_cap' : 'directory_daily_cap';
    await note(store, request, { reason, detail: kind }, token);
    return wants ? json(429, { ok: false, code: 'too_many' }) : html(429, 'That is enough for today. Please try again tomorrow.');
  }
  try {
    await store.save({ id: crypto.randomUUID(), createdAt: now.toISOString(), value: result.value });
  } catch {
    await note(store, request, { reason: 'store_failed', detail: kind }, token);
    return wants ? json(503, { ok: false, code: 'store_failed' }) : html(503, 'We could not store that just now.');
  }
  console.log(JSON.stringify({ message: 'directory stored', kind, status: 'pending' }));
  return wants ? json(200, { ok: true, stored: true, status: 'pending' }) : html(200, 'Thanks', [COPY.thanks]);
}
