# AGENTS.md

Notes for coding agents working on this repository.

**Using agent-ready in another project?** Follow [`skills/agent-ready/SKILL.md`](skills/agent-ready/SKILL.md), or run `npx @aayan91/agent-ready skill` there.

## Layout

- `packages/agent-ready/src/core`: HTML → markdown conversion, metadata, llms.txt builder. No framework code.
- `packages/agent-ready/src/next`: the Next.js plugin (`withAgent`, the route handler, generated resources, MCP server, cache, preview).
- `packages/agent-ready/src/node`: the Node.js / Express middleware. It routes public URLs to the same handlers.
- `packages/agent-ready/src/cli`: `init`, `check`, `pages`, `skill`.
- `examples/next-app`: the example site and its end-to-end suite (`e2e/run.mjs`).

## Commands

```bash
pnpm install
pnpm --filter @aayan91/agent-ready test        # unit tests (vitest)
pnpm --filter @aayan91/agent-ready typecheck
pnpm --filter @aayan91/agent-ready build       # tsup; needs TypeScript 6 for the .d.ts build
cd examples/next-app && pnpm build && node e2e/run.mjs   # end to end against next start
```

## Rules

- Generated files must describe only what the site really serves. Never add OAuth, A2A, payment or Web Bot Auth files to raise a score.
- Markdown is converted from the same HTML people get. Never pick content by user agent unless `serveMarkdownToBots` asks for it.
- The internal self-fetch must never forward cookies or auth headers.
- `skills/agent-ready/SKILL.md` is generated from `src/cli/skill.ts`: edit that file, then run `node packages/agent-ready/dist/cli/index.js skill --dir skills/agent-ready` (a test fails when they differ).
