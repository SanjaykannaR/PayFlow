import Link from "next/link";
import { roleLabels, capabilityLabels, type Role, type Capability } from "@payflow/db/permissions";
import { backendQuery } from "../../auth-server";
import { workspaceAccess } from "../workspace-server";
import { TeamControls } from "./team-controls";
export default async function TeamPage({searchParams}:{searchParams:Promise<{q?:string;page?:string}>}){
  const {activeId}=await workspaceAccess(),search=await searchParams;
  if(!activeId)return <p>Select an organization to manage its team.</p>;
  const endpoint="/api/v1/orgs/"+activeId+"/team";
  const me=await backendQuery(endpoint+"/me");
  if(!me.ok)return <p>Active organization membership is required.</p>;
  const membership=await me.json();
  if(!membership.permissions.includes("team"))return <p>Team administrator permission is required.</p>;
  const query=new URLSearchParams({q:search.q??"",page:search.page??"1"});
  const response=await backendQuery(endpoint+"?"+query);
  if(!response.ok)return <p role="alert">Team information is unavailable.</p>;
  const data=await response.json();
  return <section className="grid gap-6"><div><h1 className="workspace-title">Team Management</h1><p className="workspace-subtitle">Organization membership, invitations and permissions</p></div>
    <div className="grid gap-3 sm:grid-cols-4">{Object.entries(data.stats).map(([key,value])=><div className="surface p-5" key={key}><p className="capitalize">{key==="pending"?"Pending invitations":key+" members"}</p><strong className="text-3xl">{String(value)}</strong></div>)}</div>
    <section className="surface p-5"><h2>Role distribution</h2><div className="flex flex-wrap gap-5">{data.distribution.map((r:{role:string;count:number})=><p key={r.role}>{roleLabels[r.role as Role] ?? r.role} · {r.count}</p>)}</div></section>
    <form className="flex gap-3"><label>Search members<input name="q" defaultValue={search.q} maxLength={100}/></label><button className="secondary">Search</button></form>
    <TeamControls endpoint={endpoint} owner={membership.role.split(",").includes("owner")} members={data.items} invitations={data.invitations}/>
    <div className="flex gap-3">{data.page>1&&<Link href={"?"+new URLSearchParams({q:search.q??"",page:String(data.page-1)})}>Previous</Link>}
      {data.page*25<Math.max(data.total,data.stats.pending)&&<Link href={"?"+new URLSearchParams({q:search.q??"",page:String(data.page+1)})}>Next</Link>}</div>
    <section className="surface p-5 overflow-auto"><h2>Role permissions</h2><p>Every active member can read financial records. The matrix lists additional permissions.</p>
      <table className="w-full text-sm"><tbody>{Object.entries(membership.matrix).map(([role,grants])=><tr key={role}><th className="p-3 text-left">{roleLabels[role as Role] ?? role}</th><td className="p-3">{(grants as Capability[]).map(grant=>capabilityLabels[grant]).join(", ")||"Read-only financial access"}</td></tr>)}</tbody></table></section>
  </section>;
}
