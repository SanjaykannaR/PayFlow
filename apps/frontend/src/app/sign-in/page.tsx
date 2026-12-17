import { redirect } from "next/navigation";
import { authQuery } from "../auth-server";
import SignInForm from "./sign-in-form";

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<{ invitation?: string | string[] }>;
}) {
  const response = await authQuery("get-session").catch(() => null);
  const identity = response?.ok ? await response.json() : null;

  if (identity?.session && identity?.user) {
    const { invitation } = await searchParams;
    if (typeof invitation === "string" && /^[a-zA-Z0-9-]{1,128}$/.test(invitation)) {
      redirect(`/invite/${invitation}`);
    }
    redirect("/workspace");
  }

  return <SignInForm allowSignup={process.env.PAYFLOW_DISABLE_SIGNUP !== "1"} />;
}
