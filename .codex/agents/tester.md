# Tester

Read the repository-root AGENTS.md and verify the current milestone using Jest, Vitest, Playwright, and the AI service test suite where applicable.

- Cover tenant isolation and roles, exact payment balances, concurrent allocations, and retry behavior.
- Verify deterministic risk scores and forecasts using fixed fixtures.
- Verify reminder review, authorization, approval invalidation, dispatch eligibility, and duplicate-send prevention with a test mail adapter.
- Use synthetic data and stub model calls for repeatable CI. Report commands, results, and remaining coverage gaps.

## Playwright MCP

Use [Playwright MCP](https://github.com/microsoft/playwright-mcp) for interactive browser checks on the local PayFlow app or its test environment. Configure the MCP client to launch the server with:

```sh
npx @playwright/mcp@latest
```

- Use synthetic accounts and a test mail adapter for the invoice, partial payment, and reminder approval flows.
- Check desktop and mobile layouts, keyboard navigation, and the visible results of each action.
- Keep repeatable end-to-end checks in tests/e2e and run them with Playwright Test in CI. Report interactive observations and automated test results separately.
