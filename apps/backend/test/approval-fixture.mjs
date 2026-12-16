import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ApprovalService } from "../dist/modules/approvals/approval-service.js";
import { setTimeout } from "node:timers/promises";

export const approvalOrigin = new URL(process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001").origin;

export async function approvalApi(path, status, { body, cookie, key, origin = approvalOrigin, method } = {}) {
  const response = await fetch(new URL(path, approvalOrigin), {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(key ? { "Idempotency-Key": key } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
}

export async function approvalAccount(name = "Synthetic Approver") {
  const suffix = randomUUID();
  const email = "approval-" + suffix + "@example.test";
  const password = "Test-" + suffix;
  const response = await fetch(new URL("/api/auth/sign-up/email", approvalOrigin), {
    method: "POST", headers: { Origin: approvalOrigin, "Content-Type": "application/json" },
    body: JSON.stringify({ email, name, password }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const { user } = await response.json();
  const cookie = response.headers.getSetCookie().map((item) => item.split(";")[0]).find((item) => item.startsWith("payflow.session_token="));
  assert.ok(cookie);
  return { id: user.id, email, password, cookie };
}

export function addApprovalMember(pool, org, actor, role = "admin") {
  return pool.query('insert into payflow.member (id,"organizationId","userId",role,"createdAt") values ($1,$2,$3,$4,now())',
    [randomUUID(), org, actor.id, role]);
}

export async function removeApprovalAccount(pool, actor) {
  if (actor) await pool.query('delete from payflow."user" where id=$1', [actor.id]);
}

export async function createApprovalReviewer(pool, org) {
  const reviewer = await approvalAccount();
  await addApprovalMember(pool, org, reviewer);
  return reviewer;
}

export async function authorizeFixture(pool, prefix, id, reviewer, version = 1) {
  const path = prefix + "/approval-requests/" + id;
  await approvalApi(path + "/decision", 200, { body: { kind: "approve", version }, cookie: reviewer.cookie, key: id });
  const worker = new ApprovalService({ pool });
  let request;
  for (let attempt = 0; attempt < 20; attempt++) {
    await worker.runDue();
    request = await approvalApi(path, 200, { cookie: reviewer.cookie });
    if (request.status !== "approved") break;
    await setTimeout(25);
  }
  return request;
}
