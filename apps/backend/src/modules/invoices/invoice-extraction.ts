import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BadGatewayException, BadRequestException, ConflictException, HttpException, ServiceUnavailableException } from "@nestjs/common";
import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { auditEvents, invoices } from "@payflow/db/schema";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { object } from "../receivables/input.js";
import { invoiceInput } from "./invoice-input.js";
import { attachInvoiceFile, type invoiceFile } from "./invoice-records.js";
import { draftConflict, invoiceDetail, lockInvoiceNumbers, saveDraft } from "./invoices.service.js";

type Headers = IncomingMessage["headers"];
type Source = ReturnType<typeof invoiceFile>;
type ProofContext = { org: string; actorId: string; sourceHash: string; runId: string; expires: number };

function signature(payload: string, secret: string) {
  return createHmac("sha256", secret).update("invoice-extraction-v1:").update(payload).digest();
}

export function signReview(context: ProofContext, secret: string) {
  const payload = Buffer.from(JSON.stringify(context)).toString("base64url");
  return `${payload}.${signature(payload, secret).toString("base64url")}`;
}

export function verifyReview(proof: unknown, context: Omit<ProofContext, "expires" | "runId">, secret: string) {
  const parts = typeof proof === "string" && proof.length <= 700 ? /^([\w-]+)\.([\w-]{43})$/.exec(proof) : null;
  const reject = () => new BadRequestException("Extract and verify this source again before saving");
  if (!parts || !timingSafeEqual(signature(parts[1], secret), Buffer.from(parts[2], "base64url"))) throw reject();
  const value: ProofContext = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  if (value.org !== context.org || value.actorId !== context.actorId || value.sourceHash !== context.sourceHash ||
    value.expires <= Date.now()) throw reject();
  return value.runId;
}

export class InvoiceExtraction {
  private readonly access: TenantAccess;
  private readonly db: ReturnType<typeof drizzle>;
  constructor(identity: Identity, private readonly fetchProvider: typeof fetch = fetch) {
    this.access = new TenantAccess(identity);
    this.db = drizzle(identity.pool);
  }

  private secret() {
    const transport = process.env.INVOICE_EXTRACTION_SECRET;
    const signing = process.env.BETTER_AUTH_SECRET;
    if (!transport || transport.length < 32 || !signing || signing.length < 32 || signing === transport) {
      throw new ServiceUnavailableException("Invoice extraction has not been configured");
    }
    return { transport, signing };
  }

  async extract(headers: Headers, org: string, source: Source, consent: unknown) {
    if (consent !== "true") throw new BadRequestException("Confirm that the invoice can be processed by the configured AI provider");
    const { transport, signing } = this.secret();
    const run = await this.access.within(headers, org, "write", async (tx, actorId) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`invoice-extraction:${org}`},0))`);
      const [duplicate] = await tx.select({ id: invoices.id }).from(invoices)
        .where(and(eq(invoices.organizationId, org), eq(invoices.sourceHash, source.sourceHash)));
      if (duplicate) throw new ConflictException("This source already belongs to a verified invoice");
      const [recent] = await tx.select({ id: auditEvents.id }).from(auditEvents).where(and(eq(auditEvents.organizationId, org),
        eq(auditEvents.action, "invoice.extraction_started"), sql`${auditEvents.createdAt} > clock_timestamp()-interval '15 seconds'`)).limit(1);
      if (recent) throw new HttpException("Wait before requesting another extraction", 429);
      const runId = randomUUID();
      await recordEvent(tx, { organizationId: org, actorId, resourceId: runId, action: "invoice.extraction_started",
        metadata: { mediaType: source.mediaType } });
      return { org, actorId, runId, sourceHash: source.sourceHash };
    });
    let suggestions: unknown = null;
    let unavailable = false;
    try {
      const response = await this.fetchProvider(new URL("/internal/invoices/extract",
        process.env.COLLECTIONS_AI_URL ?? "http://127.0.0.1:8000"), {
        method: "POST", body: new Uint8Array(source.content), redirect: "error", signal: AbortSignal.timeout(45_000),
        headers: { "Content-Type": source.mediaType, Authorization: `Bearer ${transport}` },
      });
      if (response.ok) suggestions = await response.json();
      else unavailable = response.status === 503;
    } catch { unavailable = true; }
    await this.db.transaction((tx) => recordEvent(tx, { organizationId: org, actorId: run.actorId, resourceId: run.runId,
      action: "invoice.extraction_finished", metadata: { outcome: suggestions ? "review_required" : "failed" } }));
    return this.access.within(headers, org, "owner_read", async () => {
      if (unavailable) throw new ServiceUnavailableException("AI extraction is unavailable");
      if (!suggestions) throw new BadGatewayException("Extraction failed. Upload a clearer document or enter the invoice manually.");
      return { suggestions, proof: signReview({ ...run, expires: Date.now() + 30 * 60_000 }, signing) };
    });
  }

  async save(headers: Headers, org: string, source: Source, raw: unknown) {
    if (typeof raw !== "string" || raw.length > 100_000) throw new BadRequestException("Review the extracted fields before saving");
    let decoded: unknown;
    try { decoded = JSON.parse(raw); } catch { throw new BadRequestException("Provide valid verified invoice data"); }
    const value = object(decoded, ["approved", "proof", "invoice"]);
    if (value.approved !== true) throw new BadRequestException("Human verification is required before saving");
    const draft = invoiceInput(value.invoice);
    const { signing } = this.secret();
    try {
      return await this.access.within(headers, org, "write", async (tx, actorId) => {
        const runId = verifyReview(value.proof, { org, actorId, sourceHash: source.sourceHash }, signing);
        await lockInvoiceNumbers(tx, org);
        const invoice = await saveDraft(tx, org, actorId, draft, { sourceHash: source.sourceHash });
        await attachInvoiceFile(tx, org, invoice.id, actorId, source);
        await recordEvent(tx, { organizationId: org, actorId, resourceId: invoice.id, action: "invoice.extraction_verified",
          metadata: { runId } });
        return invoiceDetail(tx, invoice);
      });
    } catch (error) { return draftConflict(error); }
  }
}
