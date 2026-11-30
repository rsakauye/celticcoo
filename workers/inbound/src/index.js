// Inbound mail for hello@celticcoo.ca, intake@in.thecelticcoo.com, and
// intake@in.celticcoo.ca. intake@ is the internal pipeline address.
// Customer-facing copy stays hello@.
//
// The forward to env.FORWARD_TO happens before parse, classify, D1, or GitHub.
// FORWARD_TO is injected at deploy from a secret. It is not in this repo.
// A later step throwing does not undo a forward that already succeeded.
// If the forward itself does not happen, this handler throws so Email Routing
// does not treat the delivery as finished, except when the platform says the
// message cannot be forwarded. In that case the row is still stored.
//
// Email content is untrusted. It can only be logged, classified, and, for an
// event listing or a correction, turned into a GitHub issue when both
// GITHUB_TOKEN and INBOUND_ISSUES_REPO are set. The repo must be private, and
// it must not be the public product repo. Until that var is set, issues stay off.
// No URL from the message is fetched. ACK_REPLIES still defaults to off.
// A clarifying draft is stored and shown for approval. This handler does not
// send that draft to the original sender. Approval is a POST to /r/<id>
// or POST /api/drafts/<id>/approve. The trust score is advisory. No score sends.
// A message that is only "stop" or "unsubscribe" is recorded as an opt-out.
// Further non-transactional mail to that address is not sent.
// There is no addresses field in wrangler.jsonc, so deploying this Worker does
// not change Email Routing rules or apex MX. The owner manages routing in the
// dashboard, including the intake@in.thecelticcoo.com and
// intake@in.celticcoo.ca rules.

import { automatedReason, maybeAcknowledge } from './ack.js';
import { classifyMessage, modelName, safeReason } from './classify.js';
import { assessFakeInvite } from './fake-invite.js';
import { planDraft } from './clarify.js';
import {
  EXHIBITOR_CATEGORY,
  autoSendMode,
  exhibitorDraftSkipReason,
  exhibitorView,
  extractExhibitor,
  saveExhibitor,
} from './exhibitor.js';
import { buildIssue, fileGitHubIssue, issuesRepo, shouldFile, workerToken } from './issue.js';
import { isOptOutMessage, optOutStatus, recordOptOut } from './optout.js';
import { dedupeKey, parseInbound } from './parse.js';
import { handleApprovalApi } from './approval.js';
import { handleListingsApi, handleListingsPage, runListingJobs } from './listings.js';
import { aiNamePass, exportReason, redactOutsideD1Many } from './redact.js';
import { runRetention } from './retention.js';
import { applyReview, handleReviewRequest, sendReviewNote } from './review.js';
import { loadThread, markIssue, upsertInbound } from './store.js';
import { assessTrust, storedTrust } from './trust.js';
import {
  codeOf,
  envelopeAddress,
  firstEmail,
  isBookingsRecipient,
  isTriageRecipient,
  oneEmail,
  oneLine,
  originalSender,
} from './text.js';

export function forwardDestination(env) {
  return oneEmail(env && env.FORWARD_TO);
}

export async function forwardCopy(message, env) {
  const to = forwardDestination(env);
  if (!to) return { status: 'skipped', error: 'forward_not_configured' };
  if (!message || typeof message.forward !== 'function') return { status: 'failed', error: 'forward_unavailable' };
  if (message.canBeForwarded === false) return { status: 'skipped', error: 'not_forwardable' };
  try {
    await message.forward(to);
    return { status: 'sent', error: '' };
  } catch (err) {
    console.error(JSON.stringify({
      message: 'inbound forward failed',
      code: codeOf(err) === 'error' ? 'forward_failed' : codeOf(err),
    }));
    return { status: 'failed', error: 'forward_failed' };
  }
}

function logOutcome(fields, deps) {
  const line = JSON.stringify({ message: 'inbound email', ...fields });
  if (deps && typeof deps.log === 'function') deps.log(line);
  else console.log(line);
}

