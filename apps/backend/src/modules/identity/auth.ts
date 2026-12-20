import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { organization } from "better-auth/plugins";
import { ownerAc, adminAc, memberAc } from "better-auth/plugins/organization/access";
import { roles } from "@payflow/db/permissions";
import { Pool } from "pg";
import { createIdentityMailer } from "./mail.js";

function validateOrganization(data: { name?: string; slug?: string }) {
  if (data.name !== undefined) {
    data.name = data.name.trim();
    if (!data.name || data.name.length > 160) {
      throw new APIError("BAD_REQUEST", { message: "Enter a name of 1 to 160 characters" });
    }
  }
  if (data.slug !== undefined && (data.slug.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.slug))) {
    throw new APIError("BAD_REQUEST", { message: "Enter a valid organization slug" });
  }
  return data;
}

export function createIdentity() {
  const { DATABASE_URL, BETTER_AUTH_SECRET, BETTER_AUTH_URL } = process.env;
  if (!DATABASE_URL || !BETTER_AUTH_SECRET || !BETTER_AUTH_URL) {
    throw new Error("Set DATABASE_URL, BETTER_AUTH_SECRET, and BETTER_AUTH_URL");
  }

  if (BETTER_AUTH_SECRET.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must be at least 32 characters");
  }

  const origin = new URL(BETTER_AUTH_URL).origin;
  const frontendOrigin = new URL(process.env.FRONTEND_ORIGIN ?? "http://localhost:3000").origin;
  const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const googleEnabled = Boolean(googleClientId && googleClientSecret);
  const disableSignUp = process.env.PAYFLOW_DISABLE_SIGNUP === "1";
  const sendMail = createIdentityMailer();
  const pool = new Pool({ connectionString: DATABASE_URL, options: "-c search_path=payflow" });
  const auth = betterAuth({
    appName: "PayFlow AI",
    baseURL: origin,
    trustedOrigins: [frontendOrigin],
    secret: BETTER_AUTH_SECRET,
    database: pool,
    emailAndPassword: { enabled: true, minPasswordLength: 12, disableSignUp },
    socialProviders: googleClientId && googleClientSecret ? {
      google: { clientId: googleClientId, clientSecret: googleClientSecret, disableSignUp, includeGrantedScopes: false,
        redirectURI: new URL("/api/auth/callback/google", frontendOrigin).href },
    } : {},
    account: {
      encryptOAuthTokens: true,
      accountLinking: { disableImplicitLinking: true, allowDifferentEmails: false },
    },
    databaseHooks: {
      session: {
        create: { after: async (session) => {
          const {rows:memberships}=await pool.query('select "organizationId" from payflow.member where "userId"=$1 and suspended=false',[session.userId]);
          for(const membership of memberships) await pool.query("insert into payflow.audit_events(organization_id,actor_id,resource_id,action,metadata) values($1,$2,$1,'auth.session_started','{}'::jsonb)",[membership.organizationId,session.userId]);
        } },
        delete: { after: async (session) => {
          const {rows:memberships}=await pool.query('select "organizationId" from payflow.member where "userId"=$1 and suspended=false',[session.userId]);
          for(const membership of memberships) await pool.query("insert into payflow.audit_events(organization_id,actor_id,resource_id,action,metadata) values($1,$2,$1,'auth.session_ended','{}'::jsonb)",[membership.organizationId,session.userId]);
        } },
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      async sendVerificationEmail({ user, url }) {
        const verification = new URL("/api/auth/verify-email", frontendOrigin);
        verification.search = new URL(url).search;
        verification.searchParams.set("callbackURL", "/workspace");
        await sendMail(user.email, "Verify your PayFlow AI email", `Verify your email address by opening this link:\n\n${verification}`);
      },
    },
    advanced: { cookiePrefix: "payflow", database: { generateId: () => randomUUID() } },
    plugins: [organization({
      allowUserToCreateOrganization: process.env.PAYFLOW_DISABLE_SIGNUP !== "1",
      roles: { owner: ownerAc, admin: adminAc, member: memberAc, finance_manager: memberAc,
        accountant: memberAc, collection_executive: memberAc, viewer: memberAc },
      disableOrganizationDeletion: true,
      requireEmailVerificationOnInvitation: true,
      invitationExpiresIn: 48 * 60 * 60,
      async sendInvitationEmail({ id, email, organization }) {
        const invitation = new URL(`/invite/${encodeURIComponent(id)}`, frontendOrigin);
        await sendMail(email, "Your PayFlow AI organization invitation",
          `You have been invited to join ${organization.name}. Open the invitation within 48 hours:\n\n${invitation}`);
      },
      schema: {
        organization: { modelName: "organizations", fields: { createdAt: "created_at" } },
      },
      organizationHooks: {
        beforeAcceptInvitation: async ({ invitation }) => {
          const {rows:[inviter]}=await pool.query('select role,suspended from payflow.member where "organizationId"=$1 and "userId"=$2',[invitation.organizationId,invitation.inviterId]);
          if(!inviter || inviter.suspended || !inviter.role.split(",").some((r:string)=>r==="owner"||r==="admin")) {
            throw new APIError("FORBIDDEN",{message:"Invitation issuer is no longer authorized"});
          }
        },
        beforeCreateInvitation: async ({ invitation }) => {
          if (![...roles, "member"].includes(invitation.role as "member")) throw new APIError("BAD_REQUEST", { message: "Invalid organization role" });
          const { rows: [actor] } = await pool.query('select role,suspended from payflow.member where "organizationId"=$1 and "userId"=$2',
            [invitation.organizationId, invitation.inviterId]);
          if (!actor || actor.suspended || !actor.role.split(",").some((r: string) => r === "owner" || r === "admin")) {
            throw new APIError("FORBIDDEN", { message: "Active team administrator required" });
          }
          if (invitation.role === "owner" && !actor.role.split(",").includes("owner")) throw new APIError("FORBIDDEN", { message: "Only owners can appoint owners" });
        },
        afterCreateInvitation: async ({ invitation }) => {
          await pool.query("insert into payflow.audit_events(organization_id,actor_id,resource_id,action,metadata) values($1,$2,$3,'team.invited',$4)",
            [invitation.organizationId, invitation.inviterId, invitation.id, JSON.stringify({role:invitation.role})]);
        },
        afterAcceptInvitation: async ({ invitation, user }) => {
          await pool.query("insert into payflow.audit_events(organization_id,actor_id,resource_id,action,metadata) values($1,$2,$3,'team.invitation_accepted',$4)",
            [invitation.organizationId,user.id,invitation.id,JSON.stringify({role:invitation.role})]);
        },
        afterUpdateOrganization: async ({ organization, user }) => {
          if (!organization) return;
          await pool.query("insert into payflow.audit_events(organization_id,actor_id,resource_id,action,metadata) values($1,$2,$1,'organization.updated',$3)",
            [organization.id,user.id,JSON.stringify({name:organization.name,slug:organization.slug})]);
        },
        beforeCreateOrganization: async ({ organization }) => ({ data: validateOrganization(organization) }),
        beforeUpdateOrganization: async ({ organization, member }) => {
          const {rows:[membership]}=await pool.query("select suspended from payflow.member where id=$1",[member.id]);
          if(!membership || membership.suspended) throw new APIError("FORBIDDEN", {message:"Active membership required"});
          return { data: validateOrganization(organization) };
        },
      },
    })],
  });

  return { auth, pool, googleEnabled, trustedOrigins: [origin, frontendOrigin] };
}
