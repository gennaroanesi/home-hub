// The CalDAV account (Apple ID + app-specific password) in Secrets Manager,
// as {"username": …, "password": …}. Read by ics-sync and calendar-push;
// written by the Calendar feeds page's "Make two-way (iCloud)" form
// (pages/api/calendar/icloud.ts) or scripts/setup-icloud-caldav.ts.

import {
  CreateSecretCommand,
  GetSecretValueCommand,
  PutSecretValueCommand,
  ResourceNotFoundException,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";
import { CALDAV_SECRET_NAME, type CaldavCreds } from "./caldav";

let cached: CaldavCreds | null = null;

const secretName = () => process.env.CALDAV_SECRET_NAME || CALDAV_SECRET_NAME;

export async function readCaldavCreds(name = secretName()): Promise<CaldavCreds> {
  if (cached) return cached;
  const sm = new SecretsManagerClient({});
  const res = await sm.send(new GetSecretValueCommand({ SecretId: name }));
  const v = JSON.parse(res.SecretString ?? "{}") as Partial<CaldavCreds>;
  if (!v.username || !v.password) throw new Error(`${name} is missing username/password`);
  cached = { username: v.username, password: v.password };
  return cached;
}

/** The stored account, or null when there's none yet. */
export async function findCaldavCreds(name = secretName()): Promise<CaldavCreds | null> {
  try {
    return await readCaldavCreds(name);
  } catch (err) {
    if (err instanceof ResourceNotFoundException) return null;
    throw err;
  }
}

/** Saves the account (creating the secret the first time). */
export async function writeCaldavCreds(c: CaldavCreds, name = secretName()): Promise<void> {
  const sm = new SecretsManagerClient({});
  const SecretString = JSON.stringify({ username: c.username, password: c.password });
  try {
    await sm.send(new PutSecretValueCommand({ SecretId: name, SecretString }));
  } catch (err) {
    if (!(err instanceof ResourceNotFoundException)) throw err;
    await sm.send(
      new CreateSecretCommand({
        Name: name,
        SecretString,
        Description: "Home Hub: iCloud CalDAV (Apple ID + app-specific password) for the two-way family calendar",
      }),
    );
  }
  cached = { username: c.username, password: c.password };
}
