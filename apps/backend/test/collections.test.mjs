import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { CollectionsService } from "../dist/modules/collections/collections.service.js";

test("MCP capabilities scope drafts and recheck current permissions", async () => {
  assert.ok(process.env.DATABASE_URL, "Use a disposable test database");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const actorId = randomUUID();
  const orgId = randomUUID();
  const otherOrgId = randomUUID();
  const customerId = randomUUID();
  const invoiceId = randomUUID();
  const foreignInvoiceId = randomUUID();
  const origin = new URL(process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001").origin;
  const identity = { pool, trustedOrigins: [origin],
    auth: { api: { getSession: async () => ({ user: { id: actorId } }) } } };
  const service = new CollectionsService(identity);
  try {
    await pool.query('INSERT INTO payflow."user" (id,name,email) VALUES ($1,$1,$2)',
      [actorId, `${actorId}@example.test`]);
    for (const [tenant, invoice, number] of [[orgId, invoiceId, "LOCAL"], [otherOrgId, foreignInvoiceId, "FOREIGN"]]) {
      await pool.query("INSERT INTO payflow.organizations (id,name,slug) VALUES ($1,$2,$2)", [tenant, tenant]);
      await pool.query("INSERT INTO payflow.customers (organization_id,id,name,email) VALUES ($1,$2,'Synthetic','billing@example.test')",
        [tenant, customerId]);
      await pool.query(`INSERT INTO payflow.invoices
        (organization_id,id,customer_id,number,status,due_date,total_paise,balance_paise,issued_at)
        VALUES ($1,$2,$3,$4,'issued','2026-12-31',10001,5001,now())`, [tenant, invoice, customerId, number]);
    }
    await pool.query(`INSERT INTO payflow.member (id,"organizationId","userId",role,"createdAt")
      VALUES ($1,$2,$1,'owner',now())`, [actorId, orgId]);

    await assert.rejects(service.startRun({ origin }, orgId, foreignInvoiceId), { status: 404 });
    await assert.rejects(service.startRun({ origin }, otherOrgId, foreignInvoiceId), { status: 403 });
    const { runId, capability } = await service.startRun({ origin }, orgId, invoiceId);
    const post = (method, params, token = capability, extra = {}) => fetch(new URL("/api/v1/internal/collections/mcp", origin), {
      method: "POST", headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream",
        "Content-Type": "application/json", "MCP-Protocol-Version": "2025-06-18", ...extra },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    async function call(name, args = {}) {
      const response = await post("tools/call", { name, arguments: args });
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.json()).result;
    }

    assert.equal((await post("initialize", {})).status, 200);
    assert.equal((await (await post("tools/list")).json()).result.tools.length, 2);
    assert.equal((await post("tools/list", {}, "x".repeat(43))).status, 401);
    assert.equal((await post("tools/list", {}, capability, { Origin: origin })).status, 403);
    assert.equal((await call("get_receivables_context", { invoiceId: foreignInvoiceId })).isError, true);
    const context = (await call("get_receivables_context")).structuredContent;
    assert.deepEqual(context, { invoiceNumber: "LOCAL", customerName: "Synthetic", dueDate: "2026-12-31",
      balancePaise: "5001", eligibility: "eligible" });
    const content = { subject: "Invoice reminder", body: "Please review the outstanding balance." };
    assert.equal((await call("save_reminder_draft", { ...content, recipient: "other@example.test" })).isError, true);
    const [first, second] = await Promise.all([call("save_reminder_draft", content), call("save_reminder_draft", content)]);
    assert.ok(first.structuredContent.draftId);
    assert.deepEqual(first.structuredContent, second.structuredContent);
    assert.equal((await call("save_reminder_draft", { ...content, subject: "Changed" })).isError, true);
    const drafts = await pool.query("SELECT recipient FROM payflow.reminder_drafts WHERE organization_id=$1", [orgId]);
    assert.deepEqual(drafts.rows, [{ recipient: "billing@example.test" }]);
    await pool.query("update payflow.reminder_drafts set created_at=now()-interval '4 days' where organization_id=$1", [orgId]);

    let dispatches = 0;
    let dispatchedAuthorization;
    const orchestrator = new CollectionsService(identity, async (endpoint, options) => {
      dispatches++;
      assert.equal(endpoint.pathname, "/internal/collections/draft");
      dispatchedAuthorization = options.headers.Authorization;
      const details = await service.call(dispatchedAuthorization, "get_invoice_details", {});
      await service.call(dispatchedAuthorization, "create_reminder_draft", { tone: details.tone, variant: "standard", followUpDays: 4 });
      throw new Error("Simulated lost response after draft save");
    });
    const key = randomUUID();
    const [submission, replay] = await Promise.all([
      orchestrator.submit({ origin }, orgId, invoiceId, key), orchestrator.submit({ origin }, orgId, invoiceId, key),
    ]);
    assert.deepEqual(submission, replay);
    assert.equal(dispatches, 1);
    const completed = await orchestrator.status({}, orgId, submission.runId);
    assert.equal(completed.status, "drafted");
    assert.ok(completed.draftId);
    await assert.rejects(service.call(dispatchedAuthorization, "get_receivables_context", {}), { status: 401 });
    await assert.rejects(orchestrator.status({}, otherOrgId, submission.runId), { status: 403 });
    await pool.query(`INSERT INTO payflow.invoices
      (organization_id,id,customer_id,number,status,due_date,total_paise,balance_paise,issued_at)
      VALUES ($1,$2,$3,'CHANGED','issued','2026-12-31',10001,5001,now())`, [orgId, foreignInvoiceId, customerId]);
    await assert.rejects(orchestrator.submit({ origin }, orgId, foreignInvoiceId, key), { status: 409 });
    const unavailable = new CollectionsService(identity, async () => new Response(null, { status: 502 }));
    const failed = await unavailable.submit({ origin }, orgId, invoiceId, randomUUID());
    assert.equal((await unavailable.status({}, orgId, failed.runId)).status, "failed");

    const paused = await service.startRun({ origin }, orgId, invoiceId);
    await pool.query("UPDATE payflow.customers SET collection_preference='paused' WHERE organization_id=$1 AND id=$2", [orgId, customerId]);
    const contextWhilePaused = await service.call(`Bearer ${paused.capability}`, "get_receivables_context", {});
    assert.equal(contextWhilePaused.eligibility, "collections_paused");
    await assert.rejects(service.call(`Bearer ${paused.capability}`, "save_reminder_draft", content), { status: 409 });
    await pool.query("UPDATE payflow.customers SET collection_preference='email' WHERE organization_id=$1 AND id=$2", [orgId, customerId]);

    await pool.query("UPDATE payflow.invoices SET balance_paise=0 WHERE organization_id=$1 AND id=$2", [orgId, invoiceId]);
    const paid = await service.startRun({ origin }, orgId, invoiceId);
    await assert.rejects(service.call(`Bearer ${paid.capability}`, "save_reminder_draft", content), { status: 409 });
    await pool.query("UPDATE payflow.collection_runs SET expires_at=now() WHERE organization_id=$1 AND id=$2", [orgId, runId]);
    assert.equal((await post("tools/list")).status, 401);
    await pool.query("UPDATE payflow.member SET role='member' WHERE id=$1", [actorId]);
    assert.equal((await post("tools/list", {}, paid.capability)).status, 403);
    await assert.rejects(orchestrator.status({}, orgId, submission.runId), { status: 403 });
  } finally {
    try {
      for (const table of ["audit_events", "reminder_drafts", "collection_runs", "invoices", "customers"]) {
        await pool.query(`DELETE FROM payflow.${table} WHERE organization_id IN ($1,$2)`, [orgId, otherOrgId]);
      }
      await pool.query("DELETE FROM payflow.organizations WHERE id IN ($1,$2)", [orgId, otherOrgId]);
      await pool.query('DELETE FROM payflow."user" WHERE id=$1', [actorId]);
    } finally {
      await pool.end();
    }
  }
});
