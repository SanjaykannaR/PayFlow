import type { IncomingMessage } from "node:http";
import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post, Req } from "@nestjs/common";
import { ApiAcceptedResponse, ApiBody, ApiHeader, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { deliveryStatuses } from "@payflow/db/schema";
import { identifier, object, requiredText, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, idSchema, recordSchema, timeSchema } from "../receivables/openapi.js";
import { DeliveryService } from "./delivery.service.js";

const status = { type: "string", enum: [...deliveryStatuses] };

@ApiTags("Collections")
@ApiTenantAccess()
@Controller("orgs/:orgId")
export class DeliveryController {
  constructor(private readonly deliveries: DeliveryService) {}

  @Post("reminder-drafts/:draftId/send")
  @HttpCode(202)
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: idSchema })
  @ApiBody({ schema: recordSchema({ approvalId: idSchema }) })
  @ApiAcceptedResponse({ schema: recordSchema({ deliveryId: idSchema }) })
  submit(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Param("draftId", uuidPipe) draft: string, @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    return this.deliveries.submit(request.headers, org, draft, identifier(object(raw, ["approvalId"]).approvalId, "approvalId"),
      identifier(key, "Idempotency-Key"));
  }

  @Get("reminder-deliveries/:deliveryId")
  @ApiOkResponse({ schema: recordSchema({ deliveryId: idSchema, status, updatedAt: timeSchema,
    messageId: { type: "string", nullable: true } }) })
  get(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("deliveryId", uuidPipe) id: string) {
    return this.deliveries.status(request.headers, org, id);
  }

  @Post("reminder-deliveries/:deliveryId/reconcile")
  @HttpCode(200)
  @ApiBody({ schema: recordSchema({ result: { type: "string", enum: ["delivered", "not_delivered"] },
    evidence: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,120}$" } }) })
  @ApiOkResponse({ schema: recordSchema({ deliveryId: idSchema, status }) })
  reconcile(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Param("deliveryId", uuidPipe) id: string, @Body() raw: unknown) {
    const { result, evidence: rawEvidence } = object(raw, ["result", "evidence"]);
    const evidence = requiredText(rawEvidence, "Provider evidence reference", 120);
    if ((result !== "delivered" && result !== "not_delivered") || !/^[A-Za-z0-9_.-]+$/.test(evidence)) {
      throw new BadRequestException("Provide a reconciliation result and provider evidence reference");
    }
    return this.deliveries.reconcile(request.headers, org, id, result, evidence);
  }
}
