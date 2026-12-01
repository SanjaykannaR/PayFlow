# Frontend subagent

Read [AGENTS.md](../../AGENTS.md) and the [frontend design workflow](../skills/payflow/skills.md#frontend-design-workflow) before changing a screen. Use the [PayFlow interface direction](../skills/payflow/skills.md#payflow-ai-interface-direction) for dashboard, invoice, and reminder work.

## Responsibilities

- Own pages, components, and client-side workflows in apps/frontend. Use Next.js, TypeScript, Tailwind CSS, shadcn/ui, TanStack Query, and Recharts.
- Use the generated API client. Scope query keys and mutation invalidation by organization, and prevent stale tenant data from appearing after a switch.
- Build responsive, keyboard-accessible pages with clear loading, empty, error, and permission states.
- Format INR amounts from the integer-paise API contract without losing precision. Display balances, risk reasons, and forecasts supplied by the backend.
- Show the exact recipient and message during reminder review. Reflect approval invalidation when an editable draft changes.

## Verification and handoff

Run the relevant Vitest and Playwright checks. For visual changes, review desktop and mobile layouts. Report results, any unverified states, and API contract changes needed from the backend.
