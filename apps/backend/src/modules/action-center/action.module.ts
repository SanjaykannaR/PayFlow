import type { IncomingMessage } from "node:http";
import { Body, Controller, Get, Header, Headers, HttpCode, Module, Param, Post, Query, Req, type DynamicModule } from "@nestjs/common";
import { ApiBody, ApiHeader, ApiQuery, ApiTags } from "@nestjs/swagger";
import { actionCategories, actionPriorities, actionStatuses } from "@payflow/db/schema";
import type { Identity } from "../identity/tenant-access.js";
import { identifier, object, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, idSchema } from "../receivables/openapi.js";
import { actionChange, actionFilters, cashPlanInput } from "./action-policy.js";
import { ActionProjector } from "./action-projector.js";
import { ActionRecommendation } from "./action-recommendation.js";
import { ActionService } from "./action-service.js";

@ApiTags("Action Center")
@ApiTenantAccess()
@Controller("orgs/:orgId/action-center")
class ActionController {
  constructor(private readonly service: ActionService, private readonly recommendation: ActionRecommendation) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  @ApiQuery({ name: "status", required: false, enum: ["active", "all", ...actionStatuses] })
  @ApiQuery({ name: "priority", required: false, enum: actionPriorities.slice() })
  @ApiQuery({ name: "category", required: false, enum: actionCategories.slice() })
  @ApiQuery({ name: "assignee", required: false, type: String })
  @ApiQuery({ name: "due", required: false, enum: ["overdue", "today", "week"] })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "after", required: false, type: String })
  list(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query() query: Record<string, unknown>) {
    return this.service.list(req.headers, org, actionFilters(query));
  }

  @Get("open-count")
  @Header("Cache-Control", "private, no-store")
  count(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string) {
    return this.service.count(req.headers, org);
  }

  @Get("tasks/:taskId")
  @Header("Cache-Control", "private, no-store")
  detail(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("taskId", uuidPipe) id: string) {
    return this.service.get(req.headers, org, id);
  }

  @Post("tasks/:taskId/actions")
  @HttpCode(200)
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: idSchema })
  @ApiBody({ schema: { type: "object", required: ["kind", "version"], properties: {
    kind: { type: "string", enum: ["assign", "start", "complete", "snooze", "dismiss"] },
    version: { type: "integer", minimum: 1 }, assignee: { type: "string" },
    until: { type: "string", format: "date" }, reason: { type: "string", maxLength: 500 },
  } } })
  change(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("taskId", uuidPipe) id: string,
    @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    return this.service.change(req.headers, org, id, identifier(key, "Idempotency-Key"), actionChange(raw));
  }

  @Post("tasks/:taskId/recommendation")
  @HttpCode(200)
  recommend(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("taskId", uuidPipe) id: string) {
    return this.recommendation.generate(req.headers, org, id);
  }

  @Get("notifications")
  @Header("Cache-Control", "private, no-store")
  notifications(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string) {
    return this.service.notifications(req.headers, org);
  }

  @Post("notifications/read")
  @HttpCode(200)
  @ApiBody({ schema: { type: "object", required: ["id"], properties: { id: idSchema } } })
  notifyRead(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() raw: unknown) {
    return this.service.readNotification(req.headers, org, identifier(object(raw, ["id"]).id, "Notification ID"));
  }

  @Get("cash-plan")
  @Header("Cache-Control", "private, no-store")
  cash(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string) {
    return this.service.cash(req.headers, org);
  }

  @Post("cash-plan")
  @HttpCode(200)
  @ApiBody({ schema: { type: "object", required: ["cashPaise", "outflowsPaise"], properties: {
    cashPaise: { type: "string", pattern: "^(0|[1-9][0-9]{0,14})$" },
    outflowsPaise: { type: "string", pattern: "^(0|[1-9][0-9]{0,14})$" },
  } } })
  saveCash(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() raw: unknown) {
    return this.service.saveCash(req.headers, org, cashPlanInput(raw));
  }
}

@Module({ controllers: [ActionController] })
export class ActionModule {
  static register(identity: Identity): DynamicModule {
    return { module: ActionModule, providers: [
      { provide: ActionService, useValue: new ActionService(identity) },
      { provide: ActionRecommendation, useValue: new ActionRecommendation(identity) },
      { provide: ActionProjector, useValue: new ActionProjector(identity) },
    ] };
  }
}
