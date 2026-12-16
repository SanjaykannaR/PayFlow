import type { IncomingMessage } from "node:http";
import { BadRequestException, Controller, Get, Inject, Module, Param, Query, Req, Res, type DynamicModule, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import { sql } from "@payflow/db/queries";
import { requireMembership, TenantAccess, type Identity } from "../identity/tenant-access.js";
import { calendarDate, uuidPipe } from "../receivables/input.js";
import { object } from "../receivables/input.js";
import { ApiTenantAccess } from "../receivables/openapi.js";

const categories = ["authentication","customer","invoice","payment","reconciliation","risk","ai_agent","approval","workflow","dispute","team","settings","financial"];
const statuses = ["succeeded","failed","denied","pending"];
const exportLimit = 10000;

function filters(raw: unknown) {
  const input = object(raw, ["from","to","actor","category","status","resource","q","page"]);
  const from = input.from ? calendarDate(input.from,"from") : undefined;
  const to = input.to ? calendarDate(input.to,"to") : undefined;
  if (from && to && from > to) throw new BadRequestException("From date must not be after through date");
  const choice = (key: "category"|"status") => {
    const value = input[key];
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string" || !(key === "category" ? categories : statuses).includes(value)) throw new BadRequestException(`Invalid ${key}`);
    return value;
  };
  const text = (key: "actor"|"resource"|"q", max: number) => {
    const value = input[key];
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string" || value.length > max || value.includes("\0")) throw new BadRequestException(`Invalid ${key}`);
    return value.trim();
  };
  const page = input.page === undefined ? 1 : Number(input.page);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new BadRequestException("Invalid page");
  return { from,to,category:choice("category"),status:choice("status"),actor:text("actor",200),resource:text("resource",200),q:text("q",200),page };
}

function where(org: string, f: ReturnType<typeof filters>) {
  return sql`organization_id=${org}
    AND (${f.from ?? null}::date IS NULL OR created_at >= (${f.from ?? null}::date::timestamp AT TIME ZONE 'UTC'))
    AND (${f.to ?? null}::date IS NULL OR created_at < ((${f.to ?? null}::date + interval '1 day')::timestamp AT TIME ZONE 'UTC'))
    AND (${f.category ?? null}::text IS NULL OR category=${f.category ?? null})
    AND (${f.status ?? null}::text IS NULL OR status=${f.status ?? null})
    AND (${f.actor ?? null}::text IS NULL OR actor_id ILIKE ${f.actor ? `%${f.actor}%` : null} OR EXISTS(
      SELECT 1 FROM payflow."user" actor_user WHERE actor_user.id=actor_id
        AND (actor_user.name ILIKE ${f.actor ? `%${f.actor}%` : null} OR actor_user.email ILIKE ${f.actor ? `%${f.actor}%` : null})))
    AND (${f.resource ?? null}::text IS NULL OR resource_type ILIKE ${f.resource ? `%${f.resource}%` : null} OR resource_id::text=${f.resource ?? null})
    AND (${f.q ?? null}::text IS NULL OR action ILIKE ${f.q ? `%${f.q}%` : null} OR resource_id::text=${f.q ?? null}
      OR actor_id ILIKE ${f.q ? `%${f.q}%` : null} OR EXISTS(SELECT 1 FROM payflow."user" actor_search
        WHERE actor_search.id=actor_id AND (actor_search.name ILIKE ${f.q ? `%${f.q}%` : null} OR actor_search.email ILIKE ${f.q ? `%${f.q}%` : null})))`;
}

function csvCell(value: unknown) {
  let text = value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
  if (/^[=+@\-\t\r\n]/.test(text)) text="'"+text;
  return `"${text.replaceAll('"','""')}"`;
}

class AuditService {
  private access: TenantAccess;
  constructor(identity: Identity) { this.access = new TenantAccess(identity); }
  query(headers: IncomingMessage["headers"], org: string, raw: unknown) {
    const f = filters(raw);
    return this.access.within(headers,org,"read",async (tx,actor)=>{
      const w = where(org,f);
      await requireMembership(tx,org,actor,"read",false,"audit");
      const [{rows:items},{rows:[totals]},{rows:recentFinancial}] = await Promise.all([
        tx.execute(sql`select a.id,a.organization_id "organizationId",a.actor_id "actorId",coalesce(u.name,u.email,a.actor_id) "actorName",
          a.actor_type "actorType",a.category,a.action,a.resource_type "resourceType",a.resource_id "resourceId",a.status,
          a.correlation_id "correlationId",a.previous_value "previousValue",a.updated_value "updatedValue",
          a.request_metadata "requestMetadata",a.metadata,a.created_at "createdAt"
          from payflow.audit_events a left join payflow."user" u on u.id=a.actor_id where ${w}
          order by a.created_at desc,a.id desc limit 25 offset ${(f.page-1)*25}`),
        tx.execute(sql`select count(*)::int total,count(*) filter(where actor_type='user')::int "userActivities",
          count(*) filter(where actor_type='ai_agent')::int "aiAgentActivities",count(*) filter(where status in ('failed','denied'))::int "failedOperations",
          count(*) filter(where category in ('authentication','team'))::int "securityEvents"
          from payflow.audit_events where ${w}`),
        tx.execute(sql`select id,action,resource_type "resourceType",resource_id "resourceId",actor_id "actorId",status,created_at "createdAt"
          from payflow.audit_events where organization_id=${org} and category in ('customer','invoice','payment','reconciliation','dispute')
          order by created_at desc,id desc limit 10`),
      ]);
      return { items, page:f.page, total:totals.total, stats:totals, recentFinancial };
    });
  }
  detail(headers: IncomingMessage["headers"], org: string, id: string) {
    return this.access.within(headers,org,"read",async (tx,actor)=>{
      await requireMembership(tx,org,actor,"read",false,"audit");
      const {rows:[event]}=await tx.execute(sql`select a.id,a.organization_id "organizationId",a.actor_id "actorId",coalesce(u.name,u.email,a.actor_id) "actorName",
        a.actor_type "actorType",a.category,a.action,a.resource_type "resourceType",a.resource_id "resourceId",a.status,a.correlation_id "correlationId",
        a.previous_value "previousValue",a.updated_value "updatedValue",a.request_metadata "requestMetadata",a.metadata,a.created_at "createdAt"
        from payflow.audit_events a left join payflow."user" u on u.id=a.actor_id where a.organization_id=${org} and a.id=${id}`);
      return event ?? null;
    });
  }
  export(headers: IncomingMessage["headers"], org: string, raw: unknown) {
    const f=filters(raw);
    return this.access.within(headers,org,"read",async (tx,actor)=>{
      await requireMembership(tx,org,actor,"read",false,"audit");
      const {rows}=await tx.execute(sql`select a.id,a.organization_id "organizationId",a.actor_id "actorId",a.actor_type "actorType",a.category,a.action,
        a.resource_type "resourceType",a.resource_id "resourceId",a.status,a.correlation_id "correlationId",a.previous_value "previousValue",
        a.updated_value "updatedValue",a.request_metadata "requestMetadata",a.created_at "createdAt" from payflow.audit_events a
        where ${where(org,f)} order by a.created_at desc,a.id desc limit ${exportLimit+1}`);
      if(rows.length>exportLimit) throw new BadRequestException(`Narrow the filters to export ${exportLimit} events or fewer`);
      const keys=["id","organizationId","actorId","actorType","category","action","resourceType","resourceId","status","correlationId","previousValue","updatedValue","requestMetadata","createdAt"];
      return [keys.map(csvCell).join(","),...rows.map(row=>keys.map(key=>csvCell(row[key])).join(","))].join("\r\n");
    });
  }
}

class AuditRetention implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly days: number;
  constructor(private identity:Identity) {
    const configured=process.env.PAYFLOW_AUDIT_RETENTION_DAYS;
    this.days=configured===undefined?2555:Number(configured);
    if(!Number.isSafeInteger(this.days)||this.days<0||(this.days>0&&this.days<30)||this.days>36500) {
      throw new Error("PAYFLOW_AUDIT_RETENTION_DAYS must be 0 or an integer from 30 to 36500");
    }
  }
  onModuleInit() {
    if(this.days===0)return;
    this.timer=setInterval(()=>void this.prune(),24*60*60*1000);
    this.timer.unref();
  }
  onModuleDestroy(){if(this.timer)clearInterval(this.timer);}
  private async prune(){
    if(this.running)return;this.running=true;
    let client:import("pg").PoolClient|undefined;
    try {
      client=await this.identity.pool.connect();
      await client.query("begin");
      await client.query("select set_config('payflow.audit_retention','on',true)");
      await client.query(`delete from payflow.audit_events a using (
        select organization_id,id from payflow.audit_events where created_at < now() - ($1::int * interval '1 day') order by created_at limit 5000
      ) expired where a.organization_id=expired.organization_id and a.id=expired.id`,[this.days]);
      await client.query("commit");
    } catch { /* Maintenance retries on the next daily run. */ }
    finally { if(client){await client.query("rollback").catch(()=>undefined);client.release();}this.running=false; }
  }
}

