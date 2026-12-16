import type { IncomingMessage } from "node:http";
import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { member } from "@payflow/db/schema";
import { fromNodeHeaders } from "better-auth/node";
import { and, drizzle, eq } from "@payflow/db/queries";
import type { createIdentity } from "./auth.js";
import { allows, type Capability } from "@payflow/db/permissions";
import { permissionContext } from "./permission-context.js";

export type Identity = ReturnType<typeof createIdentity>;
type Database = ReturnType<typeof drizzle>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function requireMembership(transaction: Transaction, organizationId: string,
  actorId: string, access: "read" | "write" | "member_write", authorizeRoute = false, capability?: Capability) {
  const [membership] = await transaction.select({ role: member.role, suspended: member.suspended }).from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, actorId))).for("share");
  if (!membership || membership.suspended) throw new ForbiddenException("Active organization membership required");
  if (capability) {
    if (!allows(membership.role, capability)) throw new ForbiddenException("Role permission required");
    return;
  }
  const context = authorizeRoute ? permissionContext.getStore() : undefined;
  if (access === "member_write" && context?.org === organizationId.toLowerCase() &&
    membership.role.split(",").some(role => ["owner","admin","finance_manager","accountant","collection_executive","member"].includes(role))) return;
  if (context?.org === organizationId.toLowerCase() && (access === "member_write" || access === "write") &&
    !allows(membership.role, context.capability)) throw new ForbiddenException("Role permission required");
  if (context?.org === organizationId.toLowerCase() && allows(membership.role, context.capability)) return;
  if (access === "write" && !membership.role.split(",").some((role) => role === "owner" || role === "admin" || role === "finance_manager")) {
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
      await requireMembership(transaction, organizationId, session.user.id, access === "owner_read" || access === "write" ? "write" : access, true);
      return operation(transaction, session.user.id);
    }, config);
  }
}
