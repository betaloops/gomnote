# AGENTS.md

Instructions for coding agents live in [CLAUDE.md](CLAUDE.md). Read it before changing anything.

What you must know right away:

- The "Settled decisions" table in CLAUDE.md: **do not propose again**. To change one, open an issue with measurements
  ([docs/decisions/](docs/decisions/)).
- Before changing an area, read its design doc in [docs/design/](docs/design/) first, and record new decisions there (conclusions, no quality figures: [docs/README.md](docs/README.md#writing-docs)).
- Before you finish: `npm run typecheck && npm run lint && npm run format:check && npm test` (CI also runs `npm run licenses`).
