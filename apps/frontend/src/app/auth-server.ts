import { cookies } from "next/headers";
import { cache } from "react";

export const googleSignInAvailable = cache(async () => {
  try {
    const response = await authQuery("providers");
    return response.ok && (await response.json()).google === true;
  } catch {
    return false;
  }
});

export async function authQuery(path: string) {
  return backendQuery(`/api/auth/${path}`);
}

export async function backendQuery(path: string) {
  const origin = process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001";
  return fetch(new URL(path, origin), {
    headers: { Cookie: (await cookies()).toString() },
    cache: "no-store",
  });
}
