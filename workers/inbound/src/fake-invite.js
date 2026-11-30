// Flags vendor, market, craft-fair, and trade-show invitations that look fake.
// The score is weighted features plus token similarity to data/intake/fake-invite-examples.json.
// No network call. A flagged note is not replied to. See data/intake/README.md.

import examplesFile from '../../../data/intake/fake-invite-examples.json' with { type: 'json' };
import { fold } from '../../../shared/triage/text.js';

export const FLAG_THRESHOLD = 7;

const WEIGHTS = {
  free_mail: 2,
  generic_greeting: 2,
  omits_coo: 1,
  cold_invite: 1,
  external_application: 2,
  booth_fee: 1,
  lookalike_local: 3,
};

export const FREE_MAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'yahoo.ca',
  'ymail.com',
  'icloud.com',
  'me.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'gmx.com',
  'mail.com',
]);

const GREETING_RE = /\bdear\s+(?:vendors?|exhibitors?|artisans?|crafters?|sir or madam|business owner)\b/i;
const COLD_RE = /\b(?:as you requested|your application|you applied|following up on your|thanks for applying|you asked us|you registered)\b/i;
const EXTERNAL_RE = /https?:\/\/[^\s<>"']*(?:docs\.google\.com\/forms|forms\.gle|google\.com\/forms|jotform\.com|typeform\.com|forms\.office\.com)/i;
const GOOGLE_FORM_RE = /(?:docs\.google\.com\/forms|forms\.gle|google\.com\/forms|google form)/i;
const BOOTH_FEE_RE = /\b(?:booth|stall|table|exhibitor)\s+fees?\b|\bfees?\b[^.\n]{0,40}\b(?:booth|stall)\b/i;
const COO_RE = /celtic\s+coo/i;

function tokensOf(value) {
  const out = new Set();
  for (const word of fold(value).split(/[^a-z0-9]+/)) {
    if (word.length > 2) out.add(word);
  }
  return out;
}

function jaccard(left, right) {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  const union = left.size + right.size - shared;
  return union ? shared / union : 0;
}

function compact(value) {
  return fold(value).replace(/[^a-z]/g, '').slice(0, 80);
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a || !b) return Math.max(a.length, b.length);
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = i - 1;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const next = a[i - 1] === b[j - 1] ? prev : Math.min(prev, row[j - 1], row[j]) + 1;
      prev = row[j];
      row[j] = next;
    }
  }
  return row[b.length];
}

export function splitSender(from) {
  const text = String(from || '').toLowerCase();
  const match = text.match(/([a-z0-9._+-]{1,64})@([a-z0-9.-]+\.[a-z]{2,24})/);
  if (!match) return { local: '', domain: '' };
  return { local: match[1].split('+')[0], domain: match[2] };
}

export function lookalikeLocal(local, eventName) {
  const left = compact(local);
  const right = compact(eventName);
  if (left.length < 8 || right.length < 8) return false;
  if (left === right) return false;
  if (left.includes(right) || right.includes(left)) return Math.abs(left.length - right.length) <= 2;
  if (Math.abs(left.length - right.length) > 2) return false;
  const distance = levenshtein(left, right);
  return distance > 0 && distance <= 2;
}

function eventNameFrom(subject) {
  return String(subject || '')
    .replace(/^(?:re|fwd?)\s*:\s*/i, '')
    .replace(/^(?:vendor invitation|vendor invite|call for vendors|exhibitor invitation|invitation to exhibit)\s*[:\-]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export function inviteFeatures({ subject, text, from, senderDomain, localPart } = {}) {
  const parsed = splitSender(from);
  const domain = String(senderDomain || parsed.domain || '').toLowerCase();
  const local = String(localPart || parsed.local || '').toLowerCase();
  const blob = `${subject || ''}\n${text || ''}`;
  const eventName = eventNameFrom(subject);
  return {
    free_mail: FREE_MAIL_DOMAINS.has(domain),
    generic_greeting: GREETING_RE.test(blob),
    omits_coo: !COO_RE.test(blob),
    cold_invite: !COLD_RE.test(blob),
    external_application: EXTERNAL_RE.test(blob),
    google_form: GOOGLE_FORM_RE.test(blob),
    booth_fee: BOOTH_FEE_RE.test(blob),
    lookalike_local: lookalikeLocal(local, eventName),
    event_name: eventName,
    sender_domain: domain,
  };
}

function exampleText(example) {
  return [example.event_name, example.summary, example.note].filter(Boolean).join(' ');
}

function labelled(examples) {
  const list = Array.isArray(examples) ? examples : [];
  return list.filter((example) => example && (example.label === 'fake' || example.label === 'legit'));
}

export function scoreFakeInvite(input = {}, examples = examplesFile.examples) {
  const features = inviteFeatures(input);
  const reasons = [];
  let score = 0;
  for (const [key, weight] of Object.entries(WEIGHTS)) {
    if (features[key]) {
      score += weight;
      reasons.push(key);
    }
  }
  if (features.google_form) reasons.push('google_form');
  const live = tokensOf(`${features.event_name}\n${input.subject || ''}\n${input.text || ''}`);
  let bestFake = 0;
  let bestLegit = 0;
  for (const example of labelled(examples)) {
    const similarity = jaccard(live, tokensOf(exampleText(example)));
    if (example.label === 'fake') bestFake = Math.max(bestFake, similarity);
    else bestLegit = Math.max(bestLegit, similarity);
  }
  const bonus = Math.round(bestFake * 5);
  const penalty = Math.round(bestLegit * 5);
  score += bonus;
  score -= penalty;
  if (bonus > 0 && bestFake >= bestLegit && bestFake >= 0.34) reasons.push('similar_fake');
  if (penalty > 0 && bestLegit > bestFake) reasons.push('similar_legit');
  const inviteShaped = features.generic_greeting || features.external_application || features.booth_fee
    || features.lookalike_local || reasons.includes('similar_fake');
  const flagged = inviteShaped && score >= FLAG_THRESHOLD;
  return {
    flagged,
    flag: flagged ? 'suspected_fake' : '',
    score,
    reasons,
    features,
  };
}

export function assessFakeInvite(input, examples) {
  try {
    return scoreFakeInvite(input, examples);
  } catch {
    return { flagged: false, flag: '', score: 0, reasons: [], features: {} };
  }
}

export function suspectedFakeSection(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const hits = list.filter((row) => {
    const skip = String(row && row.draft_skip_reason || '');
    const flags = String(row && row.red_flags || '');
    return skip.split(',').includes('suspected_fake') || flags.includes('suspected_fake');
  });
  const lines = ['Suspected fake invites', ''];
  if (!hits.length) {
    lines.push('None in this set.');
    return lines.join('\n');
  }
  for (const row of hits) {
    let score = '';
    let why = '';
    try {
      const parsed = JSON.parse(String(row.red_flags || '{}'));
      if (Number.isFinite(Number(parsed.suspected_fake_score))) score = String(parsed.suspected_fake_score);
      why = String(parsed.suspected_fake_reasons || '').replace(/[^a-z0-9_,]/g, '');
    } catch { /* the row still counts */ }
    lines.push([row.category || 'exhibitor_invitation', row.created_at || '', score && `score ${score}`, why].filter(Boolean).join(' | '));
  }
  return lines.join('\n');
}
