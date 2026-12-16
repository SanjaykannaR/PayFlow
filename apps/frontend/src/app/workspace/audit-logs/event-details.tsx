"use client";

import Link from "next/link";
import {useState} from "react";

type Event={id:string;actorName:string;actorType:string;action:string;resourceType:string;resourceId:string;status:string;createdAt:string;correlationId:string|null;previousValue:unknown;updatedValue:unknown;requestMetadata:Record<string,unknown>;metadata:Record<string,unknown>};
const date=(value:string)=>{const d=new Date(value);return Number.isNaN(d.getTime())?value:d.toLocaleString("en-IN",{dateStyle:"medium",timeStyle:"short"});};
const safeJson=(value:unknown)=>JSON.stringify(value,null,2)??"None recorded";
const routes:Record<string,string>={invoice:"invoices",customer:"customers",payment:"payments",dispute:"disputes",workflow:"workflows",approval:"approvals"};

export function AuditEventDetails({event}:{event:Event}){
  const [open,setOpen]=useState(false);
  return <><button className="text-purple-700 underline" onClick={()=>setOpen(true)}>View changes</button>{open&&<div className="fixed inset-0 z-50 bg-black/40 p-3 sm:p-8" onMouseDown={e=>{if(e.target===e.currentTarget)setOpen(false);}}>
    <section className="mx-auto max-h-full max-w-3xl overflow-auto rounded-xl bg-white p-5 shadow-xl" role="dialog" aria-modal="true" aria-label={`Audit event ${event.action}`}>
      <div className="flex justify-between gap-3"><div><h2 className="text-lg font-semibold">{event.action}</h2><p>{date(event.createdAt)} · {event.actorName} · {event.actorType} · {event.status}</p></div><button className="secondary" onClick={()=>setOpen(false)} autoFocus>Close</button></div>
      <div className="mt-4 grid gap-4 md:grid-cols-2"><div><h3 className="font-semibold">Before</h3><pre className="max-h-64 overflow-auto rounded bg-gray-50 p-3 text-xs">{safeJson(event.previousValue)}</pre></div><div><h3 className="font-semibold">After</h3><pre className="max-h-64 overflow-auto rounded bg-gray-50 p-3 text-xs">{safeJson(event.updatedValue)}</pre></div></div>
      <p className="mt-3">Correlation ID · {event.correlationId??"Not supplied"}</p><h3 className="mt-3 font-semibold">Request metadata</h3><pre className="max-h-48 overflow-auto rounded bg-gray-50 p-3 text-xs">{safeJson(event.requestMetadata)}</pre>
      <h3 className="mt-3 font-semibold">Additional event data</h3><pre className="max-h-48 overflow-auto rounded bg-gray-50 p-3 text-xs">{safeJson(event.metadata)}</pre>
      {routes[event.resourceType]&&<Link className="mt-3 inline-block text-purple-700 underline" href={`/workspace/${routes[event.resourceType]}/${event.resourceId}`}>Open related {event.resourceType}</Link>}
    </section></div>}</>;
}
