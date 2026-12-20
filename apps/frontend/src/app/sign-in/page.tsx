import { redirect } from "next/navigation";
import { authQuery, googleSignInAvailable } from "../auth-server";
import SignInForm from "./sign-in-form";

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<{ invitation?: string | string[]; error?: string }>;
}) {
  const [response, parameters] = await Promise.all([authQuery("get-session").catch(() => null), searchParams]);
  const identity = response?.ok ? await response.json() : null;
  const invitation = typeof parameters.invitation === "string" && /^[a-zA-Z0-9-]{1,128}$/.test(parameters.invitation)
    ? parameters.invitation : undefined;

  if (identity?.session && identity?.user) {
    if (invitation) {
      redirect(`/invite/${invitation}`);
    }
    redirect("/workspace");
  }

  return <SignInForm allowSignup={process.env.PAYFLOW_DISABLE_SIGNUP !== "1"}
    googleEnabled={await googleSignInAvailable()} invitation={invitation} googleError={Boolean(parameters.error)} />;
}
