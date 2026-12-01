import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { parseCustomerInput } from "../dist/modules/customers/customer-input.js";

const origin = new URL(process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001").origin;

function request(path, { method = "GET", cookie, body, requestOrigin = origin } = {}) {
  return fetch(new URL(path, origin), {
    method,
    headers: {
      Origin: requestOrigin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("customer input normalizes fields and rejects invalid or unexpected values", () => {
  assert.deepEqual(parseCustomerInput({ name: "  Aster Tools ", email: " accounts@example.test " }, "create"),
    { name: "Aster Tools", email: "accounts@example.test" });
  assert.deepEqual(parseCustomerInput({ email: null }, "update"), { email: null });
  for (const body of [{}, [], { name: " " }, { name: "a".repeat(161) }, { name: "a\0" },
    { email: "invalid" }, { organizationId: randomUUID() }]) {
    assert.throws(() => parseCustomerInput(body, "update"), { status: 400 });
  }
  assert.throws(() => parseCustomerInput({ email: null }, "create"), { status: 400 });
});

test("customer API scopes reads and writes to current tenant membership", async () => {
  assert.ok(process.env.DATABASE_URL, "Use a disposable test database");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const suffix = randomUUID();
  const slugs = [`aster-${suffix}`, `lotus-${suffix}`];
  const emails = [`owner-${suffix}@example.test`, `staff-${suffix}@example.test`];

  async function signUp(email) {
    const response = await request("/api/auth/sign-up/email", {
      method: "POST", body: { name: "Test Finance User", email, password: `Test-${suffix}` },
    });
    assert.equal(response.status, 200, await response.clone().text());
    const { user } = await response.json();
    const cookie = response.headers.getSetCookie().map((value) => value.split(";")[0])
      .find((value) => value.startsWith("payflow.session_token="));
    assert.ok(cookie);
    return { id: user.id, cookie };
  }

  async function createOrganization(slug, cookie) {
    const response = await request("/api/auth/organization/create", {
      method: "POST", cookie, body: { name: slug, slug },
    });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).id;
  }

  try {
    const openApi = await request("/api/v1/docs-json");
    assert.equal(openApi.status, 200);
    const contract = await openApi.json();
    const paths = contract.paths["/api/v1/orgs/{orgId}/customers"];
    assert.deepEqual(paths.post.security, [{ cookie: [] }]);
    assert.equal(contract.components.securitySchemes.cookie.name, "payflow.session_token");

    const owner = await signUp(emails[0]);
    const staff = await signUp(emails[1]);
    const first = await createOrganization(slugs[0], owner.cookie);
    const second = await createOrganization(slugs[1], owner.cookie);
    await pool.query('INSERT INTO payflow.member (id, "organizationId", "userId", role) VALUES ($1, $2, $3, $4)',
      [randomUUID(), first, staff.id, "member"]);

    const endpoint = `/api/v1/orgs/${first}/customers`;
    const otherEndpoint = `/api/v1/orgs/${second}/customers`;
    const create = { method: "POST", cookie: owner.cookie, body: { name: " Aster Tools ", email: "billing@example.test" } };
    assert.equal((await request(endpoint)).status, 401);
    assert.equal((await request(endpoint, { ...create, requestOrigin: "https://example.test" })).status, 403);
    assert.equal((await request(endpoint, { ...create, cookie: staff.cookie })).status, 403);
    assert.equal((await request(endpoint, { ...create, body: { name: " ", email: false } })).status, 400);
    const created = await request(endpoint, create);
    assert.equal(created.status, 201, await created.clone().text());
    const customer = await created.json();
    assert.equal(customer.organizationId, first);
    assert.equal(customer.name, "Aster Tools");
    assert.equal(customer.email, "billing@example.test");
    if (process.env.TEST_FRONTEND_URL) {
      const screen = new URL("/workspace/customers", process.env.TEST_FRONTEND_URL);
      const render = await fetch(screen, { headers: { Cookie: owner.cookie } });
      assert.equal(render.status, 200);
      assert.match(await render.text(), /Add customer/);
      const proxy = await fetch(new URL(`${otherEndpoint}?limit=1`, screen), {
        headers: { Cookie: owner.cookie },
      });
      assert.equal(proxy.status, 200);
      assert.deepEqual((await proxy.json()).items, []);
    }
    assert.equal((await request(endpoint, { ...create, body: { name: "Lotus Packaging" } })).status, 201);
    assert.equal((await request(otherEndpoint, { ...create, body: { name: "Another Tenant Customer" } })).status, 201);

    const page = await request(`${endpoint}?limit=1`, { cookie: staff.cookie });
    assert.equal(page.status, 200);
    const { items, nextCursor } = await page.json();
    assert.equal(items.length, 1);
    assert.equal(nextCursor, items[0].id);
    const next = await request(`${endpoint}?limit=1&after=${nextCursor}`, { cookie: staff.cookie });
    assert.equal(next.status, 200);
    const remaining = await next.json();
    assert.equal(remaining.items.length, 1);
    assert.notEqual(remaining.items[0].id, nextCursor);
    assert.equal(remaining.items[0].organizationId, first);
    assert.equal(remaining.nextCursor, null);
    assert.equal((await request(`${endpoint}?limit=101`, { cookie: owner.cookie })).status, 400);

    const detail = `${endpoint}/${customer.id}`;
    const otherDetail = `${otherEndpoint}/${customer.id}`;
    const update = { method: "PATCH", cookie: owner.cookie, body: { name: "Aster Tools India", email: null } };
    assert.equal((await request(detail, { cookie: staff.cookie })).status, 200);
    assert.equal((await request(otherEndpoint, { cookie: staff.cookie })).status, 403);
    assert.equal((await request(otherDetail, { cookie: owner.cookie })).status, 404);
    assert.equal((await request(otherDetail, update)).status, 404);
    assert.equal((await request(detail, { ...update, cookie: staff.cookie })).status, 403);
    await pool.query('UPDATE payflow.member SET role = $1 WHERE "organizationId" = $2 AND "userId" = $3',
      ["admin", first, staff.id]);
    const updated = await request(detail, { ...update, cookie: staff.cookie });
    assert.equal(updated.status, 200, await updated.clone().text());
    const saved = await updated.json();
    assert.equal(saved.name, "Aster Tools India");
    assert.equal(saved.email, null);
    await pool.query('DELETE FROM payflow.member WHERE "organizationId" = $1 AND "userId" = $2', [first, staff.id]);
    assert.equal((await request(detail, { cookie: staff.cookie })).status, 403);
  } finally {
    try {
      await pool.query("DELETE FROM payflow.customers WHERE organization_id IN (SELECT id FROM payflow.organizations WHERE slug = ANY($1))", [slugs]);
      await pool.query("DELETE FROM payflow.organizations WHERE slug = ANY($1)", [slugs]);
      await pool.query('DELETE FROM payflow."user" WHERE email = ANY($1)', [emails]);
    } finally {
      await pool.end();
    }
  }
});