@Controller("orgs/:orgId/audit-events")
@ApiTags("Audit Logs")
@ApiTenantAccess()
class AuditController {
  constructor(@Inject(AuditService) private service: AuditService) {}
  @Get() @ApiOperation({summary:"Search and summarize organization audit events"})
  list(@Req() req:IncomingMessage,@Param("orgId",uuidPipe) org:string,@Query() query:unknown) { return this.service.query(req.headers,org,query); }
  @Get("export.csv") async export(@Req() req:IncomingMessage,@Param("orgId",uuidPipe) org:string,@Query() query:unknown,@Res() res:{setHeader(name:string,value:string):void;send(body:string):void}) {
    const csv=await this.service.export(req.headers,org,query);res.setHeader("content-type","text/csv; charset=utf-8");res.setHeader("content-disposition","attachment; filename=payflow-audit-events.csv");res.send(csv);
  }
  @ApiOperation({summary:"Read one audit event from the requested organization"})
  @Get(":id") detail(@Req() req:IncomingMessage,@Param("orgId",uuidPipe) org:string,@Param("id",uuidPipe) id:string) { return this.service.detail(req.headers,org,id); }
}

@Module({controllers:[AuditController]})
export class AuditModule {
  static register(identity:Identity):DynamicModule { return {module:AuditModule,providers:[
    {provide:AuditService,useValue:new AuditService(identity)},
    {provide:AuditRetention,useValue:new AuditRetention(identity)},
  ]}; }
}
