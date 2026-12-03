# AGENTS.md

This file is the single source of rules for every agent working in this repository: Claude, Gemini, Antigravity, Grok bots, and Grok Build cloud agents. `CLAUDE.md` and `GEMINI.md` only point here and hold tool-only notes. Do not copy these rules into those files.

## Ground rules

- Never merge, push to `main`, deploy, change repo settings, or touch DNS, hosting, or secrets. Russell merges.
- Never print, echo, log, or commit any token, key, `.pem` file, or `.env` file. Russell adds every secret himself.
- This repo is public. Describe changes as plain features.
- Never put prices, private preview URLs, internal service names, access IDs, or anyone's email address in the repo, a pull request, or an issue.
- Never write the Forge inbox address in the repo. It lives only in the `FORGE_INBOX` Actions secret.
- Never collect or show minors' names or photos.
- No VRS branding before incorporation.
- No em dashes in pull request text.

## Pull requests

- Work on a new branch off the latest `main`. Use your own branch prefix: `claude/`, `gemini/`, or the Grok bot's name such as `forge/`.
- Keep one task per pull request. Multi-file and larger tasks are fine when they stay in scope.
- Run the repo's tests and lint before you open or update a pull request. Start a dev server when a UI change needs it.
- PR descriptions must follow `.github/PULL_REQUEST_TEMPLATE.md`. Keep them short and plain. Put screenshots under the Screenshots section when the visible site changed.
- Every pull request body says in plain prose which AI made it and the exact model, for example "Made by Claude Code (Claude Opus 5.5, Claude Pro)."
- If the work comes from an issue, include `Closes #N`.
- If a pull request is already open for the task, push to that branch. Do not open a second one. Answer review comments on that same branch.
- When the branch is behind, merge or rebase `main` into it. Do not force-push.
- Open a follow-up issue for out-of-scope findings. Do not grow the pull request to cover them.
- Never approve your own work, enable auto-merge, or bypass review.

## Review chain

- The builder opens the pull request ready for review and adds the `forge:review-ready` label. Forge checks that label weekdays at 8 AM MT, and forge-triage emails Forge as a backup.
- Forge reviews last and leaves a formal GitHub review on every pull request. A review is not a merge approval.
- Russell merges.

## Gemini

- Sign pull request titles with the prefix `[Gemini]`. In the body, say in one sentence that Gemini made it and name the exact model: Gemini 4 Hydrogen, Gemini 4 Neon, Orchestrator (Neon), Gemini 3.8 Flash, or Gemini 4 Argon.
- In the Antigravity App, use the built-in browser for UI checks. It is not yet available for Remote Agents, so do browser checks in the App.
- Do not edit `.github/workflows`.

## AI handoffs

Russell confirmed this on Nov 20, 2026: Claude is a separate builder that opens pull requests and never merges.

- A handoff starts as an issue from the **AI handoff** template. Russell or the maintainers' bot comments `@claude implement this` to start Claude Code (`.github/workflows/claude.yml`), or adds the `jules` label. From Dec 7, 2026, tag `@Build` (not `@Cursor`) to hand work to a Grok Build cloud agent.
- Claude builds on a `claude/` branch and opens a pull request. It never merges, pushes `main`, deploys, or changes settings, DNS, or secrets. Russell merges.
- Each handoff issue gets one usage comment from `tools/handoff-usage`.

## Claude signing

Russell confirmed these signing rules on Nov 20, 2026, and the `rsakauye` exception on Nov 21, 2026.

- Commit subjects, pull request titles, and issue or pull request comments start `[Claude]`. Commits keep a `Co-authored-by` line.
- The pull request body names the model in a plain sentence, for example "Made by Claude Code (Claude Opus 5.5, Claude Pro)."
- A claude.ai session can reach GitHub only as `rsakauye`. Russell gave claude.ai sessions a standing yes to push as `rsakauye` on Nov 21, 2026, and confirmed it on Nov 28, 2026. The scope:
  - Push `claude/` branches and open pull requests only. Never push to `main` or merge.
  - Never force-push or rewrite history.
  - Never change repo settings, secrets, or GitHub App permissions.
  - Add `(via Claude <model>)` to every commit subject, pull request title and body, and comment, for example `(via Claude Opus 5.5)`.
  - Russell can revoke this at any time. Once the `claude-rsakauye` App works from claude.ai, these pushes move to it.
