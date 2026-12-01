import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { authQuery, backendQuery } from "../../auth-server";
import type { Customer } from "../customers/customer-manager";
import { InvoiceActions } from "./invoice-actions";
import { rupees, type Dispute, type Invoice, type Page, type Payment } from "./receivables";

const path = "/workspace/invoices";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Search = { after?: string; invoice?: string; dispute?: string; paymentsAfter?: string; disputesAfter?: string; new?: string };

function href(search: Search) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) if (value) query.set(key, value);
  const encoded = query.toString();
  return encoded ? `${path}?${encoded}` : path;
}

async function read<T>(endpoint: string): Promise<T> {
  const response = await backendQuery(endpoint);
  if (response.status === 401) redirect("/sign-in");
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error("Unable to load receivables");
  return response.json();
}

async function customerOptions(prefix: string) {
  const customers: Customer[] = [];
  let cursor: string | null = null;
  do {
    const result: Page<Customer> = await read(`${prefix}/customers?limit=100${cursor ? `&after=${cursor}` : ""}`);
    customers.push(...result.items);
    cursor = result.nextCursor;
  } while (cursor);
  return customers.sort((left, right) => left.name.localeCompare(right.name));
}

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const selection = await searchParams;
  for (const key of ["after", "invoice", "dispute", "paymentsAfter", "disputesAfter"] as const) {
    if (selection[key] !== undefined && !uuid.test(selection[key])) redirect(path);
  }
  const response = await authQuery("get-session");
  if (response.status === 401) redirect("/sign-in");
  if (!response.ok) throw new Error("Unable to load your session");
  const identity = await response.json();
  if (!identity) redirect("/sign-in");
  const orgId: string | null = identity.session.activeOrganizationId;
  const prefix = `/api/v1/orgs/${orgId}`;
  const list = orgId ? await backendQuery(`${prefix}/invoices${selection.after ? `?after=${selection.after}` : ""}`) : null;
  if (list?.status === 401) redirect("/sign-in");
  if (!list || list.status === 403) return <section className="grid gap-3">
    <h1 className="text-3xl font-semibold">Invoices</h1><p>Select an organization to view invoices.</p>
  </section>;
  if (!list.ok) throw new Error("Unable to list invoices");
  const invoicePage: Page<Invoice> = await list.json();
  const role = await authQuery("organization/get-active-member-role");
  const activeRole: string = role.ok ? (await role.json()).role : "";
  const editable = activeRole.split(",").some((entry) => entry === "owner" || entry === "admin");
  const invoice = selection.invoice ? await read<Invoice>(`${prefix}/invoices/${selection.invoice}`) : null;
  const [customers, payments, disputes, dispute] = await Promise.all([
    editable && (selection.new || invoice?.status === "draft") ? customerOptions(prefix) : [],
    invoice?.status === "issued" ? read<Page<Payment>>(`${prefix}/payments?invoiceId=${invoice.id}${selection.paymentsAfter ? `&after=${selection.paymentsAfter}` : ""}`) : null,
    invoice?.status === "issued" ? read<Page<Dispute>>(`${prefix}/disputes?invoiceId=${invoice.id}${selection.disputesAfter ? `&after=${selection.disputesAfter}` : ""}`) : null,
    invoice && selection.dispute
      ? read<Dispute & { invoiceId: string }>(`${prefix}/disputes/${selection.dispute}`) : null,
  ]);
  if (dispute && dispute.invoiceId !== invoice?.id) notFound();

  return (
    <section className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold">Invoices</h1>
        {editable && <Link className="primary" href={href({ after: selection.after, new: "1" })}>New invoice</Link>}
      </div>
      <ul className="divide-y divide-slate-200 rounded-md border border-slate-200">
        {invoicePage.items.map((item) => <li key={item.id}>
          <Link className="flex flex-wrap justify-between gap-3 p-4 hover:bg-slate-50"
            aria-current={item.id === invoice?.id ? "page" : undefined}
            href={href({ after: selection.after, invoice: item.id })}>
            <span className="font-medium text-blue-800">{item.number}</span>
            <span className="text-sm">{item.status === "draft" ? "Draft" : item.balancePaise === "0" ? "Paid" : `Due ${item.dueDate}`}</span>
            <span>{rupees(item.balancePaise)}</span>
          </Link>
        </li>)}
        {!invoicePage.items.length && <li className="p-4">No invoices on this page.</li>}
      </ul>
      {(selection.after || invoicePage.nextCursor) && <nav className="flex gap-4 text-blue-800" aria-label="Invoice pages">
        {selection.after && <Link href={path}>First page</Link>}
        {invoicePage.nextCursor && <Link href={href({ after: invoicePage.nextCursor })}>Next page</Link>}
      </nav>}
      {(invoice || (editable && selection.new)) && <InvoiceActions key={`${orgId}:${invoice?.id ?? "new"}`}
        prefix={prefix} invoice={invoice} customers={customers} editable={editable}
        payments={payments?.items ?? []} disputes={disputes?.items ?? []} dispute={dispute}
        disputeLinks={Object.fromEntries(disputes?.items.map(({ id }) => [id, href({ ...selection, dispute: id })]) ?? [])}
        paymentNext={payments?.nextCursor ? href({ ...selection, paymentsAfter: payments.nextCursor }) : null}
        disputeNext={disputes?.nextCursor ? href({ ...selection, disputesAfter: disputes.nextCursor }) : null} />}
    </section>
  );
}
