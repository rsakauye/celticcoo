# Intake examples

`fake-invite-examples.json` is the labelled set for vendor, market, craft-fair, and trade-show invitations that look fake. The inbound Worker reads it when a message arrives. Nothing in that file is sent anywhere, and it does not turn on a reply.

## Add an example

Add one object to `examples`. Russell or a bot can do this in a normal pull request.

| Field | What to put |
|---|---|
| `id` | A short stable id, such as the date and the event. |
| `seen` | The date the note arrived, `YYYY-MM-DD`. |
| `label` | `fake` or `legit`. |
| `sender_domain` | The domain only, such as `gmail.com` or the organization's own domain. Never a full address. |
| `local_part` | Optional. The part before `@` when it is a lookalike or a misspelling of the event. Leave `""` otherwise. Do not write a full address. |
| `event_name` | The event name as it appeared. |
| `summary` | One short paraphrase. No address, no phone, no message body. |
| `features` | The booleans below. |
| `note` | Optional. Why you labelled it. |

Feature booleans:

- `free_mail`: the domain is a free mailbox provider.
- `generic_greeting`: it opens with something like "Dear vendor" or "Dear exhibitor".
- `omits_coo`: it never names The Celtic Coo.
- `cold_invite`: it does not say the organizer had already applied or been in touch.
- `external_application`: it pushes an application on some other site.
- `google_form`: that application is a Google Form.
- `booth_fee`: it asks for a booth fee or a stall fee.
- `lookalike_local`: the local part is a misspelling of the event name.

Do not put a full sender address, a phone number, or the original wording in this file. The scorer is weighted features plus token similarity to these examples. A free-mail address on its own is not enough to flag a note.