function namePassFor(env, deps) {
  if (typeof deps.namePass === 'function') return deps.namePass;
  const ai = env && env.AI;
  if (!ai || typeof ai.run !== 'function') return null;
  const run = ai.run;
  return (text) => aiNamePass(text, (model, payload) => run.call(ai, model, payload), modelName(env));
}

async function issueFields(classification, env, deps) {
  const event = classification.event || {};
  const pass = namePassFor(env, deps);
  const [summary, title, host] = await redactOutsideD1Many(
    [classification.summary, event.title, event.host],
    pass ? { namePass: pass } : {},
  );
  return { summary, event: { ...event, title, host } };
}

async function fileIfNeeded({ saved, classification, parsed, draft, forward, env, deps }) {
  const canFile = forward.status === 'sent' || forward.error === 'not_forwardable';
  if (!canFile || !shouldFile(classification.category) || saved.issueStatus === 'filed') {
    return { issueStatus: saved.issueStatus || 'skipped', issueUrl: saved.issueUrl || '', errorCode: '' };
  }
  const token = workerToken(env);
  const repo = issuesRepo(env);
  if (!token || !repo) {
    try { await markIssue(env.INTAKE_DB, saved.id, 'failed', '', null, 'issue_not_configured'); } catch { /* logged below */ }
    return { issueStatus: 'failed', issueUrl: '', errorCode: 'issue_not_configured' };
  }
  const exported = await issueFields(classification, env, deps);
  const issue = buildIssue({
    id: saved.id,
    category: classification.category,
    confidence: classification.confidence,
    summary: exported.summary,
    event: exported.event,
    classifier: classification.classifier,
    attachmentCount: parsed.attachmentCount,
    clarifyStatus: draft ? draft.status : '',
    clarifyDraft: draft ? draft.draft : '',
    clarifyReasons: draft ? draft.reasons : [],
  });
  if (!issue) return { issueStatus: 'skipped', issueUrl: '', errorCode: '' };
  try {
    const filed = await fileGitHubIssue({
      token,
      repo,
      issue,
      fetchImpl: deps.fetch,
    });
    await markIssue(env.INTAKE_DB, saved.id, 'filed', filed.url, filed.number, '');
    return { issueStatus: 'filed', issueUrl: filed.url, errorCode: '' };
  } catch (err) {
    const code = codeOf(err) === 'error' ? 'issue_failed' : codeOf(err);
    try { await markIssue(env.INTAKE_DB, saved.id, 'failed', '', null, code); } catch { /* the forward already happened */ }
    return { issueStatus: 'failed', issueUrl: '', errorCode: code };
  }
}

async function rememberOptOut(env, emails, createdAt) {
  const seen = new Set();
  for (const value of emails) {
    const email = oneEmail(envelopeAddress(value));
    if (!email || seen.has(email)) continue;
    seen.add(email);
    try {
      await recordOptOut(env && env.INTAKE_DB, email, createdAt);
    } catch (err) {
      console.error(JSON.stringify({
        message: 'opt-out record failed',
        code: codeOf(err) === 'error' ? 'opt_out_store_failed' : codeOf(err),
      }));
    }
  }
}

