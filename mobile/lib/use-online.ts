// Whether the phone can reach the internet right now (NetInfo). Unknown
// counts as online, so a screen only switches to its offline copy when
// the phone says it's offline (or a load fails).

import { useEffect, useState } from "react";
import NetInfo, { type NetInfoState } from "@react-native-community/netinfo";

export function isOnline(state: Pick<NetInfoState, "isConnected" | "isInternetReachable">): boolean {
  return state.isConnected !== false && state.isInternetReachable !== false;
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((s) => setOnline(isOnline(s)));
    void NetInfo.fetch().then((s) => setOnline(isOnline(s)));
    return unsubscribe;
  }, []);
  return online;
}

export async function onlineNow(): Promise<boolean> {
  try {
    return isOnline(await NetInfo.fetch());
  } catch {
    return true;
  }
}
