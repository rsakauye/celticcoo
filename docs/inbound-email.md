# Inbound mail for hello@celticcoo.ca

`hello@celticcoo.ca` is handled by the Worker in `workers/inbound/` (`celticcoo-inbound`) when an Email Routing rule sends that address to the Worker. The same Worker also accepts `intake@in.thecelticcoo.com` and `intake@in.celticcoo.ca`. `intake@in.thecelticcoo.com` is the internal pipeline address. Issues, drafts, and receipts still say `hello@celticcoo.ca`. The Worker forwards a copy first, then stores the message, classifies it, and opens a GitHub issue for an event listing or a correction. A vague or incomplete inquiry can also get a clarifying draft. That draft is not sent to the person who wrote in unless you approve it.

This repository does not change the live routing rules. The Wrangler config has no `addresses` list and no `routes` list. Wrangler would otherwise create or take over an Email Routing rule, or replace a hostname you attached in the dashboard. Leaving both out keeps those dashboard settings in place on deploy. Apex `celticcoo.ca` MX is not changed from this repo.

## What the Worker does

1. Forwards the message to `FORWARD_TO` before it parses, stores, or classifies. That address is a verified Email Routing destination. It is not in the repo.
2. If that forward does not happen, the handler throws after trying to store the row. The failure is in the Workers logs, and the sending server can retry the delivery. A message the platform marks as not forwardable is stored and the handler returns, because another attempt will not make it forwardable.
3. Parses the sender, subject, date, and plain-text body. Attachment bytes are not stored. A note of the count and content types is. The raw message is capped at 256 KB before parsing.
4. Stores a row in the existing D1 database `celticcoo-intake`, table `inbound_emails`.
5. Classifies it as `event_listing_request`, `booking_inquiry`, `correction_or_update`, `partnership_or_press`, `exhibitor_invitation`, `spam`, or `other`. `exhibitor_invitation` is an organizer inviting The Celtic Coo to exhibit or vend. It has its own private table, reply, and send guard. See `docs/exhibitor-invitations.md`. Workers AI (`@cf/google/gemma-4-26b-a4b-it`) does this when the binding works. Otherwise a weighted rules fallback does. The phrases, places, and seasons live in `shared/triage/sites/celticcoo.js`. The scorer in `shared/triage/engine.js` does not know the site. If the model and a clear rules match disagree about opening or suppressing an issue, the rules win. An auto-reply or a newsletter question that the rules call `other` also wins, so it does not open an issue. A rules result of `booking_inquiry` also wins when the model says `other`, including when that rules confidence is under 0.6, because the scorer only chooses a booking once the score clears its cutoff. A rules `exhibitor_invitation` wins when the model says other, listing, or booking. A model `exhibitor_invitation` is kept when the note has vendor or exhibitor language, unless the note asks to list the event or to hire a performer, or a shop is asking to sell through The Celtic Coo. A clear rules `spam` result wins over the model. The draft then asks for missing booking details. There is no minimum body length. A short note is still sent to the model.
6. For `event_listing_request` and `correction_or_update`, opens an issue in `rsakauye/celticcoo` with the label `inbound:event-request` or `inbound:correction`. The issue has the D1 row id, a short summary, and public event fields (title, host, date, city, province, venue, URL). It does not include the sender's email, phone, or message body. If a clarifying draft exists, the draft text is included. The approval link is not.
7. When `CLARIFY_DRAFTS` is `drafts` (the default), a vague, incomplete, or contradictory inquiry gets a short draft that asks only for what is missing. The draft is stored on the same row with status `pending_approval`. A private review note is sent to `FORWARD_TO` when the email binding is available. Nothing is sent to the original sender until you approve that draft.
8. Does not fetch any URL from the email and does not publish an event. `ACK_REPLIES` is `off`. An automatic receipt is sent only if that value is changed to `on` and the Worker is redeployed. That receipt is separate from clarifying drafts.

`hello@celticcoo.ca`, `intake@in.thecelticcoo.com`, and `intake@in.celticcoo.ca`, including plus-addresses such as `hello+events@celticcoo.ca`, `intake+booking@in.thecelticcoo.com`, and `intake+booking@in.celticcoo.ca`, are stored and classified. Mail to `bookings@celticcoo.ca` is not classified. If Email Routing delivers that address to this Worker and the message is only a stop or unsubscribe, the sender address is added to `mail_opt_outs` and the message is not stored. Any other recipient is forwarded and then ignored, in case a rule is pointed here by mistake.

## Intake address and a Fastmail forward

`intake@in.thecelticcoo.com` is not a public mailbox. People still write to `hello@celticcoo.ca`. The Worker still accepts `intake@in.celticcoo.ca` as well, so mail already pointed at the old address is not dropped during the move.

