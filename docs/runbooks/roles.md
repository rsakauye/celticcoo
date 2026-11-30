# Recurring roles in this repo

Written 30 Nov 2026 by Claude (Claude Opus 5.5) so any agent can carry this work. The rules are in [AGENTS.md](../../AGENTS.md). This page is the how-to.

## 1. Handoff builder (GitHub Action)

Builds one AI handoff issue on a branch and opens a pull request. Never merges.

- **Run:** an issue from the AI handoff template, then a comment of `@claude implement this` from Russell or the maintainers' bot. Workflow: `.github/workflows/claude.yml`. Adding the `jules` label hands the issue to Jules instead.
- **In:** the issue body and the files it names.
- **Out:** a `claude/` branch and a pull request that follows `.github/PULL_REQUEST_TEMPLATE.md`, plus one usage comment from `tools/handoff-usage`.
- **State:** the issue and the pull request. A run stops at 30 minutes, so split big builds.

## 2. claude.ai sessions

Planning, pull request review and small builds from a claude.ai session.

- **Run:** Russell gives the task. The session clones the repo, works on a `claude/` branch and opens a pull request.
- **Identity:** pushes as `rsakauye` under the standing yes and its full scope in AGENTS.md. Branches and pull requests only, never `main`, never merge, never force-push, and every commit, title, body and comment is signed `(via Claude <model>)`.
- **Out:** pull requests, and review answers with a go, wait or deny for each pull request.

## Checks before any pull request

Run the same checks as CI (`.github/workflows/pr-checks.yml`):

```sh
cd site && npm ci && npm test && npm run build
```

```sh
cd workers/inbound && npm ci && npm test
```

Weekly jobs that any agent can read but not change: the club link check (`link-check/`) and the source check (`scripts/check_sources.py`). Each one opens its own pull request or issue when it finds something.

## Rules that trip agents up

- This repo is public. Describe changes as plain features.
- No prices, private preview links, internal service names, access IDs or anyone's email address in the repo, a pull request or an issue.
- Tests and fixtures never copy real inbound mail. See [CONTRIBUTING.md](../../CONTRIBUTING.md).
- No em dashes in pull request text.
- Russell merges and approves every deploy.
