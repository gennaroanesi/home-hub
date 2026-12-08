import { defineFunction } from "@aws-amplify/backend";

export const icsSync = defineFunction({
  name: "ics-sync",
  // Under the 1-minute schedule, so two runs never overlap (two runs mirroring
  // the same feed at once each "fix" the other's rows). A long run (a feed's
  // first full import) just carries on in the next one: rows it wrote stay,
  // and the feed is only marked synced (contentHash / caldavCtag) at the end.
  timeoutSeconds: 55,
  memoryMB: 512,
  resourceGroupName: "data",
});
