import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { Pool } from "pg";
import { approvalAccount, approvalApi as api, addApprovalMember, approvalOrigin, removeApprovalAccount } from "./approval-fixture.mjs";
import { ReportConfigurations } from "../dist/modules/reports/report-config.js";
import { filters, reports } from "../dist/modules/reports/report-input.js";

test("report input validates ranges, categories and formats", () => {
  assert.throws(()=>filters({from:"2026-02-30",to:"2026-03-01"}));
  assert.throws(()=>filters({status:"unknown"}));
  assert.throws(()=>filters({format:"html"}));
  assert.throws(()=>filters({page:"-1"}));
});

test("all reports reconcile ledger events, enforce tenancy and support saved internal generation", async () => {
  const pool = new Pool({connectionString:process.env.DATABASE_URL});
  const owner = await approvalAccount("Synthetic Reports Owner");
  const outsider = await approvalAccount("Synthetic Reports Outsider");
  const reader = await approvalAccount("Synthetic Reports Reader");
  let org;
  try {
    org = await api("/api/auth/organization/create",200,{cookie:owner.cookie,body:{name:"Synthetic Reports Ltd",slug:"reports-"+randomUUID()}});
    await addApprovalMember(pool,org.id,reader,"member");
    const prefix="/api/v1/orgs/"+org.id;
    const endpoint=prefix+"/reports";
    const request=(path,status=200,body)=>api(path,status,{cookie:owner.cookie,body,key:body?randomUUID():undefined});
    const customer=await request(prefix+"/customers",201,{name:"Synthetic Report Customer"});
    const today=new Date().toISOString().slice(0,10);
    const shift=n=>new Date(Date.parse(today)+n*86400000).toISOString().slice(0,10);
    const range=new URLSearchParams({from:shift(-29),to:today});
    async function issue(number,amount,due) {
      const invoice=await request(prefix+"/invoices",201,{customerId:customer.id,number,dueDate:today,items:[{description:"Synthetic services",quantity:1,unitPricePaise:amount}]});
      await request(prefix+"/invoices/"+invoice.id+"/issue",200,{});
      await pool.query("update payflow.invoices set issued_at=$1::date,due_date=$2 where organization_id=$3 and id=$4",[shift(-20),due,org.id,invoice.id]);
      return invoice.id;
    }
    const open=await issue("R-OPEN","10000",shift(-5));
    const settled=await issue("R-SETTLED","5000",today);
    const payment = await request(prefix+"/payments/record",201,{customerId:customer.id,receivedOn:today,method:"cash",amountPaise:"7000",allocations:[{invoiceId:open,amountPaise:"2000"},{invoiceId:settled,amountPaise:"5000"}]});
    const current=await request(endpoint+"/aging?"+range);
    assert.equal(current.metrics.invoiced,"15000");
    assert.equal(current.metrics.collected,"7000");
    assert.equal(current.metrics.outstanding,"8000");
    assert.equal(current.metrics.overdue,"100.00");
    assert.equal(current.metrics.ontime,"100.00");
    assert.equal(current.metrics.delay,"0.00");
    assert.equal(current.metrics.dso,"16.00");
    assert.equal(current.metrics.efficiency,"46.67");
    assert.equal(current.metrics.recovery,"2000");
    const overview=await request(prefix+"/analytics/overview?"+range);
    assert.equal(current.metrics.outstanding,overview.metrics.outstanding.amountPaise);
    assert.equal(current.metrics.collected,overview.metrics.collected);
    assert.equal((await request(endpoint+"/statement?"+range)).metrics.opening,"0");
    for (const kind of Object.keys(reports)) {
      const report=await request(endpoint+"/"+kind+"?"+range);
      assert.ok(Array.isArray(report.items),kind);
      assert.ok(Array.isArray(report.chart),kind);
    }
    const cash = await request(prefix+"/cash-flow?days=30");
    const forecast = await request(endpoint+"/forecast?"+range);
    assert.equal(forecast.metrics.incoming,cash.scenarios.expected.incomingPaise);
    assert.equal(forecast.metrics.closing,cash.scenarios.expected.closingPaise);
    await api(endpoint+"/aging",401);
    await api(endpoint+"/aging",403,{cookie:outsider.cookie});
    await api(endpoint+"/aging",200,{cookie:reader.cookie});
    await api(endpoint+"/activity",403,{cookie:reader.cookie});
    await api(endpoint+"/workflows",403,{cookie:reader.cookie});
    assert.equal((await request(endpoint+"/aging?"+range+"&customer="+randomUUID())).total,0);
    assert.equal((await request(endpoint+"/aging?"+range+"&status=settled")).total,0);
    assert.equal((await request(endpoint+"/aging?"+range+"&risk=high")).total,0);
    await request(endpoint+"/forecast?"+range+"&customer="+customer.id,400);
    const headers={Cookie:owner.cookie};
    const exported=await fetch(approvalOrigin+endpoint+"/aging?"+range+"&format=csv",{headers});
    assert.equal(exported.status,200); assert.match(await exported.text(),/Synthetic Report Customer/);
    const pdfResponse=await fetch(approvalOrigin+endpoint+"/aging?"+range+"&format=pdf",{headers});
    assert.equal(pdfResponse.status,200);
    const bytes=Buffer.from(await pdfResponse.arrayBuffer());
    assert.equal(bytes.subarray(0,4).toString(),"%PDF");
    await mkdir("../../test-results/reports",{recursive:true});await writeFile("../../test-results/reports/aging.pdf",bytes);
    const saved=await request(endpoint+"/configurations",201,{name:"Daily aging",kind:"aging",filters:Object.fromEntries(range),daily:true});
    const worker=new ReportConfigurations({pool});
    await Promise.all([worker.runDue(),worker.runDue()]);
    const configs=await request(endpoint+"/configurations");
    assert.equal(configs[0].summary.metrics.outstanding,"8000");
    assert.equal((await pool.query("select count(*)::int n from payflow.audit_events where organization_id=$1 and action='report.generated'",[org.id])).rows[0].n,1);
    await api(endpoint+"/configurations",201,{cookie:owner.cookie,body:{name:"Daily aging",kind:"aging",filters:Object.fromEntries(range),daily:true}});
    await request(endpoint+"/configurations",201,{name:"Private activity",kind:"activity",filters:Object.fromEntries(range),daily:false});
    await pool.query('update payflow.member set role=\'member\' where "organizationId"=$1 and "userId"=$2',[org.id,owner.id]);
    await worker.runDue();
    const disabled=await request(endpoint+"/configurations");
    assert.equal(disabled[0].nextAt,null);
    assert.ok(disabled.every(row=>row.kind!=="activity"));
    await pool.query('update payflow.member set role=\'owner\' where "organizationId"=$1 and "userId"=$2',[org.id,owner.id]);
    if (process.env.PAYFLOW_TEST_REPORT_BROWSER==="1") {
      await request("/api/auth/organization/set-active",200,{organizationId:org.id});
      const {chromium}=await import("playwright");
      const browser=await chromium.launch(process.env.PAYFLOW_TEST_BROWSER_CHANNEL?{channel:process.env.PAYFLOW_TEST_BROWSER_CHANNEL}:{});
      try {
        for(const width of [390,1440]) {
          const context=await browser.newContext({viewport:{width,height:1000}});
          await context.addCookies([{name:"payflow.session_token",value:owner.cookie.split("=")[1],url:process.env.TEST_FRONTEND_URL}]);
          const page=await context.newPage();
          await page.goto(process.env.TEST_FRONTEND_URL+"/workspace/reports?"+range);
          await page.getByRole("heading",{name:"Reports & analytics"}).waitFor();
          assert.ok(await page.getByRole("link",{name:"R-OPEN",exact:true}).count());
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
          await page.screenshot({path:"../../test-results/reports/workspace-"+width+".png",fullPage:true});
          if (width === 1440) {
            await page.emulateMedia({media:"print"});
            assert.equal(await page.locator("aside").evaluate(el=>getComputedStyle(el).display),"none");
            assert.ok((await page.locator("main").boundingBox()).width > 1000);
          }
          await context.close();
        }
      } finally {await browser.close();}
    }
    // Model a reversed ledger event directly to verify both cash and allocation projections.
    await pool.query(`insert into payflow.payment_actions(organization_id,payment_id,idempotency_key,kind,request_hash,reason,actor_id)
      values($1,$2,$3,'reverse',$4,'Synthetic reversal',$5)`,[org.id,payment.id,randomUUID(),"a".repeat(64),owner.id]);
    const reversed=await request(endpoint+"/aging?"+range);
    assert.equal(reversed.metrics.collected,"0");
    assert.equal(reversed.metrics.outstanding,"15000");
    assert.equal(reversed.metrics.recovery,"0");
    assert.equal(reversed.metrics.ontime,null);
    const dispute=await request(prefix+"/disputes",201,{invoiceId:open,reason:"Synthetic claim",amountPaise:"3000"});
    assert.ok(dispute.id);
    assert.equal((await request(endpoint+"/disputes?"+range)).metrics.disputed,"3000");
    for(let i=0;i<25;i++) await issue("PAGE-"+String(i).padStart(2,"0"),"1",today);
    const page1=await request(endpoint+"/outstanding?"+range);
    const page2=await request(endpoint+"/outstanding?"+range+"&page=2");
    assert.equal(page1.total,27); assert.equal(page1.items.length,25); assert.equal(page2.items.length,2);
    assert.equal(page1.metrics.outstanding,page2.metrics.outstanding);
    assert.equal(new Set([...page1.items,...page2.items].map(row=>row.href)).size,27);
    assert.ok(saved.id);
  } finally {
    if(org) {
      for(const table of ["report_configurations","action_tasks","approval_requests","audit_events","dispute_history","disputes","payment_actions","payment_allocations","payments","invoice_items","invoices","customers"]) await pool.query("delete from payflow."+table+" where organization_id=$1",[org.id]);
      await pool.query("delete from payflow.organizations where id=$1",[org.id]);
    }
    for(const actor of [owner,reader,outsider]) await removeApprovalAccount(pool,actor);
    await pool.end();
  }
});

