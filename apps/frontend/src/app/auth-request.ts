export async function submitAuth(path: string, body: object) {
  const response = await fetch(`/api/auth/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message ?? "The request failed. Try again.");
  }
  return response;
}

export async function continueWithGoogle(path: "sign-in/social" | "link-social", callback: string, failure: string) {
  const response = await submitAuth(path, {
    provider: "google", disableRedirect: true,
    callbackURL: new URL(callback, window.location.origin).href,
    errorCallbackURL: new URL(failure, window.location.origin).href,
  });
  const { url } = await response.json();
  const destination = new URL(url);
  if (destination.origin !== "https://accounts.google.com") {
    throw new Error("Google sign-in is unavailable. Try again later.");
  }
  window.location.assign(destination.href);
}