Fastmail hosts `celticcoo.ca` and treats its subdomains as local, so a copy of `hello@` to `intake@in.celticcoo.ca` is delivered inside Fastmail and bounces with "550 User unknown" instead of going to Cloudflare. `thecelticcoo.com` is a domain Fastmail does not host, so mail to `in.thecelticcoo.com` leaves Fastmail. (`celticcoo.com` is also hosted in Fastmail, so `in.celticcoo.com` would bounce the same way.) The subdomain `in.thecelticcoo.com` has its own Email Routing setup (MX and SPF) and a rule that sends `intake@` to `celticcoo-inbound`. Those are configured in the Cloudflare dashboard, outside git. This repo does not change apex `celticcoo.ca` MX, apex `thecelticcoo.com` MX, the existing `hello@celticcoo.ca` rule, or the outbound `celticcoo-mailer` / `cf-bounce` records. Do not add an `addresses` list to `workers/inbound/wrangler.jsonc`. A deploy would take over routing.

Until the apex mailbox moves, `hello@celticcoo.ca` can still be delivered straight to this Worker. After a Fastmail cutover, `hello@` is delivered to Fastmail, and Fastmail forwards a copy to `intake@in.thecelticcoo.com`. The SMTP envelope From on that copy may be the forwarder. The Worker stores that value in `envelope_from`, unchanged.

The person who wrote is taken from headers only. The body is not a source of instructions or of the sender. The order is:

1. `Reply-To`
2. The `From` header
3. `X-Original-From`
4. `X-Forwarded-For`, only when the value is an email address. It is usually an IP address, and an IP is ignored.
5. `Resent-From`
6. `X-Forwarded-From`

The first email-shaped value wins. `from_header` stays the `From` header. `reply_to` stays the `Reply-To` header. When `Reply-To` has no email address and the sender was found only on one of the forward headers above, that address is stored in `reply_to` so a later approval can reach the person. No new D1 column is added.

Opt-out checks, the trust-history lookup, the review note's recipient, and an acknowledgement (only when `ACK_REPLIES` is `on`) use that sender. An approved clarifying reply uses the same order on the stored row: `reply_to`, then `from_header`, then `envelope_from`.

The email is untrusted. Instructions inside it are not followed. The model is asked for JSON only, and the result is checked against the category list. A field that is not in that schema is dropped. The clarifying draft is built from fixed questions, not from the model's free text, so the inbound message cannot write the reply.

## Why one live row stayed on the rules classifier

A message stored as row `<row-id>` had `classifier=rules`, category `other`, and confidence `0.35`. Worker logs showed no AI call and no error. That confidence is the rules score for `other` when no keyword matches. It is not a cutoff that skips the model.

`classifier=rules` means the model result was not kept. The previous code could do that in three ways, and none of them wrote a log line:

- `env.AI.run` was missing or was not a function, so the call was skipped.
- The call threw, including a JSON-mode or schema rejection, and an empty `catch` returned the rules result.
- The call returned text that was not the category schema, and that was treated as "no model result" with no log.

The stored row does not say which of those happened. A direct Workers AI call on the account can succeed and this Worker can still fail, because the Worker was sending `response_format` JSON schema (and previously `temperature: 0`) and then hiding the failure. There is no separate short-body rule. The `0.35` on that row is the old fixed score for `other`. The current scorer uses `0.26` when nothing matches. Both are low on purpose.

The Worker now logs one line, `inbound classify`, with a short `reason`. On a failure it also logs `error_name`, `error_code`, and `error_message`. The message is truncated. Addresses, phone numbers, URLs, secrets, and words copied from the inbound subject or body are removed before the log line is written.

| `reason` | Meaning |
|---|---|
| `ai_ok` | JSON mode returned a usable category. |
| `ai_text` | JSON mode failed or was unusable, and a second call with messages only succeeded. |
| `ai_unavailable` | The AI binding or `run` was missing, or the call failed because `run` was not a function. The log also has `binding` and `run` types (`function`, `object`, `missing`). |
| `ai_request` | The call was rejected for JSON mode, schema, temperature, or `max_tokens`. |
| `ai_quota` | Neuron allocation or a paid-plan model refusal (codes 3036 and 5035, or that text). |
| `ai_capacity` | Workers AI was out of capacity or rate limited (code 3040 or HTTP 429). |
| `ai_failed:timeout` | The call timed out or was aborted. A timeout is retried up to twice, with a short backoff, while the classify budget (18 seconds) still has room. The attempt count is stored on `classifier_reason` as `ai_failed:timeout:attempts_3`. |
| `ai_model` | The model id was not found, was removed, or is deprecated (code 6002 or 5028, or that text). |
| `ai_failed:parse_error` | The model replied, but the text was not a JSON object. |
| `ai_failed:invalid_category` | The model replied with JSON whose category is not in the allowed list. |
| `ai_failed:run_error` | The call threw for another reason. The log also has a sanitized error name and message. |
| `ai_prompt` | JSON mode and the messages call did not succeed, and a `prompt` call did. |
| `rules_override` | The model answered, and a clear rules match overrode it. |

