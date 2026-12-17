import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {Pool} from "pg";
import {approvalAccount,approvalApi as api,approvalOrigin,addApprovalMember,removeApprovalAccount} from "./approval-fixture.mjs";

test("organization settings validate, persist, affect invoice terms, audit changes, and enforce roles",async()=>{
 const pool=new Pool({connectionString:process.env.DATABASE_URL}),owner=await approvalAccount("Synthetic Settings Owner"),finance=await approvalAccount("Synthetic Settings Finance"),orgs=[];
 try{
  const org=await api("/api/auth/organization/create",200,{cookie:owner.cookie,body:{name:"Synthetic Settings",slug:"settings-"+randomUUID()}});orgs.push(org);
  await addApprovalMember(pool,org.id,finance,"finance_manager");const prefix=`/api/v1/orgs/${org.id}/settings`;
  const read=await api(prefix,200,{cookie:owner.cookie});assert.equal(read.preferences.defaultPaymentTermsDays,30);assert.equal(read.integrations.paymentGateway.status,"not integrated");
  await api(prefix+"/preferences",400,{cookie:owner.cookie,method:"PUT",body:{...read.preferences,defaultPaymentTermsDays:400}});
  await api(prefix+"/profile",400,{cookie:owner.cookie,method:"PUT",body:{gstin:"bad"}});
  await api(prefix+"/preferences",200,{cookie:owner.cookie,method:"PUT",body:{...read.preferences,defaultPaymentTermsDays:42,collectionLanguage:"ta"}});
  await Promise.all([
    api(prefix+"/preferences",200,{cookie:owner.cookie,method:"PATCH",body:{aiEnabled:false}}),
    api(prefix+"/preferences",200,{cookie:owner.cookie,method:"PATCH",body:{collectionLanguage:"en"}}),
  ]);
  await api(prefix+"/preferences",400,{cookie:owner.cookie,method:"PATCH",body:{requireApproval:false}});
  await api(prefix+"/profile",200,{cookie:owner.cookie,method:"PUT",body:{name:"Synthetic Settings Pvt Ltd",contactEmail:"finance@example.test",currency:"INR",timeZone:"Asia/Kolkata",financialYearStartMonth:4}});
  const saved=await api(prefix,200,{cookie:owner.cookie});assert.equal(saved.preferences.defaultPaymentTermsDays,42);assert.equal(saved.profile.name,"Synthetic Settings Pvt Ltd");
  assert.deepEqual(saved.preferences,{defaultPaymentTermsDays:42,collectionLanguage:"en",aiEnabled:false,requireApproval:true});
  await api(prefix,403,{cookie:finance.cookie});await api(prefix+"/preferences",403,{cookie:finance.cookie,method:"PUT",body:read.preferences});
  await api(prefix+"/preferences",403,{cookie:finance.cookie,method:"PATCH",body:{aiEnabled:true}});
  const customer=await api(`/api/v1/orgs/${org.id}/customers`,201,{cookie:owner.cookie,body:{name:"Default Terms Customer"}});
  const invoice=await api(`/api/v1/orgs/${org.id}/invoices`,201,{cookie:owner.cookie,body:{customerId:customer.id,items:[{description:"Services",quantity:1,unitPricePaise:"10000"}]}});
  const today=new Date().toISOString().slice(0,10),expected=new Date(Date.parse(today)+42*86400000).toISOString().slice(0,10);assert.equal(invoice.dueDate,expected);
  const events=await pool.query("select action from payflow.audit_events where organization_id=$1 and action like 'organization.settings_%'",[org.id]);assert.equal(events.rowCount,4);
 }finally{for(const org of orgs){await pool.query("delete from payflow.audit_events where organization_id=$1",[org.id]);await pool.query("delete from payflow.invoice_items where organization_id=$1",[org.id]);await pool.query("delete from payflow.invoices where organization_id=$1",[org.id]);await pool.query("delete from payflow.customers where organization_id=$1",[org.id]);await pool.query("delete from payflow.organizations where id=$1",[org.id]);}await removeApprovalAccount(pool,owner);await removeApprovalAccount(pool,finance);await pool.end();}
});
