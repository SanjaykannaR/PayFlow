import { cookies } from "next/headers";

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
