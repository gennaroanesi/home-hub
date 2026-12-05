// JSON calls to the web app's API routes (pages/api/**) from the phone,
// as the signed-in user (authedFetch adds the Cognito token; the routes
// check it with withHomeUserAuth). Errors come back as thrown Errors
// carrying the route's own `error` text.

import { authedFetch } from "./authed-fetch";

export const WEB_BASE_URL = process.env.EXPO_PUBLIC_WEB_BASE_URL ?? "https://home.cristinegennaro.com";

async function parse(res: Response): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) throw new Error("Your session expired. Sign in again.");
    throw new Error(body?.error ?? `Request failed (${res.status})`);
  }
  return body;
}

export async function getWebJson<T = any>(path: string): Promise<T> { // eslint-disable-line @typescript-eslint/no-explicit-any
  let res: Response;
  try {
    res = await authedFetch(`${WEB_BASE_URL}${path}`);
  } catch {
    throw new Error("Couldn't reach Home Hub. Check your connection and try again.");
  }
  return parse(res);
}

export async function postWebJson<T = any>(path: string, body: unknown): Promise<T> { // eslint-disable-line @typescript-eslint/no-explicit-any
  let res: Response;
  try {
    res = await authedFetch(`${WEB_BASE_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Couldn't reach Home Hub. Check your connection and try again.");
  }
  return parse(res);
}

/** A web page link (opened in the in-app browser when the phone has no screen for it). */
export function webUrl(path: string): string {
  return `${WEB_BASE_URL}${path}`;
}
