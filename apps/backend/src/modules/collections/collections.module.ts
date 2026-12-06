import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, HttpCode, HttpException,
  Module, Post, Res, type DynamicModule } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { object } from "../receivables/input.js";
import { CollectionRunsController } from "./collection-runs.controller.js";
import { CollectionsService } from "./collections.service.js";
import { managedTools } from "./collection-policy.js";
import { CollectionScheduler } from "./collection-scheduler.js";
import { CollectionWorkspaceController } from "./collection-workspace.js";
import { DeliveryController } from "./delivery.controller.js";
import { DeliveryQueue } from "./delivery.queue.js";
import { DeliveryService } from "./delivery.service.js";
import { RemindersController } from "./reminders.controller.js";
import { RemindersService } from "./reminders.service.js";

const protocolVersion = "2025-06-18";
const legacyTools = [
  { name: "get_receivables_context", description: "Read the invoice assigned to this run",
    inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "save_reminder_draft", description: "Save a plain-text reminder for human review",
    inputSchema: { type: "object", properties: {
      subject: { type: "string", minLength: 1, maxLength: 200 },
      body: { type: "string", minLength: 1, maxLength: 4000 },
    }, required: ["subject", "body"], additionalProperties: false } },
];
const emptySchema = { type: "object", properties: {}, additionalProperties: false };
const managedSchemas = managedTools.map((name) => ({
  name, description: name === "create_approval_request" ? "Request human review for the assigned invoice; this does not approve or send"
    : name.replaceAll("_", " ") + " for the assigned invoice and customer",
  inputSchema: name === "create_reminder_draft" ? { type: "object", properties: {
    tone: { type: "string", enum: ["friendly", "polite", "firm", "formal"] },
    variant: { type: "string", enum: ["standard", "documents"] },
    followUpDays: { type: "integer", minimum: 1, maximum: 14 },
  }, required: ["tone", "variant", "followUpDays"], additionalProperties: false } : emptySchema,
}));

@ApiExcludeController()
@Controller("internal/collections/mcp")
class CollectionsMcpController {
  constructor(private readonly collections: CollectionsService) {}

  @Get()
  stream() {
    throw new HttpException("Streaming is unavailable", 405);
  }

  @Post()
  @HttpCode(200)
  async request(@Body() raw: unknown, @Headers("authorization") authorization: string | undefined,
    @Headers("origin") origin: string | undefined, @Headers("mcp-protocol-version") version: string | undefined,
    @Res({ passthrough: true }) response: { status(code: number): unknown }) {
    if (origin !== undefined) throw new ForbiddenException("Browser origins are forbidden");
    if (version !== undefined && version !== protocolVersion) throw new BadRequestException("Unsupported MCP version");

    const { jsonrpc, id, method, params } = object(raw, ["jsonrpc", "id", "method", "params"]);
    if (jsonrpc !== "2.0" || typeof method !== "string" ||
      (id !== undefined && typeof id !== "string" && typeof id !== "number")) {
      throw new BadRequestException("Invalid JSON-RPC message");
    }
    if (id === undefined) {
      if (!method.startsWith("notifications/")) throw new BadRequestException("Request ID required");
      await this.collections.withRun(authorization, async () => undefined);
      response.status(202);
      return;
    }

    const result = (value: unknown) => ({ jsonrpc: "2.0", id, result: value });
    if (method === "tools/call") {
      const { name, arguments: args } = object(params, ["name", "arguments", "_meta"]);
      if (typeof name !== "string") throw new BadRequestException("Tool name required");
      try {
        const value = await this.collections.call(authorization, name, args ?? {});
        return result({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value });
      } catch (error) {
        if (!(error instanceof HttpException) || ![400, 409].includes(error.getStatus())) throw error;
        return result({ isError: true, content: [{ type: "text", text: error.message }] });
      }
    }

    return this.collections.withRun(authorization, async (_tx, run) => {
      switch (method) {
        case "initialize": return result({ protocolVersion, capabilities: { tools: {} },
          serverInfo: { name: "payflow-collections", version: "0.1.0" } });
        case "tools/list": return result({ tools: run.source === "legacy" ? legacyTools : managedSchemas });
        case "ping": return result({});
        default: return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
      }
    });
  }
}

@Module({ controllers: [CollectionRunsController, CollectionsMcpController, RemindersController, DeliveryController, CollectionWorkspaceController] })
export class CollectionsModule {
  static register(identity: Identity): DynamicModule {
    const deliveries = new DeliveryService(identity);
    const collections = new CollectionsService(identity);
    return { module: CollectionsModule,
      providers: [{ provide: CollectionsService, useValue: collections },
        { provide: TenantAccess, useValue: new TenantAccess(identity) },
        { provide: CollectionScheduler, useValue: new CollectionScheduler(identity, collections) },
        { provide: DeliveryService, useValue: deliveries }, { provide: DeliveryQueue, useValue: new DeliveryQueue(deliveries) },
        { provide: RemindersService, useValue: new RemindersService(new TenantAccess(identity)) }] };
  }
}
