const origin = new URL(process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001").origin;
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname)) {
  throw new Error("Seed the demo through a loopback backend");
}
const email = "receivables-demo@example.test";
const password = process.env.DEMO_OWNER_PASSWORD;
if (!password || password.length < 12) throw new Error("Set DEMO_OWNER_PASSWORD to at least 12 characters");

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
for (const tenant of tenants) {
  const existing = organizations.find(({ slug }) => slug === tenant.slug);
  const org = existing ?? await (await request("/api/auth/organization/create", {
    method: "POST", body: { name: tenant.name, slug: tenant.slug },
  })).json();
  const path = `/api/v1/orgs/${org.id}`;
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