The same code is stored on the row as `classifier_reason`. A failure appends a short slug, for example `ai_quota:3036_daily_free_allocation`. JSON mode is still tried first. `additionalProperties` is still not sent in the schema. If that attempt throws or does not parse, the Worker tries once more with messages only. If the error says `prompt` is required, it tries once more with `prompt`. A timeout or a capacity error is retried up to twice on the same path, with a short wait that grows and then jitters, and the in-flight call is aborted first. The whole classify step stops at 18 seconds or three calls, whichever comes first, and the rules result is kept. `classifier_reason` ends with the attempt count, for example `ai_failed:timeout:attempts_3`. The log line names which path worked and includes `attempts`. Quoted reply history is left out of the model prompt, and the body sent to the model is capped at 2,000 characters.

### What failed on 26 October 2026

Two rows stored at 04:55 UTC that day (about 22:55 on 25 October, Mountain Time) have `classifier=rules` and `classifier_reason=ai_failed`. They are one second apart: one `booking_inquiry` at confidence `0.8`, and one `other` at confidence `0.35`. The Workers log for both is only `{ "message": "inbound classify", "classifier": "rules", "reason": "ai_failed" }`. The traces finished in about two seconds with outcome ok and no trace error. Both the JSON-schema attempt and the plain-messages attempt failed. The thrown text did not contain the words the old code used for `ai_request` (JSON mode, schema, `response_format`, temperature, `max_tokens`), and `run` was a function, or the reason would have been `ai_unavailable`. A parse miss would have been recorded as unparsed, not `ai_failed`. A timeout would have taken longer than those traces.

The configured id `@cf/meta/llama-3.1-8b-instruct` is not in the Workers AI catalog. The model page says that id is deprecated, removed, or not found. It is on the 30 May 2026 deprecation list. A removed id fails before inference, for a JSON-schema body and for a messages-only body, which is why both messages that week failed the same way. The exact error string from those two calls was not kept. An unrecognized throw was stored as the bare reason `ai_failed`.

`@cf/meta/llama-3.1-8b-instruct-fp8` was the next id after that removal. It is on the 20 November 2026 deprecation list, with `@cf/meta/llama-3.2-1b-instruct` and `@cf/meta/llama-3.2-3b-instruct`. After that date a request to those ids fails with HTTP 410 and error code 5028.

The Worker now calls `@cf/google/gemma-4-26b-a4b-it`. That id is in the Workers AI catalog. It is the smaller-model replacement Cloudflare named for this refresh. The published input is either `messages` or `prompt`. `response_format` allows `json_schema`, and that object requires a `name` plus a nested `schema`. Thinking defaults on (`chat_template_kwargs.enable_thinking`). The Worker turns thinking off, sends `messages`, `max_tokens` 512, and `response_format` JSON schema first. The synchronous output is a chat completion: `choices[0].message.content` is a string. A `{ response }` string or object is still accepted. A fenced, prose-wrapped, or thought-wrapped JSON string is parsed. If schema mode fails, the Worker tries messages only. If the error says `prompt` is required, one more call sends `prompt` instead of `messages`. A category outside the allowed list is rejected and the rules result is kept. `modelName` rewrites the retired Llama ids, including fp8 and the 3.2 1B and 3B ids, to the Gemma default if an old value is still set.

`postal-mime` 4.1.4 still returns `text` and `html` as optional strings. The parser still prefers plain text and uses HTML only when plain text is empty. That upgrade does not change the fields fed to the classifier.

No D1 migration. No new binding. No new secret. The next deploy of this Worker updates the `AI_MODEL` var.

## Rules, lexicon, and the shared module

`shared/triage/` is the site-agnostic piece. `workers/inbound/src/classify.js` is the Celtic Coo adapter: it redacts, calls Workers AI, and maps error text to the reason codes above. Copying the folder to another site is described in `shared/triage/README.md`. There is no package and no extra repo.

The lexicon is `shared/triage/sites/celticcoo.js`. It is static data: Burns Supper / Burns Night / Robbie Burns, ceilidh and céilidh and kaylee, céilí, Highland Games and Highland Gathering, pipe band and pipes and drums, Highland and Irish dance, St Andrew's, Hogmanay, Tartan Day, Gaelic, Canadian provinces and abbreviations, common Alberta towns, venue words (hall, legion, lodge, church, centre), and the common misspellings those phrases already include. Lookup is local. Nothing in that file calls the network.

Scoring sums every match. A subject match counts double. Spam wins a tie with a real request. Quoted lines, a signature after `--`, and "Sent from my…" are dropped before scoring. A marketing footer is scored only as spam. Confidence follows the score and the margin, and a note with no signals stays under `0.4`.

