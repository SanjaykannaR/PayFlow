import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { toNodeHandler } from "better-auth/node";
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

const identity = createIdentity();
const { auth, pool } = identity;

@Module({
  imports: [CustomersModule.register(identity), InvoicesModule.register(identity), PaymentsModule.register(identity), ReconciliationModule.register(identity),
    DisputesModule.register(identity), AnalyticsModule.register(identity), CollectionsModule.register(identity), RiskModule.register(identity),
    ApprovalModule.register(identity), ActionModule.register(identity), WorkflowModule.register(identity), CashModule.register(identity)],
  controllers: [HealthController],
  providers: [{
    provide: "IDENTITY_DATABASE_LIFECYCLE",
    useValue: { onApplicationShutdown: () => pool.end() },
  }],
})
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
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

  await app.listen(Number(process.env.API_PORT ?? 3001), "127.0.0.1");
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
