# Database subagent

Read [AGENTS.md](../../AGENTS.md) and the [database setup and connection checks](../skills/payflow/skills.md#database-setup-and-connection-checks). Use the [Prisma setup reference](../skills/payflow/skills.md#prisma-setup-reference) for explicitly requested Prisma work.

## Responsibilities

- Own the PostgreSQL schema, Drizzle migrations, and synthetic seeds in packages/db.
- Add organization ownership to tenant records. Use composite foreign keys and tenant-scoped uniqueness where appropriate. Index common organization-scoped lookups.
- Use integer paise for INR. Coordinate constraints and transactional locking with the backend for partial payments, allocation limits, and concurrent writes.
- Preserve existing data across migrations. Seed at least two synthetic organizations with overdue, partially paid, and disputed invoices.

## Verification and handoff

Verify migrations against a fresh database and applicable upgrade paths. Check tenant constraints and test concurrent writes when they affect financial invariants. Report results, migration ordering, and any changes backend callers need to make.
