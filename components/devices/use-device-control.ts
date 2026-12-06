// Controlling a Home Assistant device from the web (the Devices page and
// the house map): POST /api/devices/control, which calls the HA service and,
// for a HIGH-sensitivity device (locks, the garage), first asks the
// signed-in person to approve a Duo push. The Duo username is the caller's
// homePersonAuth row.

import { useCallback, useEffect, useState } from "react";
import { generateClient } from "aws-amplify/data";
import { addToast } from "@heroui/react";

import type { Schema } from "@/amplify/data/resource";
import { resolveCurrentPerson } from "@/lib/current-person";

const client = generateClient<Schema>({ authMode: "userPool" });

type Controllable = { entityId: string; domain?: string | null; sensitivity?: string | null; friendlyName?: string | null };

export function useDeviceControl() {
  const [duoUsername, setDuoUsername] = useState<string | null>(null);
  const [controlling, setControlling] = useState<string | null>(null); // entityId in flight

  useEffect(() => {
    (async () => {
      const me = await resolveCurrentPerson(client);
      if (!me) return;
      // A filtered scan, not listByField (fails on lowercase model names), at the default page size.
      const { data } = await client.models.homePersonAuth.list({ filter: { personId: { eq: me.id } } });
      setDuoUsername(data?.[0]?.duoUsername ?? null);
    })().catch(() => {
      /* no Duo link yet: HIGH devices will say so */
    });
  }, []);

  /** Run a service on the device; true when HA accepted it. */
  const control = useCallback(
    async (device: Controllable, service: string, serviceData?: Record<string, unknown>): Promise<boolean> => {
      const isHigh = device.sensitivity === "HIGH";
      if (isHigh) addToast({ title: "Duo push sent", description: "Approve on your phone…", color: "primary" });
      setControlling(device.entityId);
      try {
        const res = await fetch("/api/devices/control", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            entityId: device.entityId,
            domain: device.domain,
            service,
            serviceData,
            sensitivity: device.sensitivity,
            duoUsername: isHigh ? duoUsername : undefined,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          addToast({ title: "Control failed", description: data.error ?? `HTTP ${res.status}`, color: "danger" });
          return false;
        }
        addToast({ title: `${service.replace(/_/g, " ")} sent`, description: device.friendlyName ?? device.entityId });
        return true;
      } catch (err) {
        addToast({ title: "Control failed", description: err instanceof Error ? err.message : String(err), color: "danger" });
        return false;
      } finally {
        setControlling(null);
      }
    },
    [duoUsername],
  );

  return { control, controlling, duoUsername };
}
