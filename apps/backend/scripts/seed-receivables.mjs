import { randomUUID } from "node:crypto";
import { Pool } from "pg";

const origin = new URL(process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001").origin;
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname)) {
  throw new Error("Seed the demo through a loopback backend");
}
const email = "receivables-demo@example.test";
const password = process.env.DEMO_OWNER_PASSWORD;
if (!password || password.length < 12) throw new Error("Set DEMO_OWNER_PASSWORD to at least 12 characters");
const viewerPassword = process.env.DEMO_VIEWER_PASSWORD || password;
if (viewerPassword.length < 12) throw new Error("Set DEMO_VIEWER_PASSWORD to at least 12 characters");
if (process.env.PAYFLOW_HOSTED_DEMO_SEED === "1" && viewerPassword === password) {
  throw new Error("The hosted seed requires a distinct DEMO_VIEWER_PASSWORD");
}

let cookie;
async function request(path, { method = "GET", body, key, allow } = {}) {
  const response = await fetch(new URL(path, origin), {
    method,
    headers: {
      Origin: origin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok && response.status !== allow) {
    const { message } = await response.json().catch(() => ({}));
    throw new Error(`${method} ${path} failed (${response.status})${message ? `: ${message}` : ""}`);
  }
  return response;
}

async function all(path) {
  const rows = [];
  let cursor;
  do {
    const url = new URL(path, origin);
    if (cursor) url.searchParams.set("after", cursor);
    const { items, nextCursor } = await (await request(url.pathname + url.search)).json();
    rows.push(...items);
    cursor = nextCursor;
  } while (cursor);
  return rows;
}

const login = { method: "POST", body: { email, password }, allow: 401 };
let account = await request("/api/auth/sign-in/email", login);
if (account.status === 401) {
  account = await request("/api/auth/sign-up/email", {
    method: "POST", body: { email, password, name: "Demo Finance Owner" },
  });
}
cookie = account.headers.getSetCookie().map((value) => value.split(";")[0])
  .find((value) => value.startsWith("payflow.session_token=") || value.startsWith("__Secure-payflow.session_token="));
if (!cookie) throw new Error("The demo owner session could not be created");
const ownerId = (await account.clone().json()).user.id;

function dateIn(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
const tenants = [
  { name: "Demo Sahyadri Precision Works", slug: "demo-sahyadri-precision", buyer: "Konkan Pump Services",
    description: "CNC-machined mounting brackets", key: "00000000-0000-4000-8000-000000000301" },
  { name: "Demo Kaveri Packaging Studio", slug: "demo-kaveri-packaging", buyer: "Malgudi Foods",
    description: "Printed corrugated cartons", key: "00000000-0000-4000-8000-000000000302" },
];
const organizations = await (await request("/api/auth/organization/list")).json();
const seededOrganizations = new Map();
for (const tenant of tenants) {
  const existing = organizations.find(({ slug }) => slug === tenant.slug);
  const org = existing ?? await (await request("/api/auth/organization/create", {
    method: "POST", body: { name: tenant.name, slug: tenant.slug },
  })).json();
  const path = `/api/v1/orgs/${org.id}`;
  seededOrganizations.set(tenant.slug, org.id);
  const billingEmail = `accounts@${tenant.slug}.example.test`;
  const customers = await all(`${path}/customers`);
  const customer = customers.find(({ email }) => email === billingEmail) ??
    await (await request(`${path}/customers`, { method: "POST", body: {
      name: tenant.buyer, email: billingEmail, companyName: `${tenant.buyer} Pvt Ltd`,
      contactPerson: "Accounts Payable Team", paymentTermsDays: 30, creditLimitPaise: "15000000",
    } })).json();
  const invoices = await all(`${path}/invoices`);
  for (const example of [
    { number: "DEMO-OPEN", days: 14, quantity: 40, price: "42500" },
    { number: "DEMO-OVERDUE", days: -20, quantity: 55, price: "39000" },
    { number: "DEMO-PARTIAL", days: -7, quantity: 70, price: "54000" },
    { number: "DEMO-DISPUTED", days: -3, quantity: 36, price: "48500" },
  ]) {
    let invoice = invoices.find(({ number }) => number === example.number);
    if (!invoice) {
      invoice = await (await request(`${path}/invoices`, { method: "POST", body: {
        customerId: customer.id, number: example.number, dueDate: dateIn(example.days),
        items: [{ description: tenant.description, quantity: example.quantity, unitPricePaise: example.price }],
      } })).json();
    }
    const invoicePath = `${path}/invoices/${invoice.id}`;
    if (invoice.status === "draft") await request(`${invoicePath}/issue`, { method: "POST" });
    if (example.number === "DEMO-PARTIAL") {
      await request(`${path}/payments/record`, { method: "POST", key: tenant.key, body: {
        receivedOn: invoice.createdAt.slice(0, 10), amountPaise: "1250000",
        allocations: [{ invoiceId: invoice.id, amountPaise: "1250000" }],
      } });
    }
    if (example.number === "DEMO-DISPUTED") {
      const cases = await all(`${path}/disputes?invoiceId=${invoice.id}`);
      if (!cases.length) await request(`${path}/disputes`, { method: "POST",
        body: { invoiceId: invoice.id, reason: "Buyer reported a mismatch against the signed delivery note." } });
    }
  }
  console.log(`Seeded ${tenant.name}`);
}

async function demoUser(userEmail, name, password) {
  const signIn = await fetch(new URL("/api/auth/sign-in/email", origin), {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ email: userEmail, password }),
  });
  const response = signIn.status === 401 ? await fetch(new URL("/api/auth/sign-up/email", origin), {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ email: userEmail, name, password }),
  }) : signIn;
  if (!response.ok) throw new Error(`Could not prepare demo member ${userEmail} (${response.status})`);
  return (await response.json()).user.id;
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
try {
  const primary = seededOrganizations.get("demo-sahyadri-precision");
  for (const demoMember of [
    { email: "finance-demo@example.test", name: "Demo Finance Manager", role: "finance_manager" },
    { email: "accountant-demo@example.test", name: "Demo Accountant", role: "accountant" },
    { email: "viewer-demo@example.test", name: "Demo Read-only Viewer", role: "viewer" },
  ]) {
    const userId = await demoUser(demoMember.email, demoMember.name, demoMember.role === "viewer" ? viewerPassword : password);
    const result = await pool.query(`insert into payflow.member(id,"organizationId","userId",role,"createdAt")
      values($1,$2,$3,$4,now()) on conflict ("organizationId","userId") do update
      set role=excluded.role,suspended=false returning id`, [randomUUID(), primary, userId, demoMember.role]);
    await pool.query(`insert into payflow.audit_events(organization_id,actor_id,resource_id,action,metadata)
      values($1,$2,$3,'team.member_updated',$4::jsonb)`, [primary, ownerId, result.rows[0].id,
      JSON.stringify({ role: demoMember.role, seeded: true })]);
    console.log(`Prepared ${demoMember.role} demo account ${demoMember.email}`);
  }
} finally {
  await pool.end();
}
