import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { HealthController } from "./modules/health.controller";

@Module({ controllers: [HealthController] })
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  app.setGlobalPrefix("api/v1");

  const contract = new DocumentBuilder()
    .setTitle("PayFlow AI API")
    .setVersion("1.0")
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