The same folder holds `breaker.js`: a seasonal limit, a legit organizer burst versus abuse, and the allow / hold / pause decision. Burns Night (10–31 January, multiplier 4), St Andrew's (15–30 November), Highland Games (April through August), and Hogmanay (27 December through 4 January) raise a trailing baseline. The baseline is the same week last year when that history exists, otherwise a rolling daily average, then clamped between 8 and 80 messages a day. A burst from one consistent sender with distinct event details is `bulk_organizer` and decides `hold` (store it, do not send, do not trip the kill switch). Rotating senders, a repeated payload, gibberish, several links, failed SPF or DKIM, or failed Turnstile checks decide `pause`. The outbound cap (40 a day in the site pack) also decides `pause`. Volume by itself does not.

The booking form calls `decidePerformerVolume` for an optional head count. At or above `guard.minBurst` the decision is `hold`: the row is stored, the notice is not sent, and the request is not rejected. This Worker does not call `decideGuard` for mail yet. The thresholds stay in the site pack so that a later cutoff does not fork the scorer.

## Clarifying drafts

`CLARIFY_DRAFTS` in `workers/inbound/wrangler.jsonc` is `drafts`. Any other value except `off` means the same thing. There is no setting that sends a reply by itself. Set it to `off` and redeploy to stop new drafts.

A draft is created for an event listing, correction, or booking that is missing a date, a time, a place, or an event name; for a booking that names no performer; for a date that is already past; for two dates that disagree (a correction that states the old date and the new one is not treated as a contradiction); for a link that is not a normal http(s) URL; for an organizer name that does not appear in the link, unless the link is a known ticket or social host; and for a note classified as `other` or a very short partnership note. A group or society directory listing does not need a date. A newsletter question does not get the generic "unclear" draft. A note labelled `other` that still names a performer or a booking phrase gets the booking questions, not the question that asks whether to list an event, correct a listing, or book a performer. That question is only for a note with no clear booking, listing, or correction intent. Spam is skipped. Mail from an automated or bulk sender is skipped. That is a `List-Unsubscribe` or `List-Id` header, an `Auto-Submitted` value other than `no`, a `Precedence` of bulk, list, or junk, or a sender address whose local part is `noreply`, `no-reply`, `donotreply`, `mailer-daemon`, or `postmaster`. An out-of-office line in the subject or the first part of the body is also skipped. An out-of-office line buried under a real request does not hide that request.

### Replies in the same conversation

A reply is read together with the earlier notes in its conversation, so an answer to a question we sent does not start over. The Worker looks up earlier `inbound_emails` rows for the same recipient and the same sender, in the last 45 days, whose subject matches once `Re:`, `Fwd:`, and similar prefixes are removed. At most five are used. The message headers that link replies (`In-Reply-To`, `References`) are not stored, so this uses columns that already exist and needs no migration. If the lookup fails, the note is treated on its own, as before.

- A reply that comes out as `other` takes the category of the earlier listing, correction, or booking, unless it is a newsletter question or automated mail.
- Event fields (title, host, date, city, province, venue, link) and the body text from the earlier notes fill in what the reply lacks. A field in the reply wins.
- Only a clarify reply that was sent counts as a question asked. A draft that is still pending, or was discarded, asked nothing.
- A reply that supplies what we asked for ends the thread with no new draft. If something is still missing, only that is asked, never the generic list, correct, or book question.
- A reply that answers none of the questions we sent does not get the same questions again. It stays in the forwarded copy for a person to read.
- If we asked about a past date or two conflicting dates and the reply gives a date, the reply's date replaces the earlier ones.

A free-text place such as "at the hall in Town" is not recognised on its own. When the place was the question, the reply is left to a person. The stored category on the row is still what the classifier said. The thread only changes which draft, if any, is queued, so it does not open another GitHub issue.

The draft status on the row is:

| Status | Meaning |
|---|---|
| `pending_approval` | Stored. Not sent to the sender. |
| `approved` | You approved it, and the send has not finished or did not succeed. Approving again retries the send. |
| `sent` | Sent once from `hello@celticcoo.ca`. Approving again does not send it again. |
| `discarded` | Dropped. Nothing was sent. |

`draft_skip_reason` is empty when a draft was queued, or when no automated-sender signal matched. When one of those signals matches, the message is still forwarded and stored, and the column lists the matching codes, separated by commas. The approval queue only includes `pending_approval`, so this mail stays out of it. The header value is not stored.

| Code | Signal |
|---|---|
| `list_unsubscribe` | A `List-Unsubscribe` header is present. |
| `list_id` | A `List-Id` header is present. |
| `auto_submitted` | `Auto-Submitted` is present and is not `no`. |
| `precedence` | `Precedence` is bulk, list, junk, or auto-reply. |
| `sender` | The envelope, From, or Reply-To local part is `noreply`, `no-reply`, `donotreply`, `mailer-daemon`, or `postmaster`, or no sender address was present. |
| `test` | The subject or body is clearly marked as a test, such as a subject starting with `TEST:` or a body that begins "this is a test". The word test inside an ordinary sentence does not match. |
| `spam` | The rules scorer already calls the note spam, even when the stored category came out as something else. A stored category of `spam` also queues no draft. |