async function processHello(message, env, deps, forward) {
  const now = deps.now ? deps.now() : new Date();
  const createdAt = now.toISOString();
  const parsed = typeof deps.parse === 'function'
    ? await deps.parse(message, now)
    : await parseInbound(message, now);
  const optingOut = isOptOutMessage(parsed.subject, parsed.text);
  const resolved = originalSender(message, parsed);
  const sender = resolved.email || oneEmail(envelopeAddress(message.from));
  // reply_to keeps the Reply-To header. A forward-header address is stored
  // there only when Reply-To has no email, so a later approval can still
  // reach the person. from_header stays the From header.
  let replyTo = parsed.replyTo || '';
  if (!firstEmail(replyTo) && resolved.forward && resolved.email) replyTo = resolved.email;
  if (optingOut) await rememberOptOut(env, [message.from, parsed.replyTo, sender], createdAt);
  const stopStatus = optingOut ? 'opted_out' : await optOutStatus(env && env.INTAKE_DB, sender);
  const classification = typeof deps.classify === 'function'
    ? await deps.classify(parsed, env)
    : await classifyMessage({ subject: parsed.subject, text: parsed.text }, env, deps);
  const fake = assessFakeInvite({ subject: parsed.subject, text: parsed.text, from: sender });
  if (fake.flagged) {
    classification.category = EXHIBITOR_CATEGORY;
    classification.fakeInvite = fake;
  }
  let trust = { score: 20, reasons: [{ code: 'ai_check_failed', delta: 0 }], autoSend: false };
  try {
    trust = await assessTrust({ message, parsed, classification, env, deps, now });
  } catch (err) {
    console.error(JSON.stringify({ message: 'inbound trust failed', code: codeOf(err) }));
  }
  const stored = storedTrust(trust);
  if (fake.flagged) {
    let flags = {};
    try { flags = JSON.parse(stored.redFlags || '{}'); } catch { flags = {}; }
    if (!flags || typeof flags !== 'object' || Array.isArray(flags)) flags = {};
    flags.suspected_fake = true;
    flags.suspected_fake_score = fake.score;
    flags.suspected_fake_reasons = fake.reasons.join(',');
    stored.redFlags = JSON.stringify(flags);
  }
  let draftSkipReason = automatedReason(message, {
    fromHeader: parsed.fromHeader,
    replyTo: parsed.replyTo,
    sender,
  });
  // Vendor calls often arrive as newsletters with List-Unsubscribe. That
  // header alone must not drop the exhibitor reply draft. Other skip codes
  // still apply, and other categories still skip on this header.
  if (classification.category === EXHIBITOR_CATEGORY) {
    draftSkipReason = exhibitorDraftSkipReason(draftSkipReason);
  }
  if (fake.flagged) {
    draftSkipReason = [draftSkipReason, 'suspected_fake'].filter(Boolean).join(',');
  }
  const key = await dedupeKey(message, parsed.subject);
  // Earlier notes in the same conversation, so a reply that answers a question
  // we asked is read together with the note it answers. Only looked up when a
  // draft could be planned at all.
  const canDraft = stopStatus !== 'opted_out' && draftSkipReason === '' && classification.category !== 'spam';
  const thread = canDraft
    ? await loadThread(env && env.INTAKE_DB, {
      envelopeTo: oneLine(envelopeAddress(message.to), 200),
      sender,
      subject: parsed.subject,
      dedupeKey: key,
      now,
    })
    : [];
  let draft = stopStatus === 'opted_out' ? null : planDraft({
    category: classification.category,
    event: classification.event,
    subject: parsed.subject,
    text: parsed.text,
    now,
    env,
    automated: draftSkipReason !== '',
    thread,
  });
  if (draft && draft.skip) {
    draftSkipReason = draftSkipReason || draft.skip;
    draft = null;
  }
  // Exhibitor and vendor calls get a private structured record. The contact
  // details on it never go to an issue or a public page.
  const exhibitor = classification.category === EXHIBITOR_CATEGORY
    ? extractExhibitor({
      subject: parsed.subject,
      text: parsed.text,
      event: classification.event,
      ai: classification.exhibitor,
      fromHeader: parsed.fromHeader,
      replyTo,
      sender,
    })
    : null;
  if (exhibitor) {
    const fields = JSON.parse(stored.missingFields || '[]');
    stored.missingFields = JSON.stringify([...new Set([...fields, ...exhibitor.missing_fields])]);
    if (fake.flagged) exhibitor.review_flags = [...new Set([...(exhibitor.review_flags || []), 'suspected_fake'])];
  }
  const errorCode = [forward.error, parsed.parseError, optingOut ? 'opt_out' : ''].filter(Boolean).join(',') || '';
  const row = {
    id: deps.uuid ? deps.uuid() : crypto.randomUUID(),
    createdAt,
    receivedAt: parsed.receivedAt || createdAt,
    dedupeKey: key,
    messageId: oneLine(parsed.messageId, 500),
    envelopeFrom: oneLine(envelopeAddress(message.from), 200),
    envelopeTo: oneLine(envelopeAddress(message.to), 200),
    fromHeader: parsed.fromHeader || '',
    replyTo,
    subject: parsed.subject || '',
    textBody: parsed.text || '',
    attachmentNote: parsed.attachmentNote || '',
    category: classification.category,
    confidence: classification.confidence,
    summary: classification.summary,
    extractedJson: JSON.stringify(classification.event || {}),
    classifier: classification.classifier === 'ai' ? 'ai' : 'rules',
    classifierReason: safeReason(
      classification.detailSlug
        ? `${classification.reason}:${classification.detailSlug}`
        : classification.reason,
    ),
    clarifyStatus: draft ? draft.status : '',
    clarifyDraft: draft ? draft.draft : '',
    clarifyReasons: draft ? draft.reasons.join(',') : '',
    draftSkipReason,
    trustScore: stored.score,
    trustReasons: stored.reasons,
    missingFields: stored.missingFields,
    redFlags: stored.redFlags,
    forwardStatus: forward.status,
    issueStatus: 'skipped',
    errorCode: oneLine(errorCode, 80),
    rawSize: Number(message.rawSize) || 0,
  };
  let saved;
  try {
    saved = await upsertInbound(env && env.INTAKE_DB, row);
  } catch (err) {
    // Until 0011_exhibitor_category.sql is applied, the category check
    // rejects exhibitor_invitation. Store the row as other so it is kept.
    if (row.category !== EXHIBITOR_CATEGORY) throw err;
    row.category = 'other';
    row.classifierReason = safeReason(`${row.classifierReason}:exhibitor_fallback`);
    saved = await upsertInbound(env && env.INTAKE_DB, row);
  }
  if (exhibitor) {
    await saveExhibitor(env && env.INTAKE_DB, {
      inboundEmailId: saved.id,
      messageId: row.messageId,
      now,
      record: exhibitor,
      confidence: classification.confidence,
      classifier: row.classifier,
    });
  }
  const issue = optingOut
    ? { issueStatus: 'skipped', issueUrl: '', errorCode: 'opt_out' }
    : await fileIfNeeded({ saved, classification, parsed, draft, forward, env, deps });
  let reviewStatus = '';
  if (draft) {
    const review = await sendReviewNote(env, {
      id: saved.id,
      category: classification.category,
      reasons: draft.reasons,
      draft: draft.draft,
      recipient: sender,
      forwardStatus: forward.status,
      subject: parsed.subject || '',
      original: parsed.text || '',
      senderLabel: parsed.fromHeader || sender || envelopeAddress(message.from),
      exhibitor: exhibitor ? exhibitorView({ ...exhibitor, status: 'new', confidence: classification.confidence, classifier: row.classifier, missing_fields: JSON.stringify(exhibitor.missing_fields), review_flags: JSON.stringify(exhibitor.review_flags) }) : null,
    }, deps);
    reviewStatus = review.status;
  }
  // EXHIBITOR_AUTO_SEND is off by default and stays off for the first week.
  // When it is on, the same approval path sends, behind the send guard
  // (kill switch, hold, 40 a day cap), the opt-out list, the automated-mail
  // skip, and one reply per thread. Off means a person approves every reply.
  let autoSend = '';
  if (draft && exhibitor && !fake.flagged && autoSendMode(env) === 'on' && stopStatus === 'allowed' && draftSkipReason === '') {
    try {
      const result = await applyReview({
        env,
        fields: { action: 'approve', inboundId: saved.id, draft: null, mode: 'auto' },
        deps,
      });
      autoSend = result.code;
    } catch (err) {
      autoSend = codeOf(err);
    }
  }
  if (forward.status === 'sent' && stopStatus === 'allowed' && !fake.flagged) {
    try {
      await maybeAcknowledge(message, env, { ...deps, sender });
    } catch (err) {
      console.error(JSON.stringify({ message: 'inbound ack failed', code: codeOf(err) }));
    }
  }
  return {
    id: saved.id,
    category: classification.category,
    classifier: classification.classifier,
    forwardStatus: forward.status,
    issueStatus: issue.issueStatus,
    issueUrl: issue.issueUrl,
    errorCode: issue.errorCode || row.errorCode,
    reason: row.classifierReason,
    reviewStatus,
    trustScore: stored.score,
    draftSkip: draftSkipReason,
    autoSend,
  };
}

