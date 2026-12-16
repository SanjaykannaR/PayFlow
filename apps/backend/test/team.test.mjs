import assert from "node:assert/strict";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {Pool} from "pg";
import {approvalAccount,approvalApi as api,approvalOrigin,addApprovalMember,removeApprovalAccount} from "./approval-fixture.mjs";
import {allows,roles} from "@payflow/db/permissions";
test("organization role grants enforce financial duties",()=>{
  for(const r of roles) assert.equal(allows(r,"team"),["owner","admin"].includes(r));
  assert.equal(allows("accountant","payments"),true);assert.equal(allows("accountant","reversals"),false);
  assert.equal(allows("collection_executive","agents"),true);assert.equal(allows("collection_executive","approvals"),false);
  assert.equal(allows("viewer","invoices"),false);
});
test("teams isolate memberships, protect the last active owner and enforce roles and suspension",async()=>{
  const pool=new Pool({connectionString:process.env.DATABASE_URL});
  const actors=[],orgs=[];
  const account=async()=>{const a=await approvalAccount("Synthetic Team User");actors.push(a);return a;};
  const owner=await account(),other=await account(),reader=await account(),accountant=await account();
  const request=(path,status=200,body,cookie=owner.cookie)=>api(path,status,{cookie,body,key:body?randomUUID():undefined});
  const change=async(path,status,body,method="PATCH",cookie=owner.cookie)=>{
    const r=await fetch(approvalOrigin+path,{method,headers:{Origin:approvalOrigin,Cookie:cookie,"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined});
    assert.equal(r.status,status,await r.clone().text());return r.json();
  };
  try {
    for(const actor of [owner,other])orgs.push(await request("/api/auth/organization/create",200,{name:"Synthetic Team",slug:"team-"+randomUUID()},actor.cookie));
    const prefix="/api/v1/orgs/"+orgs[0].id,foreign="/api/v1/orgs/"+orgs[1].id;
    await addApprovalMember(pool,orgs[0].id,reader,"viewer");
    await addApprovalMember(pool,orgs[0].id,accountant,"accountant");
    await request(prefix+"/team",403,undefined,other.cookie);
    await request(prefix+"/team",403,undefined,reader.cookie);
    const team=await request(prefix+"/team");
    assert.equal(team.stats.total,3);
    const self=team.items.find(m=>m.userId===owner.id),member=team.items.find(m=>m.userId===reader.id);
    const administrator=await account(),collector=await account();
    await addApprovalMember(pool,orgs[0].id,administrator,"admin");
    await addApprovalMember(pool,orgs[0].id,collector,"collection_executive");
    await request(prefix+"/team/invitations",403,{email:"owner-"+randomUUID()+"@example.test",role:"owner"},administrator.cookie);
    await request(prefix+"/collection-workspace",200,undefined,collector.cookie);
    await request(prefix+"/approval-requests",403,undefined,collector.cookie);
    await change(prefix+"/team/members/"+self.id,409,{suspended:true});
    await change(prefix+"/team/members/"+self.id,409,undefined,"DELETE");
    await request("/api/auth/organization/update-member-role",403,{memberId:self.id,role:"viewer",organizationId:orgs[0].id});
    await change(foreign+"/team/members/"+member.id,403,{role:"admin"});
    await addApprovalMember(pool,orgs[1].id,owner,"admin");
    await change(foreign+"/team/members/"+member.id,404,{role:"admin"});
    await change(prefix+"/team/members/"+member.id,200,{suspended:true});
    await request(prefix+"/reports/aging",403,undefined,reader.cookie);
    await request("/api/auth/organization/set-active",200,{organizationId:orgs[0].id},reader.cookie);
    await request("/api/auth/organization/get-full-organization?organizationId="+orgs[0].id,403,undefined,reader.cookie);
    await change(prefix+"/team/members/"+member.id,200,{suspended:false});
    await request(prefix+"/reports/aging",200,undefined,reader.cookie);
    await request(prefix+"/invoices",403,{customerId:randomUUID(),number:"DENIED",dueDate:"2027-01-01",items:[{description:"Synthetic service",quantity:1,unitPricePaise:"100"}]},reader.cookie);
    await request(prefix+"/payments/"+randomUUID()+"/reverse",403,{reason:"Synthetic test"},accountant.cookie);
    await request(prefix+"/reports/activity",403,undefined,accountant.cookie);
    const invited=await request(prefix+"/team/invitations",201,{email:other.email,role:"finance_manager"});
    await pool.query('update payflow."user" set "emailVerified"=true where id=$1',[other.id]);
    await request("/api/auth/organization/accept-invitation",403,{invitationId:invited.id},reader.cookie);
    await request("/api/auth/organization/accept-invitation",200,{invitationId:invited.id},other.cookie);
    const replay=await fetch(approvalOrigin+"/api/auth/organization/accept-invitation",{method:"POST",headers:{Origin:approvalOrigin,Cookie:other.cookie,"Content-Type":"application/json"},body:JSON.stringify({invitationId:invited.id})});
    assert.notEqual(replay.status,200);
    const revoked=await request(prefix+"/team/invitations",201,{email:"revoked-"+randomUUID()+"@example.test",role:"viewer"});
    await change(prefix+"/team/invitations/"+revoked.id,200,undefined,"DELETE");
    const role=await request(prefix+"/team/me",200,undefined,other.cookie);assert.equal(role.role,"finance_manager");
    await request(prefix+"/reports/activity",200,undefined,other.cookie);
    await request(prefix+"/approval-requests",200,undefined,other.cookie);
    const customer=await request(prefix+"/customers",201,{name:"Synthetic Team Customer"},accountant.cookie);
    assert.ok(customer.id);
    const expiredRecipient=await account();
    const invitation=await request(prefix+"/team/invitations",201,{email:expiredRecipient.email,role:"viewer"});
    await pool.query('update payflow."user" set "emailVerified"=true where id=$1',[expiredRecipient.id]);
    await pool.query('update payflow.invitation set "expiresAt"=now()-interval \'1 second\' where id=$1',[invitation.id]);
    assert.ok(!(await request(prefix+"/team")).invitations.some(i=>i.id===invitation.id));
    await request("/api/auth/organization/accept-invitation",400,{invitationId:invitation.id},expiredRecipient.cookie);
    if(process.env.PAYFLOW_TEST_TEAM_BROWSER==="1"){
      await request("/api/auth/organization/set-active",200,{organizationId:orgs[0].id});
      const {chromium}=await import("playwright");
      const browser=await chromium.launch(process.env.PAYFLOW_TEST_BROWSER_CHANNEL?{channel:process.env.PAYFLOW_TEST_BROWSER_CHANNEL}:{});
      try{
        for(const width of [390,1440]){
          const context=await browser.newContext({viewport:{width,height:1000}});
          await context.addCookies([{name:"payflow.session_token",value:owner.cookie.split("=")[1],url:process.env.TEST_FRONTEND_URL}]);
          const page=await context.newPage();
          await page.goto(process.env.TEST_FRONTEND_URL+"/workspace/team-management");
          await page.getByRole("heading",{name:"Team Management",exact:true}).waitFor();
          await page.getByRole("button",{name:"Send invitation",exact:true}).waitFor();
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
          const readerRow=page.getByRole("row").filter({hasText:reader.email});
          await readerRow.getByRole("button",{name:"Suspend",exact:true}).click();
          await readerRow.getByText("Suspended",{exact:true}).waitFor();
          await readerRow.getByRole("button",{name:"Reactivate",exact:true}).click();
          await readerRow.getByText("Active",{exact:true}).waitFor();
          await mkdir("../../test-results/team",{recursive:true});
          await page.screenshot({path:"../../test-results/team/"+width+".png",fullPage:true});
          await context.close();
        }
      }finally{await browser.close();}
    }
    assert.ok((await pool.query("select 1 from payflow.audit_events where organization_id=$1 and action='team.member_updated'",[orgs[0].id])).rowCount);
    await change(prefix+"/team/members/"+member.id,200,{role:"owner"});
    const demotions=await Promise.all([
      fetch(approvalOrigin+prefix+"/team/members/"+self.id,{method:"PATCH",headers:{Origin:approvalOrigin,Cookie:owner.cookie,"Content-Type":"application/json"},body:JSON.stringify({role:"viewer"})}),
      fetch(approvalOrigin+prefix+"/team/members/"+member.id,{method:"PATCH",headers:{Origin:approvalOrigin,Cookie:reader.cookie,"Content-Type":"application/json"},body:JSON.stringify({role:"viewer"})}),
    ]);
    assert.deepEqual(demotions.map(r=>r.status).sort(),[200,409]);
    assert.equal((await pool.query('select count(*)::int count from payflow.member where "organizationId"=$1 and role=\'owner\' and not suspended',[orgs[0].id])).rows[0].count,1);
  }finally {
    for(const org of orgs){await pool.query("delete from payflow.audit_events where organization_id=$1",[org.id]);await pool.query("delete from payflow.customers where organization_id=$1",[org.id]);await pool.query("delete from payflow.organizations where id=$1",[org.id]);}
    for(const actor of actors)await removeApprovalAccount(pool,actor);await pool.end();
  }
});