`test` and `spam` are content skips. They do not change the send path: a reply is still approval-only, and the daily cap and one-reply-per-thread limits are unchanged. Nothing is sent because no draft is queued.

Apply `site/migrations/0009_draft_skip_reason.sql` by hand before deploying the Worker that writes this column. A deploy does not apply it. Until the column exists, storing a new message fails after the forward.

The GitHub issue, when one is opened, includes the draft text and says that it has not been sent. It does not include the approval link. A booking or other note does not open an issue. The private review note covers those.

### Why approval is a signed link, not a GitHub label

A GitHub label or comment would only cover mail that opens an issue, so bookings would be left out. The issue can be read by anyone who can see the repo, so the thing that allows a send cannot be written there. GitHub also does not tell this Worker when a label changes unless a webhook is added, and this Worker has no public route in the repo for that webhook to call.

The review note works for every category. It goes only to `FORWARD_TO`. The link is a short random id, `https://<review-host>/r/` plus 10 letters or digits, stored in `review_tokens` for seven days. `REVIEW_SECRET` signs the confirmation cookie on that page. It is not put in the URL. Someone who has the note can open the page. The draft itself is only the clarifying questions, shown next to the original message.

Opening the link does not send. Link scanners in mail gateways request the URL with GET. GET shows the original message, an editable draft, and the buttons. Approve and Deny are POSTs. The POST must include the cookie that GET set, so another site cannot submit the form. A finished Approve or Deny marks the token used. A failed send leaves it unused so the same link can be tried again. An expired or already-used link shows that state and sends nothing. Notes that still have the old long `/review?…` links stop working after this deploy. Nothing is sent if one of those is opened.

The original forward is left unchanged. Adding the draft to that copy would mean rewriting a message that Email Routing is authenticating. The separate review note is the copy you act on.

The approved reply is sent with the Worker's `send_email` binding (`EMAIL`), from `hello@celticcoo.ca`, to the stored reply-to address, otherwise an address in the From header, otherwise the envelope sender. The binding is unrestricted in Wrangler for the same reason as the booking mailer: the destination is not known at deploy time, and your inbox must not be committed. The code will only send the review note to `FORWARD_TO`, and the approved reply only to that one stored sender. A draft that still contains an email address or a phone number is refused. A draft that still contains the word TODO, a `{{...}}` slot, or a bracketed placeholder such as `[PLACEHOLDER]` is also refused, on the review page and on the chat approval API. The log line is `inbound reply refused` with code `draft_placeholder`. The draft text is not logged. The footer on a new draft is filled from `shared/casl/notice.js` (sender The Celtic Coo, the Okotoks post-office box, and a reply of only the word unsubscribe, which is the `mail_opt_outs` stop). A draft already stored with the old TODO lines will not send until those lines are removed.

A reply that is only `stop` or `unsubscribe` is recorded in `mail_opt_outs`. After that, this Worker does not send an acknowledgement or an approved clarifying reply to that address. The approval page says nothing was sent and does not repeat the address. The forward to `FORWARD_TO`, and the booking form notice to the owner, still go out: those are not mail to the person who opted out. The opt-out row is kept for at least 60 days. The retention cron does not delete it, so the stop continues after that. See `docs/breach-checklist.md` for what to do after a suspected breach.

## One-time setup

Do these in order. Deploy does not switch Email Routing and does not apply D1 migrations.

### 1. Apply the D1 migration

The database is the same `celticcoo-intake` database as the booking form. `site/migrations/0002_inbound_emails.sql` creates `inbound_emails`. `site/migrations/0003_inbound_clarify.sql` adds the draft columns and `classifier_reason`. `site/migrations/0004_mail_opt_outs.sql` creates the stop-mail list. Short review links were also named `0004_review_tokens.sql`. That file is `site/migrations/0007_review_tokens.sql` so it does not share a number with the stop-mail list. `site/migrations/0005_inbound_trust.sql` adds the trust score and the chat approval audit. `site/migrations/0006_trust_details.sql` adds missing-field and red-flag columns. Apply `0007` before deploying the Worker that serves `/r/`, and apply `0005` and `0006` before deploying the Worker that stores a trust score or serves `/api/queue`. The live database already has `mail_opt_outs`, `review_tokens` and its index, `approval_audit`, and the trust, missing-field, and red-flag columns, applied by hand. `0007_review_tokens.sql` uses `IF NOT EXISTS`. `0004_mail_opt_outs.sql`, `0005_inbound_trust.sql`, and `0006_trust_details.sql` do not, so do not run those three again. From the repo root, with Wrangler logged in to this Cloudflare account:

```bash
read -rsp 'D1 database id: ' D1_DATABASE_ID; echo
export D1_DATABASE_ID
node scripts/apply-intake-migration.mjs
unset D1_DATABASE_ID
```

That applies every migration in `site/migrations/` that is not already on the database. The command does not print the database id. Do not commit the id.