export async function handleInboundEmail(message, env, deps = {}) {
  const forward = await forwardCopy(message, env);
  let outcome = null;
  try {
    if (!isTriageRecipient(message && message.to)) {
      if (isBookingsRecipient(message && message.to)) {
        const now = deps.now ? deps.now() : new Date();
        let parsed = null;
        try {
          parsed = typeof deps.parse === 'function'
            ? await deps.parse(message, now)
            : await parseInbound(message, now);
        } catch {
          parsed = null;
        }
        if (parsed && isOptOutMessage(parsed.subject, parsed.text)) {
          const resolved = originalSender(message, parsed);
          await rememberOptOut(env, [message.from, parsed.replyTo, resolved.email], now.toISOString());
          outcome = {
            skipped: 'opt_out',
            forwardStatus: forward.status,
            errorCode: [forward.error, 'opt_out'].filter(Boolean).join(','),
          };
        } else {
          outcome = { skipped: 'not_hello', forwardStatus: forward.status, errorCode: forward.error };
        }
      } else {
        outcome = { skipped: 'not_hello', forwardStatus: forward.status, errorCode: forward.error };
      }
    } else {
      outcome = await processHello(message, env, deps, forward);
    }
  } catch (err) {
    console.error(JSON.stringify({ message: 'inbound triage failed', code: codeOf(err) }));
    outcome = { forwardStatus: forward.status, errorCode: forward.error || codeOf(err) };
  }
  logOutcome({
    id: outcome && outcome.id || '',
    category: outcome && outcome.category || '',
    classifier: outcome && outcome.classifier || '',
    forward: forward.status,
    issue: outcome && outcome.issueStatus || '',
    code: (outcome && outcome.errorCode) || forward.error || '',
    reason: exportReason((outcome && outcome.reason) || ''),
    trust: outcome && Number.isInteger(outcome.trustScore) ? outcome.trustScore : '',
    draft_skip: (outcome && outcome.draftSkip) || '',
  }, deps);
  if (forward.status !== 'sent' && forward.error !== 'not_forwardable') {
    const error = new Error('inbound forward failed');
    error.code = forward.error || 'forward_failed';
    throw error;
  }
  return { forward, outcome };
}

