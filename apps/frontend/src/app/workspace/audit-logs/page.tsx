import Link from "next/link";
import { redirect } from "next/navigation";
import { backendQuery } from "../../auth-server";
import { workspaceAccess } from "../workspace-server";
import {AuditEventDetails} from "./event-details";

type Search=Record<string,string|string[]|undefined>;
type AuditItem={id:string;actorId:string;actorName:string;actorType:string;category:string;action:string;resourceType:string;resourceId:string;status:string;correlationId:string|null;previousValue:unknown;updatedValue:unknown;requestMetadata:Record<string,unknown>;metadata:Record<string,unknown>;createdAt:string};
const categories=["authentication","customer","invoice","payment","reconciliation","risk","ai_agent","approval","workflow","dispute","team","settings","financial"];
const labels:Record<string,string>={authentication:"Authentication",customer:"Customer",invoice:"Invoice",payment:"Payment",reconciliation:"Reconciliation",risk:"Risk assessment",ai_agent:"AI agent",approval:"Approval",workflow:"Workflow",dispute:"Dispute",team:"Team and permissions",settings:"Organization settings",financial:"Financial"};
const date=(value:string)=>{const d=new Date(value);return Number.isNaN(d.getTime())?value:d.toLocaleString("en-IN",{dateStyle:"medium",timeStyle:"short"});};

export default async function AuditLogsPage({searchParams}:{searchParams:Promise<Search>}){
  const search=await searchParams;const {activeId,canManage}=await workspaceAccess("audit");
  if(!activeId)return <p>Select an organization to review its audit activity.</p>;
  if(!canManage)return <p role="alert">Audit log access is required for this organization.</p>;
  const query=new URLSearchParams();
  for(const key of ["from","to","actor","category","status","resource","q","page"]){const value=search[key];if(typeof value==="string"&&value)query.set(key,value);}
  const base="/api/v1/orgs/"+activeId+"/audit-events";
  const response=await backendQuery(base+"?"+query);
  if(response.status===401)redirect("/sign-in");
  if(!response.ok)return <section className="surface p-6"><h1 className="workspace-title">Audit Logs</h1><p role="alert">Audit activity is unavailable. Review your filters or try again.</p></section>;
  const data:{items:AuditItem[];page:number;total:number;stats:{userActivities:number;aiAgentActivities:number;failedOperations:number;securityEvents:number};recentFinancial:AuditItem[]} = await response.json();
  const exportHref=base+"/export.csv?"+query;
  const previous=()=>"?"+new URLSearchParams(Object.fromEntries([...query].filter(([key])=>key!=="page")));
  return <section className="grid gap-6">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><h1 className="workspace-title">Audit Logs & Activity</h1><p className="workspace-subtitle">Organization activity with actor, outcome and record history</p></div><a className="primary" href={exportHref}>Export CSV</a></header>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">{[["Total events",data.total],["User activities",data.stats.userActivities],["AI agent activities",data.stats.aiAgentActivities],["Failed operations",data.stats.failedOperations],["Security events",data.stats.securityEvents]].map(([title,value])=><div className="surface p-5" key={title}><p>{title}</p><strong className="text-3xl">{value}</strong></div>)}</div>
    <form className="surface grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-4">
      <label>From<input type="date" name="from" defaultValue={typeof search.from==="string"?search.from:""}/></label>
      <label>Through<input type="date" name="to" defaultValue={typeof search.to==="string"?search.to:""}/></label>
      <label>Actor<input name="actor" placeholder="Name or user ID" maxLength={200} defaultValue={typeof search.actor==="string"?search.actor:""}/></label>
      <label>Category<select name="category" defaultValue={typeof search.category==="string"?search.category:""}><option value="">All categories</option>{categories.map(category=><option key={category} value={category}>{labels[category]}</option>)}</select></label>
      <label>Status<select name="status" defaultValue={typeof search.status==="string"?search.status:""}><option value="">All statuses</option>{["succeeded","failed","denied","pending"].map(status=><option key={status}>{status}</option>)}</select></label>
      <label>Resource type or ID<input name="resource" maxLength={200} defaultValue={typeof search.resource==="string"?search.resource:""}/></label>
      <label>Search<input name="q" maxLength={200} placeholder="Action, actor or resource ID" defaultValue={typeof search.q==="string"?search.q:""}/></label>
      <button className="primary self-end">Apply filters</button>
    </form>
    <section className="surface overflow-hidden"><h2 className="p-5 text-lg font-semibold">Activity · {data.total} events</h2>
      <ul className="divide-y lg:hidden">{data.items.map(event=><li className="grid gap-3 p-4" key={event.id}><div className="flex justify-between gap-3"><strong>{labels[event.category]??event.category}</strong><span className={event.status==="succeeded"?"text-emerald-700":"text-amber-700"}>{event.status}</span></div>
        <p>{event.action}</p><p className="text-sm text-muted">{date(event.createdAt)} · {event.actorName} ({event.actorType})</p><p className="text-sm">{event.resourceType} · {event.resourceId}</p><AuditEventDetails event={event}/></li>)}</ul>
      <div className="hidden overflow-x-auto lg:block"><table className="w-full min-w-[1050px] text-left text-sm"><thead><tr><th className="p-3">Timestamp</th><th className="p-3">Actor</th><th className="p-3">Category / action</th><th className="p-3">Resource</th><th className="p-3">Outcome</th><th className="p-3">Details</th></tr></thead>
        <tbody>{data.items.map((event)=><tr className="border-t align-top" key={event.id}><td className="p-3 whitespace-nowrap">{date(event.createdAt)}</td><td className="p-3">{event.actorName}<small className="block text-muted">{event.actorType} · {event.actorId}</small></td>
          <td className="p-3">{labels[event.category]??event.category}<small className="block text-muted">{event.action}</small></td><td className="p-3">{event.resourceType}<small className="block text-muted">{event.resourceId}</small></td>
          <td className="p-3"><span className={event.status==="succeeded"?"text-emerald-700":"text-amber-700"}>{event.status}</span></td><td className="p-3"><AuditEventDetails event={event}/></td></tr>)}</tbody></table></div>
      {!data.items.length&&<p className="p-6 text-muted">No events match these filters.</p>}
      <div className="flex items-center gap-3 p-4">{data.page>1&&<Link className="secondary" href={previous()+"&page="+(data.page-1)}>Previous</Link>}{data.page*25<data.total&&<Link className="secondary" href={previous()+"&page="+(data.page+1)}>Next</Link>}<span>Page {data.page} · 25 per page</span></div>
    </section>
    <section className="surface p-5"><h2 className="text-lg font-semibold">Recent financial changes</h2>{data.recentFinancial.length?<ul className="mt-3 divide-y">{data.recentFinancial.map(event=><li className="py-3" key={event.id}>{date(event.createdAt)} · {event.action} · {event.resourceType} {event.resourceId} · {event.status}</li>)}</ul>:<p className="mt-3 text-muted">No financial changes have been recorded.</p>}</section>
    <p className="text-sm text-muted">Audit records are append-only. Sensitive values such as passwords, authentication tokens, API keys and banking credentials are redacted before persistence.</p>
  </section>;
}
