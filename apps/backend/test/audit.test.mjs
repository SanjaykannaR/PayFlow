import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {Pool} from "pg";
import {mkdir} from "node:fs/promises";
import {approvalAccount,approvalApi as api,approvalOrigin,addApprovalMember,removeApprovalAccount} from "./approval-fixture.mjs";
import {sanitizeAuditValue} from "../dist/modules/receivables/audit.js";

test("audit activity is tenant-scoped, permission-gated, searchable, paginated and exportable",async()=>{
  const pool=new Pool({connectionString:process.env.DATABASE_URL});
  const owner=await approvalAccount("Synthetic Audit Owner"), outsider=await approvalAccount("Synthetic Audit Outsider"), viewer=await approvalAccount("Synthetic Audit Viewer"), finance=await approvalAccount("Synthetic Audit Finance");
  const orgs=[];
  try{
    for(const actor of [owner,outsider])orgs.push(await api("/api/auth/organization/create",200,{cookie:actor.cookie,body:{name:"Synthetic Audit",slug:"audit-"+randomUUID()}}));
    await addApprovalMember(pool,orgs[0].id,viewer,"viewer");
    await addApprovalMember(pool,orgs[0].id,finance,"finance_manager");
    const signIn=await fetch(approvalOrigin+"/api/auth/sign-in/email",{method:"POST",headers:{Origin:approvalOrigin,"Content-Type":"application/json"},body:JSON.stringify({email:owner.email,password:owner.password})});
    assert.equal(signIn.status,200,await signIn.clone().text());
    assert.ok((await pool.query("select 1 from payflow.audit_events where organization_id=$1 and actor_id=$2 and action='auth.session_started'",[orgs[0].id,owner.id])).rowCount);
    const prefix=`/api/v1/orgs/${orgs[0].id}`, foreign=`/api/v1/orgs/${orgs[1].id}`;
    const request=(path,status=200,cookie=owner.cookie)=>api(path,status,{cookie});
    const customer=await api(prefix+"/customers",201,{cookie:owner.cookie,body:{name:"Synthetic Audit Customer"}});
    const {rows:[seed]}=await pool.query("select id from payflow.audit_events where organization_id=$1 and resource_id=$2 order by created_at desc limit 1",[orgs[0].id,customer.id]);
    assert.ok(seed);
    const list=await request(prefix+"/audit-events");
    assert.ok(list.total>0);assert.ok(list.items.some(e=>e.resourceId===customer.id&&e.category==="customer"));
    const actions=["auth.session_started","customer.updated","invoice.created","payment.reversed","reconciliation.matched","risk.assessed",
      "collections.execution_completed","approval.decision_recorded","workflow.execution_completed","dispute.updated","team.member_updated","organization.updated"];
    await pool.query("insert into payflow.audit_events(organization_id,actor_id,resource_id,action,metadata) select $1,$2,$1,action,'{}'::jsonb from unnest($3::text[]) action",[orgs[0].id,owner.id,actions]);
    const {rows:classified}=await pool.query("select action,category,actor_type from payflow.audit_events where organization_id=$1 and action=any($2::text[])",[orgs[0].id,actions]);
    const categories=Object.fromEntries(classified.map(event=>[event.action,event.category]));
    for(const category of ["authentication","customer","invoice","payment","reconciliation","risk","ai_agent","approval","workflow","dispute","team","settings"])assert.ok(Object.values(categories).includes(category),category);
    assert.equal(classified.find(event=>event.action==="collections.execution_completed").actor_type,"ai_agent");
    assert.equal((await request(foreign+"/audit-events",403)).items,undefined);
    await request(prefix+"/audit-events",403,viewer.cookie);
    await request(prefix+"/audit-events",200,finance.cookie);
    await request(prefix+"/audit-events",403,outsider.cookie);
    const filtered=await request(prefix+"/audit-events?category=customer&resource="+customer.id);
    assert.equal(filtered.items.length,1);assert.equal(filtered.items[0].resourceId,customer.id);
    assert.ok((await request(prefix+"/audit-events?actor=Synthetic+Audit+Owner")).total>=filtered.total);
    await pool.query("insert into payflow.audit_events(organization_id,actor_id,resource_id,action,status,metadata) values($1,$2,$1,'payment.recording_failed','failed','{}'::jsonb)",[orgs[0].id,owner.id]);
    const failed=await request(prefix+"/audit-events?status=failed");assert.equal(failed.total,1);assert.equal(failed.stats.failedOperations,1);
    const detail=await request(prefix+"/audit-events/"+seed.id);assert.equal(detail.organizationId,orgs[0].id);
    await request(foreign+"/audit-events/"+seed.id,403);
    const deletion=await fetch(approvalOrigin+prefix+"/audit-events/"+seed.id,{method:"DELETE",headers:{Cookie:owner.cookie,Origin:approvalOrigin}});
    assert.equal(deletion.status,404);
    const csv=await fetch(approvalOrigin+prefix+"/audit-events/export.csv?category=customer",{headers:{Cookie:owner.cookie}});
    assert.equal(csv.status,200);assert.match(csv.headers.get("content-type"),/text\/csv/);assert.match(await csv.text(),/customer.created/);
    await request(prefix+"/audit-events?category=invalid",400);
    await request(prefix+"/audit-events?from=2026-02-30",400);
    await request(prefix+"/audit-events/export.csv",403,viewer.cookie);
    const redacted=sanitizeAuditValue({password:"not-a-secret",apiKey:"private",amount:"12345",nested:{authorization:"Bearer abc"}});
    assert.equal(redacted.password,"[redacted]");assert.equal(redacted.apiKey,"[redacted]");assert.equal(redacted.amount,"12345");assert.equal(redacted.nested.authorization,"[redacted]");
    if(process.env.PAYFLOW_TEST_AUDIT_BROWSER==="1"){
      await api("/api/auth/organization/set-active",200,{cookie:owner.cookie,body:{organizationId:orgs[0].id}});
      const {chromium}=await import("playwright");
      const browser=await chromium.launch(process.env.PAYFLOW_TEST_BROWSER_CHANNEL?{channel:process.env.PAYFLOW_TEST_BROWSER_CHANNEL}:{});
      try{for(const width of [390,1440]){
        const context=await browser.newContext({viewport:{width,height:950}});
        await context.addCookies([{name:"payflow.session_token",value:owner.cookie.split("=")[1],url:process.env.TEST_FRONTEND_URL}]);
        const page=await context.newPage();await page.goto(process.env.TEST_FRONTEND_URL+"/workspace/audit-logs");
        await page.getByRole("heading",{name:"Audit Logs & Activity"}).waitFor();
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await page.getByRole("button",{name:"View changes"}).first().click();
        await page.getByRole("dialog",{name:/Audit event/}).waitFor();
        await page.getByRole("button",{name:"Close"}).click();
        await mkdir("../../test-results/audit",{recursive:true});await page.screenshot({path:"../../test-results/audit/"+width+".png",fullPage:true});
        await context.close();
      }
        await api("/api/auth/organization/set-active",200,{cookie:viewer.cookie,body:{organizationId:orgs[0].id}});
        const restricted=await browser.newContext({viewport:{width:1280,height:900}});
        await restricted.addCookies([{name:"payflow.session_token",value:viewer.cookie.split("=")[1],url:process.env.TEST_FRONTEND_URL}]);
        const deniedPage=await restricted.newPage();await deniedPage.goto(process.env.TEST_FRONTEND_URL+"/workspace");
        assert.equal(await deniedPage.getByRole("link",{name:"Audit Logs",exact:true}).count(),0);
        await deniedPage.goto(process.env.TEST_FRONTEND_URL+"/workspace/audit-logs");
        await deniedPage.getByText("Audit log access is required for this organization.").waitFor();
        await restricted.close();
      }finally{await browser.close();}
    }
  }finally{
    for(const org of orgs){await pool.query("delete from payflow.audit_events where organization_id=$1",[org.id]);await pool.query("delete from payflow.customers where organization_id=$1",[org.id]);await pool.query("delete from payflow.organizations where id=$1",[org.id]);}
    await removeApprovalAccount(pool,owner);await removeApprovalAccount(pool,outsider);await removeApprovalAccount(pool,viewer);await removeApprovalAccount(pool,finance);await pool.end();
  }
});
