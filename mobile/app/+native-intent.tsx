// A link the app was opened with (Universal Link to the web app, a
// notification, homehub://…): web links go to the matching screen
// (lib/deep-link.ts), so a link shared from the web opens right here.

import { appPathForIncomingUrl } from "../../lib/deep-link";

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    return appPathForIncomingUrl(path);
  } catch {
    return "/";
  }
}
