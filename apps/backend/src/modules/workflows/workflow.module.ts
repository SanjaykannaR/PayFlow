import type { IncomingMessage } from "node:http";
import { BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, Module, Param, Post, Query, Req,
  type DynamicModule } from "@nestjs/common";
import { ApiBody, ApiHeader, ApiQuery, ApiTags } from "@nestjs/swagger";
import { workflowStatuses } from "@payflow/db/schema";
import { CollectionsService } from "../collections/collections.service.js";
import type { Identity } from "../identity/tenant-access.js";
import { identifier, object, pagination, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, idSchema } from "../receivables/openapi.js";
import { WorkflowEngine } from "./workflow-engine.js";
import { definitionInput, syntheticFacts } from "./workflow-rules.js";
import { WorkflowService } from "./workflow-service.js";

function versionNumber(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 2_147_483_646) {
    throw new BadRequestException("Enter a valid workflow version");
  }
  return value;
}
const node = { type: "object", required: ["kind", "config"], properties: {
  kind: { type: "string" }, config: { type: "object", additionalProperties: true },
} };
const definitionSchema = { type: "object", required: ["name", "trigger", "conditions", "steps"], properties: {
  name: { type: "string", maxLength: 120 }, trigger: node, conditions: { type: "array", maxItems: 12, items: node },
  steps: { type: "array", minItems: 1, maxItems: 16, items: node },
} };
const versionSchema = { type: "integer", minimum: 1 };

@ApiTags("Workflow Automation")
@ApiTenantAccess()
@Controller("orgs/:orgId/workflows")
class WorkflowController {
  constructor(private readonly service: WorkflowService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "after", required: false, schema: idSchema })
  list(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query("limit") limit: unknown, @Query("after") after: unknown) {
    return this.service.list(req.headers, org, pagination(limit, after));
  }

  @Get("catalog")
  @Header("Cache-Control", "private, no-store")
  catalog(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string) {
    return this.service.catalog(req.headers, org);
  }

  @Post()
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: idSchema })
  @ApiBody({ schema: definitionSchema })
  create(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    return this.service.create(req.headers, org, identifier(key, "Idempotency-Key"), definitionInput(raw));
  }

  @Post("preview")
  @HttpCode(200)
  @ApiBody({ schema: { type: "object", required: ["definition", "facts"], properties: {
    definition: definitionSchema, facts: { type: "object", additionalProperties: true },
  } } })
  preview(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() raw: unknown) {
    const data = object(raw, ["definition", "facts"]);
    return this.service.preview(req.headers, org, definitionInput(data.definition), syntheticFacts(data.facts));
  }

  @Get(":id")
  @Header("Cache-Control", "private, no-store")
  get(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string) {
    return this.service.get(req.headers, org, id);
  }

  @Post(":id/edit")
  @HttpCode(200)
  @ApiBody({ schema: { type: "object", required: ["version", "definition"], properties: {
    version: { type: "integer" }, definition: definitionSchema,
  } } })
  edit(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string, @Body() raw: unknown) {
    const data = object(raw, ["version", "definition"]);
    return this.service.edit(req.headers, org, id, versionNumber(data.version), definitionInput(data.definition));
  }

  @Post(":id/duplicate")
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: idSchema })
  @ApiBody({ schema: { type: "object", required: ["version"], properties: { version: versionSchema } } })
  duplicate(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string,
    @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    return this.service.duplicate(req.headers, org, id, versionNumber(object(raw, ["version"]).version), identifier(key, "Idempotency-Key"));
  }

  @Post(":id/activation")
  @HttpCode(200)
  @ApiBody({ schema: { type: "object", required: ["version", "active"], properties: {
    version: versionSchema, active: { type: "boolean" },
  } } })
  activation(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string, @Body() raw: unknown) {
    const { version, active } = object(raw, ["version", "active"]);
    if (typeof active !== "boolean") throw new BadRequestException("Choose an activation state");
    return this.service.activation(req.headers, org, id, versionNumber(version), active);
  }

  @Get(":id/versions")
  @Header("Cache-Control", "private, no-store")
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "before", required: false, schema: versionSchema })
  versions(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string,
    @Query("limit") limit: unknown, @Query("before") before: unknown) {
    return this.service.versions(req.headers, org, id, pagination(limit, undefined).limit,
      before === undefined ? undefined : versionNumber(Number(before)));
  }

  @Get(":id/executions")
  @Header("Cache-Control", "private, no-store")
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "after", required: false, schema: idSchema })
  @ApiQuery({ name: "status", required: false, enum: workflowStatuses.slice() })
  executions(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string,
    @Query("limit") limit: unknown, @Query("after") after: unknown, @Query("status") status: unknown) {
    return this.service.executions(req.headers, org, id, pagination(limit, after), status);
  }

  @Get(":id/executions/:execution")
  @Header("Cache-Control", "private, no-store")
  execution(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string,
    @Param("execution", uuidPipe) execution: string) {
    return this.service.execution(req.headers, org, id, execution);
  }

  @Post(":id/executions/:execution/cancel")
  @HttpCode(200)
  cancel(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string,
    @Param("execution", uuidPipe) execution: string, @Body() body: unknown) {
    object(body, []);
    return this.service.cancel(req.headers, org, id, execution);
  }
}

@Module({ controllers: [WorkflowController] })
export class WorkflowModule {
  static register(identity: Identity): DynamicModule {
    return { module: WorkflowModule, providers: [
      { provide: WorkflowService, useValue: new WorkflowService(identity) },
      { provide: WorkflowEngine, useValue: new WorkflowEngine(identity, new CollectionsService(identity)) },
    ] };
  }
}