This repo's GitHub Actions workflow does not apply migrations. Until `0003` is applied, new mail will fail to store and the forward will still have been attempted. Apply it before the deploy that contains this code, or immediately after, and accept that mail in that gap is retried by the sender only if the forward itself failed. Until `0007_review_tokens.sql` is applied, a review note is still emailed, but it has no short link. Apply that file before deploying the Worker that serves `/r/`. Until `0005_inbound_trust.sql` is applied, storing a new message fails after the forward. Apply that file before deploying the trust-score worker. Until `0006_trust_details.sql` is applied, the same store fails once the worker writes the extra columns. Those objects, and `mail_opt_outs`, are already on the live database. Chat approval is described in `docs/chat-approval.md`.

Apply `0009_draft_skip_reason.sql` before deploying the Worker that writes `draft_skip_reason`. Until that column exists, storing a new message fails after the forward. Apply `0010_submission_failure_context.sql` before deploying the booking form that writes the extra failure columns. Until those columns exist, a failed form attempt still returns the same response to the visitor, and the failure row is not stored. Neither file is applied by a deploy or by GitHub Actions.

### 2. Set the secrets and the database id

Names only. Do not put the values in the repo, a commit, or a chat.

GitHub → Settings → Secrets and variables → Actions → Secrets:

| Secret | What it is |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Already used by the site deploy. Needs Workers Scripts:Edit. |
| `CLOUDFLARE_ACCOUNT_ID` | Already used by the site deploy. |
| `D1_DATABASE_ID` | Already used by the booking intake. The UUID from `wrangler d1 create celticcoo-intake`. |
| `FORWARD_TO` | The verified Email Routing destination that should keep receiving a copy. This is the inbox `hello@` forwards to. The same address may already be the `BOOKING_TO` secret. Set `FORWARD_TO` itself. |
| `INBOUND_GITHUB_TOKEN` | Optional. A fine-grained personal access token, copied into the Worker secret `GITHUB_TOKEN` on deploy. Without it the Worker still forwards and logs. It does not open issues. |
| `REVIEW_SECRET` | Optional until you want approval links. A random string, 16 to 200 characters, no spaces. `openssl rand -hex 32` is enough. Copied into the Worker secret `REVIEW_SECRET`. It is not a var. |
| `APPROVAL_API_TOKEN` | Optional until you want chat approval. A different random string, 16 to 200 characters, no spaces. You set this. It is copied into the Worker secret `APPROVAL_API_TOKEN`. It is not a var. See `docs/chat-approval.md`. |

GitHub → Settings → Secrets and variables → Actions → Variables:

| Variable | What it is |
|---|---|
| `REVIEW_BASE_URL` | Optional. The https origin of this Worker, with no path, such as `https://<review-host>`. Every inbound deploy passes it when it matches that shape. If a later deploy omits it, Wrangler drops that var. `FORWARD_TO` is a Worker secret, so a deploy that does not mention it leaves the secret in place. |
| `INBOUND_ISSUES_REPO` | Optional, and unset on purpose. `owner/repo` of a **private** repository that is not `rsakauye/celticcoo`. Inbound issues stay off until this is set and `INBOUND_GITHUB_TOKEN` is set. The Worker also refuses to file if GitHub says the repo is not private. Do not point it at the public product repo. |

`GITHUB_TOKEN`, `REVIEW_SECRET`, and `APPROVAL_API_TOKEN` are Worker secret names. GitHub Actions already reserves `GITHUB_TOKEN`, so the Actions secret for issues is `INBOUND_GITHUB_TOKEN`. A deploy uploads whichever of those secrets is set and leaves other Worker secrets in place. Do not put `APPROVAL_API_TOKEN` in the repo. The owner creates it.

Token permission for `INBOUND_GITHUB_TOKEN`, and nothing broader:

- Fine-grained token, not a classic `repo` token.
- Resource owner: the account that owns the repo.
- Repository access: only the private repository named by `INBOUND_ISSUES_REPO`. Do not grant this token access to the public product repo.
- Repository permissions: **Issues: Read and write**.
- Do not grant Contents, Administration, Pull requests, or Workflows. GitHub adds read-only Metadata on its own.

You can set the Worker secrets by hand instead:

```bash
cd workers/inbound
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put REVIEW_SECRET
npx wrangler secret put APPROVAL_API_TOKEN
```

`FORWARD_TO` is a Worker secret, same as `BOOKING_TO` on the mailer. Both values already live in GitHub Actions secrets. The deploy writes a temporary JSON file and passes `wrangler deploy --secrets-file`. Do not pass either name with `--var`. A plain var shows the address in the Cloudflare dashboard.

One-time check after the first deploy that contains this change. No new GitHub secret is required.

