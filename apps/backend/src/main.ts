import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { toNodeHandler } from "better-auth/node";
import { fromNodeHeaders } from "better-auth/node";
import { HealthController } from "./modules/health.controller.js";
import { createIdentity } from "./modules/identity/auth.js";
import { CustomersModule } from "./modules/customers/customers.module.js";
import { InvoicesModule } from "./modules/invoices/invoices.module.js";
import { PaymentsModule } from "./modules/payments/payments.module.js";
import { ReconciliationModule } from "./modules/reconciliation/reconciliation.module.js";
import { DisputesModule } from "./modules/disputes/disputes.module.js";
import { AnalyticsModule } from "./modules/analytics/analytics.module.js";
import { CollectionsModule } from "./modules/collections/collections.module.js";
import { RiskModule } from "./modules/risk/risk.module.js";
import { ApprovalModule } from "./modules/approvals/approval.module.js";
import { ActionModule } from "./modules/action-center/action.module.js";
import { WorkflowModule } from "./modules/workflows/workflow.module.js";
import { CashModule } from "./modules/cash-flow/cash.module.js";
import { TeamModule } from "./modules/identity/team.module.js";
import { permissionContext, routeCapability } from "./modules/identity/permission-context.js";
import { auditContext } from "./modules/identity/request-context.js";
import { AuditModule } from "./modules/audit/audit.module.js";
import { SettingsModule } from "./modules/settings/settings.module.js";

const identity = createIdentity();
const { auth, pool } = identity;

@Module({
  imports: [CustomersModule.register(identity), InvoicesModule.register(identity), PaymentsModule.register(identity), ReconciliationModule.register(identity),
    DisputesModule.register(identity), AnalyticsModule.register(identity), CollectionsModule.register(identity), RiskModule.register(identity),
    ApprovalModule.register(identity), ActionModule.register(identity), WorkflowModule.register(identity), CashModule.register(identity), TeamModule.register(identity), AuditModule.register(identity), SettingsModule.register(identity)],
  controllers: [HealthController],
  providers: [{
    provide: "IDENTITY_DATABASE_LIFECYCLE",
    useValue: { onApplicationShutdown: () => pool.end() },
  }],
})
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.use("/api/auth/organization", (req: { path: string }, res: { status(code: number): { json(value: unknown): void } }, next: () => void) => {
    if (["/update-member-role","/remove-member","/add-member","/leave-organization","/cancel-invitation"].includes(decodeURIComponent(req.path).toLowerCase())) {
      res.status(403).json({ message: "Use the organization Team Management API" });
      return;
    }
    next();
  });
  app.use("/api/auth/organization", async (req: { method: string; path: string; originalUrl: string; headers: import("node:http").IncomingHttpHeaders },
    res: { status(code:number):{json(value:unknown):void} }, next:(error?:unknown)=>void) => {
    if (req.method !== "GET" || !["/list-members","/get-full-organization","/get-active-member-role","/list-invitations"].includes(decodeURIComponent(req.path).toLowerCase())) return next();
    try {
      const session=await auth.api.getSession({headers:fromNodeHeaders(req.headers)});
      if (!session) return next();
      const query=new URL(req.originalUrl,"http://localhost").searchParams;
      const org=query.get("organizationId")??session.session.activeOrganizationId;
      const slug=query.get("organizationSlug");
      const {rows:[membership]}=await pool.query('select m.suspended from payflow.member m join payflow.organizations o on o.id=m."organizationId" where m."userId"=$1 and (($2::text is not null and o.slug=$2) or ($2::text is null and o.id::text=$3))',[session.user.id,slug,org]);
      if(membership?.suspended){res.status(403).json({message:"Active organization membership required"});return;}
      next();
    } catch(error){next(error);}
  });
  app.use((request: { originalUrl: string; method: string }, _response: unknown, next: () => void) => {
    const path = request.originalUrl.split("?")[0];
    const match = /^\/api\/v1\/orgs\/([^/]+)/i.exec(path);
    if (!match) return next();
    const headers=(request as typeof request & {headers?:import("node:http").IncomingHttpHeaders}).headers??{};
    const candidate=headers["x-correlation-id"];
    const correlationId=typeof candidate==="string"&&/^[a-zA-Z0-9._:-]{1,128}$/.test(candidate)?candidate:undefined;
    const audit={correlationId,metadata:{method:request.method,path:decodeURIComponent(path).slice(0,500),
      userAgent:typeof headers["user-agent"]==="string"?headers["user-agent"].slice(0,300):undefined,
      clientAddress:typeof headers["x-forwarded-for"]==="string"?headers["x-forwarded-for"].split(",")[0].trim().slice(0,64):undefined}};
    auditContext.run(audit,()=>permissionContext.run({ org: decodeURIComponent(match[1]).toLowerCase(), capability: routeCapability(decodeURIComponent(path)) }, next));
  });
  app.getHttpAdapter().getInstance().get("/api/auth/providers", (_request: unknown, response: { json(value: unknown): void }) => {
    response.json({ google: identity.googleEnabled });
  });
  app.getHttpAdapter().getInstance().all("/api/auth/*path", toNodeHandler(auth));
  app.enableShutdownHooks();
  app.setGlobalPrefix("api/v1");

  const contract = new DocumentBuilder()
    .setTitle("PayFlow AI API")
    .setVersion("1.0")
    .addCookieAuth("payflow.session_token")
    .build();
  SwaggerModule.setup("api/v1/docs", app, () =>
    SwaggerModule.createDocument(app, contract),
  );

  await app.listen(Number(process.env.PORT ?? process.env.API_PORT ?? 3001), process.env.API_HOST ?? "127.0.0.1");
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
