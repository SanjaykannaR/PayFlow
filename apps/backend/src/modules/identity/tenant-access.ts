import type { IncomingMessage } from "node:http";
import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { member } from "@payflow/db/schema";
import { fromNodeHeaders } from "better-auth/node";
import { and, drizzle, eq } from "@payflow/db/queries";
import type { createIdentity } from "./auth.js";

export type Identity = ReturnType<typeof createIdentity>;
type Database = ReturnType<typeof drizzle>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function requireMembership(transaction: Transaction, organizationId: string,
  actorId: string, access: "read" | "write") {
  const [membership] = await transaction.select({ role: member.role }).from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, actorId))).for("share");
  if (!membership) throw new ForbiddenException("Organization membership required");
  if (access === "write" && !membership.role.split(",").some((role) => role === "owner" || role === "admin")) {
    throw new ForbiddenException("Owner or admin role required");
  }
}

export class TenantAccess {
  private readonly db: Database;

  constructor(private readonly identity: Identity) {
    this.db = drizzle(identity.pool);
  }

  async within<T>(
    headers: IncomingMessage["headers"],
    organizationId: string,
    access: "read" | "write" | "owner_read" | "member_write",
    operation: (transaction: Transaction, actorId: string) => Promise<T>,
    config?: { isolationLevel: "repeatable read" },
  ): Promise<T> {
    const session = await this.identity.auth.api.getSession({ headers: fromNodeHeaders(headers) });
    if (!session) throw new UnauthorizedException();
    if ((access === "write" || access === "member_write") && !this.identity.trustedOrigins.some((origin) => origin === headers.origin)) {
      throw new ForbiddenException("Untrusted request origin");
    }

    return this.db.transaction(async (transaction) => {
      await requireMembership(transaction, organizationId, session.user.id, access === "owner_read" || access === "write" ? "write" : "read");
      return operation(transaction, session.user.id);
    }, config);
  }
}