export function handleFetch(request, env, deps) {
  const url = new URL(request.url);
  if (url.pathname === '/api/listings') return handleListingsApi(request, env, deps);
  if (url.pathname === '/listings' || url.pathname.startsWith('/listings/')) return handleListingsPage(request, env, deps);
  if (url.pathname === '/api/queue' || url.pathname.startsWith('/api/drafts/') || url.pathname.startsWith('/api/exhibitors/')) {
    return handleApprovalApi(request, env, deps);
  }
  return handleReviewRequest(request, env, deps);
}

export async function handleScheduled(env, deps = {}) {
  const log = typeof deps.log === 'function' ? deps.log : console.log;
  const now = deps.now ? deps.now() : new Date();
  let retention;
  try {
    retention = await runRetention(env && env.INTAKE_DB, env, now, log);
  } catch {
    log(JSON.stringify({ message: 'retention failed', code: 'retention_failed' }));
    retention = { mode: 'dry_run', error: 'retention_failed', counts: {} };
  }
  // Free listings: close needs-info after 14 days, the 90-day purge (dry run
  // unless RETENTION_PURGE is on), the receipt (ACK_REPLIES, off), and the
  // queue digest (LISTING_DIGEST, on in wrangler.jsonc). A failure here does not touch retention.
  try {
    retention.listings = await runListingJobs(env, now, log, deps);
  } catch {
    log(JSON.stringify({ message: 'listings failed', code: 'listings_failed' }));
  }
  return retention;
}

export default {
  async email(message, env) {
    await handleInboundEmail(message, env);
  },
  fetch(request, env) {
    return handleFetch(request, env);
  },
  async scheduled(_event, env) {
    await handleScheduled(env);
  },
};
