import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { authQuery, googleSignInAvailable } from "../../auth-server";
import { GoogleConnection } from "./google-connection";

export default async function SignInMethods({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (!await googleSignInAvailable()) notFound();
  const [response, { error }] = await Promise.all([authQuery("list-accounts"), searchParams]);
  if (response.status === 401) redirect("/sign-in");
  if (!response.ok) throw new Error("Could not load sign-in methods.");
  const accounts: { providerId: string }[] = await response.json();
  return <main className="mx-auto grid max-w-xl gap-4 p-6">
    <Link className="secondary w-fit" href="/workspace">Back to workspace</Link>
    <h1 className="workspace-title">Sign-in methods</h1>
    {accounts.some(({ providerId }) => providerId === "google")
      ? <p role="status">Google is connected to your PayFlow account.</p>
      : <GoogleConnection failed={Boolean(error)} />}
  </main>;
}
