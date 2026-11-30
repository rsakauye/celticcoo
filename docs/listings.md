# Free listings for performers and clubs

Performers, bands, clubs, dance schools and lessons groups can list themselves for free on `/submit` (sections `#performers` and `#groups`). Every listing waits for a person. Nothing publishes on its own, and bots never publish.

## Flow

1. **Form.** `/submit#performers` or `/submit#groups` posts to the Pages Function `site/functions/api/listing.js`. Checks, in order: same origin, size, honeypot (`listing_hp`), Turnstile (action `listing`), field rules, the intake kill switch (`intake_control`), and daily caps (3 per email and 60 in total per 24 hours, in `data/listings.json`). Refusals are `submission_failures` rows with source `listing` and a reason code. They hold no name, email, or text.
2. **Pending.** A valid listing is one row in the `listings` table of the private intake database, status `pending`. Public fields go in `public_json`. Private fields (submitter name, email, role, the checkboxes, the Coo's Letter flag) are separate columns.
3. **Queue.** Russell reviews on one screen at `/listings` on the review hostname (inbound Worker). The page needs a signed link (`REVIEW_SECRET`, valid 3 days) and sets a CSRF cookie. Each card shows the public fields, the private submitter details, advisory flags (minor mentioned, teaches children or teens, links in text, payment words, instruction-like text), a duplicate hint (same name, and same name and city, against other listings and against `data/groups_canada.json`), and a format check of each link. Links are not visited.
4. **Steps.** Approve (Listed), Needs info (one question, once), Reject (reason: not Celtic, outside Canada, incomplete, duplicate, minor safety, spam), or Close (removes a listed entry, or ends a needs-info row). Reject and Close both need a reason code: a reject reason, or for a close also *Asked to be removed* or *No reply to our question* (`moderation.closeReasons`). An optional private note goes with it. The reason and note are stored in `status_reason` and `moderator_note`, are never in the public listing or the chat API, are not written to the audit log (only the reason code is), and are deleted with the row in the 90-day purge. Listed entries appear under **Listed now** at the bottom of the queue page, each with a **Take down** form.
   - **No link flag.** Links stay optional. An entry with no links (a group with no website, or a performer with no links) shows a *No link* flag and the hint from `moderation.noLinkHint`: if you can't verify the act, use Needs info rather than Listed.
   - **Coo's Letter.** The box is unticked by default. When it is ticked, the row stores `newsletter_opt_in = 1`, the time the form was sent (`newsletter_consent_at`) and where (`newsletter_source`, for example `performer-listing-form /submit/`), for the CASL record. The queue page shows all three. There is no Kit call: add the person in Kit by hand, which sends Kit's own confirmation email.
5. **Reply.** Listed and Needs info each store one reply draft (copy in `data/listings.json` under `copy.replies`). It sends only when Russell presses **Send this reply** on the queue page. It goes through the same send guard as every reply from hello@: the kill switch, the 40-a-day outbound cap, the opt-out list, and the placeholder and private-contact checks. **Don't send** discards it.
6. **Public.** `/performers` loads `/api/performers`, which returns listed performers only, public fields only. A performer's booking email is included only when they ticked the box to show it. Booking goes through `/book` by default (`?act=` fills the message box).

Listed clubs do not appear on `/groups` by themselves. That page is the weekly link-checked data file. When a club is listed, the queue card shows the `data/groups_canada.json` row to add in a normal pull request.

## Events and shops

`/submit#event` and `/submit#shop` post to `site/functions/api/directory.js`. An event needs a public website or social page, the dates, the venue, and the city. A shop needs a public page and the city. A free-mail address is accepted. The form also has a honeypot and a server-signed fill time (`/api/form-stamp`, signed with the existing Turnstile secret). Turnstile is checked on the server with action `directory`.

A valid row is stored in `directory_submissions` with status `pending`. That column only allows `pending`. Nothing on the site reads the table, and the form does not write `data/events_manual.json`. A person adds a checked event or shop in the usual data file. Apply `site/migrations/0015_directory_submissions.sql` by hand before deploying the form. A deploy does not apply it.

`data/replies/organizer-submission.txt` is a hello@ note you can paste yourself. It points an organizer at `/submit/`. No code loads it, drafts it, or sends it.

## Chat

`GET /api/listings` with the chat bearer token (`APPROVAL_API_TOKEN`) lists the queue without the submitter's name or email. It is read-only. A POST answers 405. Status changes and sends happen only on the signed page.

## Daily cron

The inbound Worker's existing cron (`15 8 * * *` UTC) also:

- closes `needs_info` rows 14 days after the question with no answer (`closed`, reason `no_reply`);
- deletes `rejected` and `closed` rows 90 days after their last change, private fields included, only when `RETENTION_PURGE` is `on` (otherwise it logs a count);
- sends the receipt to new submitters only when `ACK_REPLIES` is `on` (it is `off`), through the send guard;
- emails `FORWARD_TO` a signed queue link when something is waiting, only when `LISTING_DIGEST` is `on`. It is set to `on` in `workers/inbound/wrangler.jsonc` (approved by Russell, Nov 15, 2026), so the deploy carries it.

## Images

There are no uploads. The form takes an optional link to a photo or video the performer owns, and the directory shows it as a link, not an embedded image. Real uploads wait for the images work (R2, EXIF strip, CSAM scan, review queue).

## Minors

Individual listings are adults only (18+). There is no under-18 or guardian field. Schools and bands with junior members list under the school or band name, with a crest or logo, and never members' names or photos of minors. The minor-safety reject reason is for anything that breaks that rule.

## Changing fields and copy

`data/listings.json` holds the word cap (`limits.blurbWords`, 50), the link cap, the caps per day, every option list, the reject reasons, and all copy. Copy blocks are marked `source: hemingway`: all of them are Hemingway's final copy (Nov 15, 2026). Option labels and moderation labels are plain working labels.

## Live steps (each needs Russell's yes)

1. Apply `site/migrations/0014_listings.sql` to the live intake database (`node scripts/apply-intake-migration.mjs`, or the same `wrangler d1 migrations apply`).
2. Merge, then let the deploy workflow publish the site and the inbound Worker.
3. Done: `LISTING_DIGEST` is `on` in `wrangler.jsonc`, so the daily email to `FORWARD_TO` brings the signed queue link. Without it, the queue page has no way in. Chat can still read the queue through `GET /api/listings`.
4. Optional, later: `ACK_REPLIES` `on` for receipts (also affects mail receipts), and `RETENTION_PURGE` `on` for deletions.
