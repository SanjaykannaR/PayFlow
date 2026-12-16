import type { IncomingMessage } from "node:http";
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Inject, Module, NotFoundException, Param, Patch, Post, Query, Req, type DynamicModule } from "@nestjs/common";
import { fromNodeHeaders } from "better-auth/node";
import { and, eq, sql } from "@payflow/db/queries";
import { member, invitation } from "@payflow/db/schema";
import { roles, capabilities, permissions, allows, type Role } from "@payflow/db/permissions";
import { requireMembership, TenantAccess, type Identity } from "./tenant-access.js";
import { object, requiredText, uuidPipe } from "../receivables/input.js";
import { recordEvent } from "../receivables/audit.js";

class TeamService {
  private access: TenantAccess;
  constructor(private identity: Identity) { this.access = new TenantAccess(identity); }
  me(headers: IncomingMessage["headers"], org: string) {
    return this.access.within(headers,org,"read",async(tx,actor)=>{
      const [row]=await tx.select().from(member).where(and(eq(member.organizationId,org),eq(member.userId,actor)));
      return { role:row.role, permissions:capabilities.filter(capability=>allows(row.role,capability)), matrix:permissions, roles };
    });
  }
  list(headers: IncomingMessage["headers"], org: string, raw: unknown) {
    const input=object(raw,["q","page"]);
    const q=typeof input.q==="string"?input.q.slice(0,100):"";
    const page=input.page===undefined?1:Number(input.page);
    if(!Number.isSafeInteger(page)||page<1||page>100000) throw new BadRequestException("Invalid page");
    return this.access.within(headers,org,"owner_read",async(tx,actor)=>{
      await requireMembership(tx,org,actor,"write",false,"team");
      const {rows}=await tx.execute(sql`select m.id,m."userId",u.name,u.email,m.role,m.suspended,count(*) over()::int total
        from payflow.member m join payflow."user" u on u.id=m."userId"
        where m."organizationId"=${org} and (u.name ilike ${"%"+q+"%"} or u.email ilike ${"%"+q+"%"})
        order by u.name,m.id limit 25 offset ${(page-1)*25}`);
      const {rows:stats}=await tx.execute(sql`select count(*)::int total,count(*) filter(where not suspended)::int active,
        count(*) filter(where suspended)::int suspended from payflow.member where "organizationId"=${org}`);
      const {rows:distribution}=await tx.execute(sql`select role,count(*)::int count from payflow.member where "organizationId"=${org} group by role`);
      const invites=await tx.select().from(invitation).where(and(eq(invitation.organizationId,org),
        eq(invitation.status,"pending"),sql`${invitation.expiresAt}>now()`)).orderBy(invitation.expiresAt,invitation.id).limit(25).offset((page-1)*25);
      const {rows:[pending]}=await tx.execute(sql`select count(*)::int count from payflow.invitation where "organizationId"=${org} and status='pending' and "expiresAt">now()`);
      return {items:rows,page,total:rows[0]?.total??0,stats:{...stats[0],pending:pending.count},distribution,invitations:invites};
    });
  }
  invite(headers: IncomingMessage["headers"], org: string, raw: unknown) {
    const input=object(raw,["email","role","resend"]);
    const email=requiredText(input.email,"email",254).toLowerCase();
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException("Enter a valid email");
    const role=requiredText(input.role,"role",40);
    if(!roles.includes(role as Role)) throw new BadRequestException("Invalid role");
    if(input.resend!==undefined&&typeof input.resend!=="boolean") throw new BadRequestException("Invalid resend flag");
    return this.access.within(headers,org,"write",async(tx,actor)=>{
      await requireMembership(tx,org,actor,"write",false,"team");
      const [caller]=await tx.select().from(member).where(and(eq(member.organizationId,org),eq(member.userId,actor)));
      if(role==="owner"&&!caller.role.split(",").includes("owner")) throw new ForbiddenException("Only owners can appoint owners");
      const result = await this.identity.auth.api.createInvitation({headers:fromNodeHeaders(headers),body:{organizationId:org,email,role:role as "member",resend:input.resend===true}});
      if (input.resend === true) await recordEvent(tx,{organizationId:org,actorId:actor,resourceId:result.id,action:"team.invitation_resent",metadata:{role}});
      return result;
    });
  }
  change(headers: IncomingMessage["headers"], org: string, id: string, raw: unknown, remove=false) {
    const input=object(raw,remove?[]:["role","suspended"]);
    if(!remove&&input.role===undefined&&input.suspended===undefined) throw new BadRequestException("Choose a change");
    if(input.role!==undefined&&!roles.includes(input.role as Role)) throw new BadRequestException("Invalid role");
    if(input.suspended!==undefined&&typeof input.suspended!=="boolean") throw new BadRequestException("Invalid suspension");
    return this.access.within(headers,org,"write",async(tx,actor)=>{
      await requireMembership(tx,org,actor,"write",false,"team");
      await tx.execute(sql`select id from payflow.organizations where id=${org} for update`);
      const [target]=await tx.select().from(member).where(and(eq(member.organizationId,org),eq(member.id,id))).for("update");
      if(!target) throw new NotFoundException("Membership not found");
      const [caller]=await tx.select().from(member).where(and(eq(member.organizationId,org),eq(member.userId,actor)));
      if((target.role.split(",").includes("owner")||input.role==="owner")&&!caller.role.split(",").includes("owner")) throw new ForbiddenException("Only owners can manage owners");
      const losingOwner = target.role.split(",").includes("owner") && !target.suspended &&
        (remove || input.suspended === true || (input.role !== undefined && input.role !== "owner"));
      if (losingOwner) {
        const { rows: [owners] } = await tx.execute<{ count: number }>(sql`select count(*)::int count from payflow.member
          where "organizationId"=${org} and not suspended and 'owner'=any(string_to_array(role,','))`);
        if (owners.count <= 1) throw new ConflictException("At least one active owner is required");
      }
      if(remove) {
        await tx.update(invitation).set({status:"canceled"}).where(and(eq(invitation.organizationId,org),
          sql`${invitation.email}=(select email from payflow."user" where id=${target.userId})`,eq(invitation.status,"pending")));
        await tx.delete(member).where(and(eq(member.organizationId,org),eq(member.id,id)));
      } else {
        await tx.update(member).set({role:input.role as Role|undefined,suspended:input.suspended as boolean|undefined})
          .where(and(eq(member.organizationId,org),eq(member.id,id)));
      }
      await recordEvent(tx,{organizationId:org,actorId:actor,resourceId:id,action:remove?"team.member_removed":"team.member_updated",
        metadata:{previousRole:target.role,role:String(input.role??target.role),suspended:String(input.suspended??target.suspended)}});
      return {updated:true};
    }).catch((error:{code?:string;cause?:{code?:string}})=>{
      if(["23514","40P01"].includes(error.cause?.code??error.code??"")) throw new ConflictException("At least one active owner is required. Refresh and retry.");
      throw error;
    });
  }
  revoke(headers: IncomingMessage["headers"],org:string,id:string) {
    return this.access.within(headers,org,"write",async(tx,actor)=>{
      await requireMembership(tx,org,actor,"write",false,"team");
      const [row]=await tx.update(invitation).set({status:"canceled"}).where(and(eq(invitation.organizationId,org),
        eq(invitation.id,id),eq(invitation.status,"pending"))).returning();
      if(!row) throw new NotFoundException("Pending invitation not found");
      await recordEvent(tx,{organizationId:org,actorId:actor,resourceId:id,action:"team.invitation_revoked",metadata:{}});
      return {revoked:true};
    });
  }
}
@Controller("orgs/:orgId/team")
class TeamController {
  constructor(@Inject(TeamService) private readonly service: TeamService) {}

  @Get("me")
  me(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string) {
    return this.service.me(request.headers, org);
  }

  @Get()
  list(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query() query: unknown) {
    return this.service.list(request.headers, org, query);
  }

  @Post("invitations")
  invite(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() body: unknown) {
    return this.service.invite(request.headers, org, body);
  }

  @Delete("invitations/:id")
  revoke(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string) {
    return this.service.revoke(request.headers, org, id);
  }

  @Patch("members/:id")
  change(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string,
    @Body() body: unknown) {
    return this.service.change(request.headers, org, id, body);
  }

  @Delete("members/:id")
  remove(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string) {
    return this.service.change(request.headers, org, id, {}, true);
  }
}
@Module({controllers:[TeamController]})
export class TeamModule {
  static register(identity:Identity):DynamicModule {
    return {module:TeamModule,providers:[{provide:TeamService,useValue:new TeamService(identity)}]};
  }
}
