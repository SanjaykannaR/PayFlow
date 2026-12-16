"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { roles, roleLabels } from "@payflow/db/permissions";
const names: Record<string,string> = roleLabels;
export function TeamControls({endpoint,members,invitations,owner}:{endpoint:string;owner:boolean;members:{id:string;name:string;email:string;role:string;suspended:boolean}[];invitations:{id:string;email:string;role:string;expiresAt:string}[]}) {
  const router=useRouter(),[error,setError]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
  async function send(path:string,method:string,body?:object) {
    setBusy(true);setError("");setNotice("");
    try{const r=await fetch(endpoint+path,{method,headers:{"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined});
      if(!r.ok){const e=await r.json();throw new Error(e.message??"Team update failed");}
      setNotice("Team updated");router.refresh();
    }catch(e){setError(e instanceof Error?e.message:"Request failed");}finally{setBusy(false);}
  }
  function invite(e:FormEvent<HTMLFormElement>){e.preventDefault();const form=new FormData(e.currentTarget);void send("/invitations","POST",{email:form.get("email"),role:form.get("role")});}
  const choices=roles.filter(r=>owner||r!=="owner");
  return <div className="grid gap-6">
    <form onSubmit={invite} className="surface p-5 flex flex-wrap gap-4 items-end"><label>Email<input name="email" type="email" required maxLength={254}/></label>
      <label>Organization role<select name="role" defaultValue="viewer">{choices.map(r=><option key={r} value={r}>{names[r]}</option>)}</select></label>
      <button className="primary" disabled={busy}>Send invitation</button><p className="text-muted">Invitations expire after 48 hours and require a verified email.</p></form>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    <section className="surface p-5 min-w-0"><h2>Organization members</h2><div className="overflow-auto"><table className="w-full min-w-[800px] text-sm"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead><tbody>
      {members.map(m=><tr key={m.id}><td className="p-3">{m.name}</td><td className="p-3">{m.email}</td><td className="p-3">
        <select className="min-w-44" aria-label={"Role for "+m.name} value={m.role} disabled={busy||(!owner&&m.role==="owner")} onChange={e=>void send("/members/"+m.id,"PATCH",{role:e.target.value})}>
          {m.role==="member"&&<option value="member">Legacy Member</option>}{choices.map(r=><option key={r} value={r}>{names[r]}</option>)}
        </select></td><td className="p-3">{m.suspended?"Suspended":"Active"}</td><td className="p-3"><div className="flex gap-2">
        <button className="secondary" disabled={busy||(!owner&&m.role==="owner")} onClick={()=>void send("/members/"+m.id,"PATCH",{suspended:!m.suspended})}>{m.suspended?"Reactivate":"Suspend"}</button>
        <button className="secondary" disabled={busy||(!owner&&m.role==="owner")} onClick={()=>{if(confirm("Remove "+m.name+" from this organization?"))void send("/members/"+m.id,"DELETE");}}>Remove</button></div></td></tr>)}
    </tbody></table></div>{!members.length&&<p>No matching members.</p>}</section>
    <section className="surface p-5"><h2>Pending invitations</h2>{!invitations.length&&<p>No pending invitations.</p>}
      {invitations.map(i=><div className="flex flex-wrap gap-3 py-3" key={i.id}><span>{i.email} · {names[i.role]??i.role} · Expires {new Date(i.expiresAt).toLocaleString()}</span>
        <button className="secondary" disabled={busy} onClick={()=>void send("/invitations","POST",{email:i.email,role:i.role==="member"?"viewer":i.role,resend:true})}>Resend</button>
        <button className="secondary" disabled={busy} onClick={()=>void send("/invitations/"+i.id,"DELETE")}>Revoke</button></div>)}
    </section>
  </div>;
}
