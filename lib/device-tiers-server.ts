// Each device's sensitivity tier, as enforced: Secrets Manager
// `home-hub/device-tiers` ({ tiers: { [entityId]: tier } }). Only
// /api/devices/sensitivity writes it, after the caller approves a Duo push,
// so nobody signed in can lower a lock's tier through the data API.
// homeDevice.sensitivity is only a mirror for the pages (a field-level rule
// on it would touch every model's stack and exceeds CloudFormation's
// per-deploy resource limit). Both the control route and Janet's
// control_device read tiers from here. Server only.
//
// The first time (no secret yet) the tiers are seeded from the rows' current
// mirror, so no device changes tier by the move.

import {
  CreateSecretCommand,
  GetSecretValueCommand,
  PutSecretValueCommand,
  ResourceNotFoundException,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";

export const DEVICE_TIERS_SECRET = "home-hub/device-tiers";
export const SENSITIVITIES = ["READ_ONLY", "LOW", "MEDIUM", "HIGH"] as const;
export type DeviceTier = (typeof SENSITIVITIES)[number];
export type DeviceTiers = Record<string, DeviceTier>;

const secretName = () => process.env.DEVICE_TIERS_SECRET_NAME || DEVICE_TIERS_SECRET;

export const asTier = (v: unknown): DeviceTier | null => SENSITIVITIES.find((s) => s === v) ?? null;

/** A device's enforced tier: missing = READ_ONLY. */
export const tierOf = (tiers: DeviceTiers, entityId: string): DeviceTier => tiers[entityId] ?? "READ_ONLY";

/** Tiers from the rows' mirror: the one-time seed. */
export function tiersFromRows(rows: Array<{ entityId?: string | null; sensitivity?: string | null }>): DeviceTiers {
  const out: DeviceTiers = {};
  for (const r of rows) {
    const t = asTier(r.sensitivity);
    if (r.entityId && t && t !== "READ_ONLY") out[r.entityId] = t;
  }
  return out;
}

/** The stored tiers, or null when the secret doesn't exist yet. */
export async function readDeviceTiers(): Promise<DeviceTiers | null> {
  try {
    const res = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: secretName() }));
    const v = JSON.parse(res.SecretString ?? "{}") as { tiers?: Record<string, unknown> };
    const out: DeviceTiers = {};
    for (const [k, t] of Object.entries(v.tiers ?? {})) {
      const tier = asTier(t);
      if (tier) out[k] = tier;
    }
    return out;
  } catch (err) {
    if (err instanceof ResourceNotFoundException || (err as { name?: string })?.name === "ResourceNotFoundException") return null;
    throw err;
  }
}

export async function writeDeviceTiers(tiers: DeviceTiers): Promise<void> {
  const sm = new SecretsManagerClient({});
  const SecretString = JSON.stringify({ tiers });
  try {
    await sm.send(new PutSecretValueCommand({ SecretId: secretName(), SecretString }));
  } catch (err) {
    if (!(err instanceof ResourceNotFoundException) && (err as { name?: string })?.name !== "ResourceNotFoundException") throw err;
    await sm.send(new CreateSecretCommand({ Name: secretName(), SecretString, Description: "Home Hub: each device's sensitivity tier (locks, garage), set after a Duo approval" }));
  }
}

/**
 * The tiers, seeding the secret from the rows the first time.
 * `rows` is only called when there's no secret yet.
 */
export async function loadDeviceTiers(rows: () => Promise<Array<{ entityId?: string | null; sensitivity?: string | null }>>): Promise<DeviceTiers> {
  const stored = await readDeviceTiers();
  if (stored) return stored;
  const seeded = tiersFromRows(await rows());
  await writeDeviceTiers(seeded);
  return seeded;
}
