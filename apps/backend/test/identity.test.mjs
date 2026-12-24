import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";

const baseUrl = process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001";
const mailpitUrl = process.env.TEST_MAILPIT_URL ?? "http://127.0.0.1:8025";

async function emailLink(recipient, subject) {
  const search = new URL("/api/v1/search", mailpitUrl);
  search.searchParams.set("query", `to:${recipient}`);
  for (let attempt = 0; attempt < 20; attempt++) {
    const result = await fetch(search);
    assert.equal(result.status, 200);
    const { messages } = await result.json();
    const match = messages?.find((message) => message.Subject === subject);
    if (match) {
      const detail = await fetch(new URL(`/api/v1/message/${match.ID}`, mailpitUrl));
      assert.equal(detail.status, 200);
      const { Text } = await detail.json();
      return new URL(Text.trim().split(/\r?\n/).at(-1));
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Expected an email with subject "${subject}" in Mailpit`);
}

function request(path, { body, cookie } = {}) {
  const headers = { Origin: baseUrl };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  return fetch(new URL(`/api/auth/${path}`, baseUrl), {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function sessionCookie(response) {
  const value = response.headers.getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .find((cookie) => cookie.startsWith("payflow.session_token="));
  assert.ok(value, "Expected a PayFlow session cookie");
  return value;
}

test("Google uses the browser-facing callback and Apple stays disabled", {
  skip: !process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET,
}, async () => {
  const frontend = process.env.FRONTEND_ORIGIN ?? "http://localhost:3000";
  const target = process.env.TEST_FRONTEND_URL ?? baseUrl;
  const providers = await fetch(new URL("/api/auth/providers", target));
  assert.deepEqual(await providers.json(), { google: true });
  const callbackURL = new URL("/invite/synthetic-invitation", frontend).href;
  const body = { provider: "google", callbackURL, disableRedirect: true };
  const response = await fetch(new URL("/api/auth/sign-in/social", target), {
    method: "POST", headers: { Origin: frontend, "Content-Type": "application/json" },
    body: JSON.stringify(body), redirect: "manual",
  });
  assert.equal(response.status, 200, await response.clone().text());
  const { url } = await response.json();
  const destination = new URL(url);
  assert.equal(destination.origin, "https://accounts.google.com");
  assert.equal(destination.searchParams.get("redirect_uri"), new URL("/api/auth/callback/google", frontend).href);
  assert.equal(destination.searchParams.get("code_challenge_method"), "S256");
  assert.ok(destination.searchParams.get("state"));
  assert.ok(response.headers.getSetCookie().length, "Expected OAuth state cookie through the proxy");
  assert.equal((await request("link-social", { body })).status, 401);
  assert.equal((await request("sign-in/social", { body: { ...body, provider: "apple" } })).status, 404);
  if (process.env.TEST_FRONTEND_URL) {
    const html = await (await fetch(new URL("/sign-in", target))).text();
    assert.match(html, /Continue with Google/);
    assert.match(html, /autocomplete="current-password"/i);
    assert.doesNotMatch(html, /Sign in with Apple/i);
  }
});

test("email registration, session lookup, sign-out, and sign-in", async () => {
  assert.ok(process.env.DATABASE_URL, "Use a local or CI test database");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const email = `identity-${randomUUID()}@example.test`;
  const password = `Test-${randomUUID()}`;

  try {
    const guest = await request("get-session");
    assert.equal(guest.status, 200);
    assert.equal(await guest.json(), null);

    const registration = await request("sign-up/email", {
      body: { name: "Synthetic Finance User", email, password },
    });
    assert.equal(registration.status, 200);
    const cookie = sessionCookie(registration);
    const authenticated = await request("get-session", { cookie });
    assert.equal(authenticated.status, 200);
    assert.equal((await authenticated.json()).user.email, email);

    const logout = await request("sign-out", { body: {}, cookie });
    assert.equal(logout.status, 200);
    const invalidated = await request("get-session", { cookie });
    assert.equal(await invalidated.json(), null);

    const login = await request("sign-in/email", { body: { email, password } });
    assert.equal(login.status, 200);
    assert.notEqual(sessionCookie(login), cookie);
    if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
      const link = await request("link-social", { cookie: sessionCookie(login),
        body: { provider: "google", disableRedirect: true } });
      assert.equal(link.status, 200, await link.clone().text());
      assert.equal(new URL((await link.json()).url).origin, "https://accounts.google.com");
    }
  } finally {
    try {
      await pool.query('DELETE FROM payflow."user" WHERE email = $1', [email]);
    } finally {
      await pool.end();
    }
  }
});

const frontendUrl = process.env.TEST_FRONTEND_URL;

test("frontend protects the workspace and persists organization selection through the auth proxy",
  { skip: !frontendUrl }, async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const suffix = randomUUID();
    const email = `workspace-${suffix}@example.test`;
    const slugs = [`first-${suffix}`, `second-${suffix}`];

    const workspace = (cookie) => fetch(new URL("/workspace", frontendUrl), {
      redirect: "manual",
      headers: cookie ? { Cookie: cookie } : {},
    });
    const proxy = (action, body, cookie) => fetch(new URL(`/api/auth/${action}`, frontendUrl), {
      method: "POST",
      headers: { Origin: frontendUrl, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

    try {
      const guest = await workspace();
      assert.equal(guest.status, 307);
      assert.equal(guest.headers.get("location"), "/sign-in");
      const guestApprovals = await fetch(new URL("/workspace/approvals", frontendUrl), { redirect: "manual" });
      assert.equal(guestApprovals.status, 307);
      assert.equal(guestApprovals.headers.get("location"), "/sign-in");
      const registration = await proxy("sign-up/email", {
        name: "Synthetic Workspace User", email, password: `Test-${suffix}`,
      });
      assert.equal(registration.status, 200, await registration.clone().text());
      const cookie = sessionCookie(registration);
      const signInPage = (path, session) => fetch(new URL(path, frontendUrl), {
        redirect: "manual",
        headers: session ? { Cookie: session } : {},
      });
      assert.equal((await signInPage("/sign-in")).status, 200);
      assert.equal((await signInPage("/sign-in", "payflow.session_token=invalid")).status, 200);
      const signedIn = await signInPage("/sign-in", cookie);
      assert.equal(signedIn.status, 307);
      assert.equal(signedIn.headers.get("location"), "/workspace");
      const invitation = await signInPage(`/sign-in?invitation=${suffix}`, cookie);
      assert.equal(invitation.status, 307);
      assert.equal(invitation.headers.get("location"), `/invite/${suffix}`);
      const favicon = await fetch(new URL("/favicon.ico", frontendUrl));
      assert.equal(favicon.status, 200);
      assert.match(favicon.headers.get("content-type"), /^image\//);
      const modulePage = (slug) => fetch(new URL(`/workspace/${slug}`, frontendUrl), { headers: { Cookie: cookie } });
      assert.match(await (await modulePage("payments")).text(), /Select an organization to view payments/);
      const organizations = [];
      for (const slug of slugs) {
        const creation = await proxy("organization/create", { name: slug, slug }, cookie);
        assert.equal(creation.status, 200, await creation.clone().text());
        organizations.push(await creation.json());
      }
      const selection = await proxy("organization/set-active", { organizationId: organizations[0].id }, cookie);
      assert.equal(selection.status, 200, await selection.clone().text());
      const authenticated = await workspace(cookie);
      assert.equal(authenticated.status, 200);
      const html = await authenticated.text();
      assert.ok(html.includes(slugs[1]));
      assert.ok(html.includes("Invite a member"));
      assert.match(html, />Administration<\/h2>/);
      for (const slug of ["action-center", "payments", "reconciliation", "ai-collection", "risk-intelligence",
        "workflows", "approvals", "cash-flow", "disputes", "reports", "team-management", "audit-logs", "settings"]) {
        assert.ok(html.includes(`href="/workspace/${slug}"`), `Missing navigation link for ${slug}`);
        const module = await modulePage(slug);
        assert.equal(module.status, 200, `Could not open ${slug}`);
        const readyModules = { "action-center": /Task queue/, payments: /Payment directory/, reconciliation: /Bank transactions/,
          "risk-intelligence": /Customer risk directory/, "ai-collection": /Collection Queue/, workflows: /Organization workflows/,
          approvals: /Approval Center/, "cash-flow": /Cash projection/, disputes: /Dispute register/,
          reports: /Reports &amp; analytics/, "team-management": /Organization members/,
          "audit-logs": /Audit Logs &amp; Activity/, settings: /Organization Settings/ };
        const expected = readyModules[slug] ?? /under development/;
        assert.match(await module.text(), expected);
      }
      assert.equal((await modulePage("unknown-module")).status, 404);
      assert.ok(html.includes(`selected="" value="${organizations[0].id}"`) ||
        html.includes(`value="${organizations[0].id}" selected=""`));

      await pool.query('UPDATE payflow.member SET role = $1 WHERE "organizationId" = $2', ["viewer", organizations[0].id]);
      const viewer = await workspace(cookie);
      assert.equal(viewer.status, 200);
      const viewerHtml = await viewer.text();
      assert.doesNotMatch(viewerHtml, />Administration<\/h2>/);
      assert.doesNotMatch(viewerHtml, /href="\/workspace\/(team-management|audit-logs|settings)"/);
      assert.match(viewerHtml, /href="\/workspace\/reports"/);

      assert.equal((await proxy("sign-out", {}, cookie)).status, 200);
      assert.equal((await workspace(cookie)).status, 307);
    } finally {
      try {
        await pool.query("DELETE FROM payflow.audit_events WHERE organization_id IN (SELECT id FROM payflow.organizations WHERE slug = ANY($1))", [slugs]);
        await pool.query("DELETE FROM payflow.organizations WHERE slug = ANY($1)", [slugs]);
        await pool.query('DELETE FROM payflow."user" WHERE email = $1', [email]);
      } finally {
        await pool.end();
      }
    }
  });

test("organization membership limits reads, writes, and invitation acceptance", async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const slug = `tenant-${randomUUID()}`;
  const emails = ["owner", "member", "outsider"].map((role) => `${role}-${slug}@example.test`);

  try {
    const cookies = [];
    for (const email of emails) {
      const response = await request("sign-up/email", {
        body: { name: "Synthetic Finance User", email, password: `Test-${randomUUID()}` },
      });
      assert.equal(response.status, 200);
      cookies.push(sessionCookie(response));
    }
    const [owner, member, outsider] = cookies;
    const organizationRequest = (path, cookie, body) =>
      request(`organization/${path}`, { cookie, body });

    const creation = await organizationRequest("create", owner, { name: "Test MSME", slug });
    assert.equal(creation.status, 200, await creation.clone().text());
    const { id: organizationId } = await creation.json();
    assert.match(organizationId, /^[0-9a-f-]{36}$/);
    const detailsPath = `get-full-organization?organizationId=${organizationId}`;
    assert.equal((await organizationRequest(detailsPath, owner)).status, 200);
    assert.equal((await organizationRequest(detailsPath, outsider)).status, 403);
    assert.deepEqual(await (await organizationRequest("list", outsider)).json(), []);
    assert.equal((await organizationRequest("set-active", outsider, { organizationId })).status, 403);

    const update = { organizationId, data: { name: "Updated MSME" } };
    const deniedUpdate = await organizationRequest("update", outsider, update);
    assert.equal(deniedUpdate.status, 400);
    assert.equal((await deniedUpdate.json()).code, "USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION");
    assert.equal((await organizationRequest("update", owner, update)).status, 200);

    const invitation = await organizationRequest("invite-member", owner, {
      organizationId, email: emails[1], role: "member",
    });
    assert.equal(invitation.status, 200, await invitation.clone().text());
    const { id: invitationId } = await invitation.json();
    assert.equal((await organizationRequest("accept-invitation", outsider, { invitationId })).status, 403);
    assert.equal((await organizationRequest("accept-invitation", member, { invitationId })).status, 403);
    const inviteLink = await emailLink(emails[1], "Your PayFlow AI organization invitation");
    assert.equal(inviteLink.pathname, `/invite/${invitationId}`);
    if (frontendUrl) {
      assert.equal(inviteLink.origin, frontendUrl);
      const guest = await fetch(inviteLink, { redirect: "manual" });
      assert.equal(guest.status, 307);
      assert.equal(guest.headers.get("location"), `/sign-in?invitation=${invitationId}`);
      const unverified = await fetch(inviteLink, { headers: { Cookie: member } });
      assert.match(await unverified.text(), /Verify the invited email address/);
    }
    const verificationLink = await emailLink(emails[1], "Verify your PayFlow AI email");
    assert.equal(verificationLink.pathname, "/api/auth/verify-email");
    if (frontendUrl) assert.equal(verificationLink.origin, frontendUrl);
    const verificationUrl = frontendUrl
      ? verificationLink : new URL(verificationLink.pathname + verificationLink.search, baseUrl);
    const verification = await fetch(verificationUrl, { headers: { Cookie: member }, redirect: "manual" });
    assert.equal(verification.status, 302, await verification.clone().text());
    if (frontendUrl) {
      const verified = await fetch(inviteLink, { headers: { Cookie: member } });
      assert.match(await verified.text(), /Accept invitation/);
    }
    const acceptance = frontendUrl
      ? await fetch(new URL("/api/auth/organization/accept-invitation", frontendUrl), {
        method: "POST",
        headers: { Origin: frontendUrl, Cookie: member, "Content-Type": "application/json" },
        body: JSON.stringify({ invitationId }),
      })
      : await organizationRequest("accept-invitation", member, { invitationId });
    assert.equal(acceptance.status, 200, await acceptance.clone().text());
    assert.equal((await organizationRequest(detailsPath, member)).status, 200);
    assert.equal((await organizationRequest("set-active", member, { organizationId })).status, 200);
    const dataPath = `/api/v1/orgs/${organizationId}`;
    const tenantGet = (path, cookie, root = baseUrl) => fetch(new URL(path, root), { headers: { Cookie: cookie } });
    assert.equal((await tenantGet(`${dataPath}/analytics/overdue-count`, member)).status, 200);
    assert.equal((await tenantGet(`${dataPath}/analytics/overdue-count`, outsider)).status, 403);
    assert.equal((await tenantGet(`${dataPath}/reminder-drafts/pending-count`, member)).status, 403);
    assert.equal((await tenantGet(`${dataPath}/reminder-drafts/pending-count`, outsider)).status, 403);
    if (frontendUrl) {
      const restricted = await tenantGet("/workspace/approvals", member, frontendUrl);
      const html = await restricted.text();
      assert.match(html, /This module is available to organization owners and admins/);
      assert.doesNotMatch(html, /Pending reminder approvals/);
    }
    assert.equal((await organizationRequest("update", member, update)).status, 403);
    assert.equal((await organizationRequest("invite-member", member, {
      organizationId, email: emails[2], role: "member",
    })).status, 403);
  } finally {
    try {
      await pool.query("DELETE FROM payflow.audit_events WHERE organization_id IN (SELECT id FROM payflow.organizations WHERE slug=$1)", [slug]);
      await pool.query("DELETE FROM payflow.organizations WHERE slug = $1", [slug]);
      await pool.query('DELETE FROM payflow."user" WHERE email = ANY($1)', [emails]);
    } finally {
      await pool.end();
    }
  }
});
