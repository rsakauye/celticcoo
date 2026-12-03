# Gemini

Follow [AGENTS.md](AGENTS.md). It is the single source of rules for every agent here, including the Gemini section. Do not copy rules into this file.

## Gemini-only notes

- Antigravity loads `GEMINI.md` or `AGENTS.md` at the repo root automatically, and also reads `.agents/rules/*.md`.

## Settings for Russell (not for the agent)

- Sign in with Google AI Pro. Keep AI Credit Overages off.
- Default to Gemini 4 Hydrogen or Gemini 4 Neon (or Orchestrator (Neon)) for routine work. Use Gemini 4 Argon for larger tasks. Gemini 3.8 Flash shares the weekly and 5-hour limits with Neon/Hydrogen; Argon has a separate weekly limit on Pro.
- Permission preset: use `default` or `request review`, not `always-proceed (turbo)`.
- Connect GitHub and grant only `rsakauye/ai-monorepo` and `rsakauye/celticcoo`.