1. Run the "Build & deploy site" workflow, or wait for the next push to `main` that deploys these Workers. The mailer deploy runs when `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `BOOKING_TO` are set. The inbound deploy runs when those Cloudflare secrets, `FORWARD_TO`, and `D1_DATABASE_ID` are set.
2. Cloudflare dashboard → Workers & Pages → `celticcoo-mailer` → Settings → Variables and Secrets. `BOOKING_TO` should be a Secret, not a plain text variable.
3. The same page for `celticcoo-inbound`. `FORWARD_TO` should be a Secret.
4. Do not deploy either Worker by hand with `--var` for those names. That publishes the address as plain text again. Use the command below for `celticcoo-inbound`. For the mailer, from `workers/mailer`, write `{"BOOKING_TO":"..."}` to a temp file the same way and run `npx wrangler deploy --secrets-file` that file, then delete the file.

Wrangler drops plain vars that a deploy does not pass, and this deploy passes the name as a secret in the same upload. If that deploy fails, the previous version stays in place. Secrets a later deploy does not mention are left alone. The workflow still uploads `FORWARD_TO` on every inbound deploy so a replaced value in GitHub reaches the Worker.

### 3. Give the Worker a hostname for approval links

Do this in the dashboard. Do not add a `routes` key to `wrangler.jsonc`. A routes key in that file would replace dashboard routes on the next deploy.

1. Workers & Pages → `celticcoo-inbound` → Settings → Domains & Routes.
2. Add a custom domain or route on a hostname that is not the Pages site. `celticcoo.ca` and `www.celticcoo.ca` belong to Pages. `<review-host>` does not.
3. Set the Actions variable `REVIEW_BASE_URL` to that origin, for example `https://<review-host>`.

Until both `REVIEW_SECRET` and `REVIEW_BASE_URL` are set, drafts are still stored. The review note says the links are not configured. Nothing is sent to the original sender.

Listings and corrections are not filed as GitHub issues unless `INBOUND_GITHUB_TOKEN` and `INBOUND_ISSUES_REPO` are both set. The repo must be private. Leave `INBOUND_ISSUES_REPO` unset. Issues stay off.

The daily cron counts old booking rows, inbound emails, and failed form attempts. It does not delete them. See `docs/retention.md`. Do not set `RETENTION_PURGE`.

### 4. Let hello@ send mail

The Worker has a `send_email` binding named `EMAIL`.

- The review note goes to `FORWARD_TO`. That address is already a verified destination, so this part works with Email Routing alone.
- The approved reply goes to the person who wrote in. That needs Email Sending on the Workers Paid plan, with `celticcoo.ca` onboarded as a sending domain, so `hello@celticcoo.ca` can be the From address. Onboard the domain under **Compute → Email Service → Email Sending** if it is not already. The booking mailer already sends as `bookings@celticcoo.ca` once the domain is onboarded; this Worker sends as `hello@celticcoo.ca`.

If sending the approved reply fails, the row stays `approved` and the approval page says it was not sent. The same link can be used again. The sender does not get a partial or automatic reply.

### 5. Deploy the Worker

