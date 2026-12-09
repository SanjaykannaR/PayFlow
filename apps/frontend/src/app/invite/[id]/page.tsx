import { notFound, redirect } from "next/navigation";
import { authQuery } from "../../auth-server";
import { InvitationActions } from "./invitation-actions";

export default async function InvitationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-zA-Z0-9-]{1,128}$/.test(id)) notFound();
  const response = await authQuery("get-session");
  if (!response.ok) throw new Error("Could not load your PayFlow session");
  const identity = await response.json();
  if (!identity) redirect(`/sign-in?invitation=${encodeURIComponent(id)}`);

  return (
    <main className="mx-auto grid max-w-md gap-4 px-6 py-16">
      <h1 className="text-3xl font-semibold">Organization invitation</h1>
      <p>Signed in as {identity.user.email}</p>
      <InvitationActions id={id} email={identity.user.email} verified={identity.user.emailVerified} />
    </main>
  );
}
