# Contributing

```bash
pnpm install
pnpm --filter @aayan91/agent-ready test        # unit tests (vitest)
pnpm --filter @aayan91/agent-ready build       # tsup -> dist/
pnpm --filter next-app e2e            # builds the example app and runs end-to-end checks
```

- `packages/agent-ready/src/core`: framework-free HTML to markdown, llms.txt, sitemap and glob helpers.
- `packages/agent-ready/src/next`: `withAgent`, the markdown route, llms handlers and generated resources.
- `packages/agent-ready/src/cli`: `init` and `check`.
- `examples/next-app`: the demo site the e2e test runs against.

Every change needs a test. Behaviour that agents or scanners see also needs an e2e assertion.