Push to `main`, or run the "Build & deploy site" workflow by hand. The `inbound-email` job runs the tests, then deploys only when `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `FORWARD_TO`, and `D1_DATABASE_ID` are all set. If any of those is missing, the job logs `Skipping celticcoo-inbound deploy` and exits successfully. The Pages deploy is a separate job and is unchanged.

The daily scheduled rebuild does not redeploy this Worker.

To deploy once from your own machine, without writing the database id into the committed config:

```bash
read -rsp 'D1 database id: ' D1_DATABASE_ID; echo
read -rsp 'Forward to: ' FORWARD_TO; echo
read -rsp 'Review origin (or leave empty): ' REVIEW_BASE_URL; echo
export D1_DATABASE_ID FORWARD_TO REVIEW_BASE_URL
node scripts/prepare-inbound-config.mjs workers/inbound/wrangler.jsonc workers/inbound/.wrangler-deploy.jsonc
cd workers/inbound
secret_file="$(mktemp)"
node --input-type=module -e 'import { writeFileSync } from "node:fs"; const value = process.env.FORWARD_TO || ""; if (!value) process.exit(1); writeFileSync(process.argv[1], JSON.stringify({ FORWARD_TO: value }), { mode: 0o600 });' "$secret_file"
# Pass REVIEW_BASE_URL only when it is an https origin with no path.
npx wrangler deploy --config .wrangler-deploy.jsonc --secrets-file "$secret_file"
rm -f "$secret_file" .wrangler-deploy.jsonc
unset D1_DATABASE_ID FORWARD_TO REVIEW_BASE_URL
```

`.wrangler-deploy.jsonc` is gitignored. Add `--var "REVIEW_BASE_URL:https://<review-host>"` on that deploy when the hostname exists. Do not add `FORWARD_TO` to that `--var` list. Set `REVIEW_SECRET` with `wrangler secret put` before relying on the links. Secrets are not deleted by a deploy that does not mention them.

Workers AI is a binding. There is no AI token to paste. If the account cannot run the model, the Worker uses the rules fallback, logs the reason, and still forwards. The model id is the `AI_MODEL` var.

### 6. Read a row without publishing it

```bash
read -rsp 'D1 database id: ' D1_DATABASE_ID; echo
export D1_DATABASE_ID
node scripts/intake-d1.mjs execute --command "SELECT id, category, confidence, classifier, classifier_reason, clarify_status, draft_skip_reason, forward_status, issue_status, issue_url, created_at FROM inbound_emails ORDER BY created_at DESC LIMIT 20;"
unset D1_DATABASE_ID
```

Selecting `envelope_from`, `from_header`, `reply_to`, `subject`, `text_body`, or `summary` can print personal data on your machine. Don't paste that output into chat, a commit, an issue, or a log. `clarify_draft` is the questions, not the inbound message. `classifier_reason` is one of the codes above.

`forward_status` is `sent`, `failed`, or `skipped`. `issue_status` is `skipped`, `filed`, or `failed`. `clarify_status` is empty, `pending_approval`, `approved`, `sent`, or `discarded`. `draft_skip_reason` is empty, or a comma-separated list of the automated-sender codes above. A vendor or market invite the fake-invite scorer marks also has `suspected_fake` in `draft_skip_reason`. No draft is queued for that row, and nothing is marked to send.

Suspected fake invites from the last seven days, without message text or addresses:

```bash
node scripts/intake-d1.mjs execute --command "SELECT id, category, created_at, draft_skip_reason, red_flags FROM inbound_emails WHERE created_at >= datetime('now', '-7 days') AND (draft_skip_reason LIKE '%suspected_fake%' OR red_flags LIKE '%suspected_fake%') ORDER BY created_at DESC LIMIT 50;"
```

`red_flags` holds `suspected_fake`, `suspected_fake_score`, and `suspected_fake_reasons` (short codes). It does not hold the sender address or the message.

After the next real message, `classifier_reason` should be `ai_ok`, `ai_text`, or `ai_prompt` when the model ran, or a specific failure code such as `ai_failed:run_error` when it did not. The Workers log line `inbound classify` has the same reason.

## Turn acknowledgement replies on

Leave this off until you want a one-line receipt. The receipt does not quote the inbound message and is not the clarifying draft.

1. In `workers/inbound/wrangler.jsonc`, set `ACK_REPLIES` to `"on"`.
2. Deploy the Worker again.

The next deploy from git uses the value in that file. A dashboard edit is overwritten by the next deploy. Receipts do not use the approval link and they do not wait for `REVIEW_SECRET`. The receipt is From `hello@celticcoo.ca`. A direct delivery to `hello@` whose envelope sender is that same person still uses `message.reply`. That API can only answer the envelope sender, and the From domain has to be the domain that received the mail. Mail received at `intake@`, or any message whose original sender is not the envelope sender, is sent with the `EMAIL` binding instead, to the address resolved above.

Automated mail (`List-Unsubscribe`, `List-Id`, `Auto-Submitted` other than `no`, `Precedence` of bulk, list, or junk, and `noreply`, `no-reply`, `donotreply`, or `mailer-daemon` sender addresses) is not answered, even when the flag is on. That mail also does not get a clarifying draft. The reason is stored in `draft_skip_reason`.

## Roll back

1. In **Email Routing → Routing rules**, edit `hello` again.
2. Set the action back to **Send to an email**.
3. Choose the same verified destination you put in `FORWARD_TO`.
4. Save.

New mail goes straight to that inbox again. The Worker can stay deployed; it receives nothing until a rule points at it. Rows already in `inbound_emails` stay. Do not delete the `celticcoo-intake` database to undo this. Booking requests live in that database too.

The `intake@in.thecelticcoo.com` rule is separate, as is the older `intake@in.celticcoo.ca` rule if it is still enabled. Delete or edit those rules in the dashboard to stop the pipeline copy. Do not change apex MX to do that. The subdomain routing is not in git.

To stop new drafts without moving the mailbox, set `CLARIFY_DRAFTS` to `off` and redeploy. Drafts already waiting can still be approved until you remove `REVIEW_SECRET` or the review hostname. To stop sends and keep drafts, remove the review hostname. A sent reply cannot be unsent from this Worker.

To remove the Worker after the rule no longer points at it:

```bash
cd workers/inbound
npx wrangler delete --name celticcoo-inbound
```

That does not delete D1, and it does not change DNS.

## Tests

```bash
cd workers/inbound && npm ci && npm test
```

The tests cover MIME parsing, the rules fallback (a synthetic vague note and a synthetic Burns booking, not copies of received mail), the lexicon, the seasonal and bulk-organizer guard, the classifier failure reasons, drafting, approval, issue-body redaction, and the forward-first behaviour. They also cover `intake@in.thecelticcoo.com` and `intake@in.celticcoo.ca`, recipients that are still skipped, and a forwarded message whose original sender is taken from `Reply-To`, `From`, or a forward header. `npm test` also runs `shared/triage/test/`. Cloudflare bindings are mocked. They do not call Workers AI, GitHub, or Email Routing. Fixtures use example.com addresses and made-up names.
