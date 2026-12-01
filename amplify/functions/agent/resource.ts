import { defineFunction } from "@aws-amplify/backend";

export const homeAgent = defineFunction({
  name: "home-agent",
  // 120s headroom for wave 2's Duo Push flow: preauth (~1s) + pushAuth
  // blocking up to 60s while the user taps Approve + the normal agent
  // tool loop + Claude's final response generation. 60s was the old
  // ceiling and cut things uncomfortably close once the push landed.
  // Chat turns from the web / phone run in the background (no AppSync 30s
  // limit), so a long investigation gets up to 5 minutes.
  timeoutSeconds: 300,
  memoryMB: 512,
  resourceGroupName: "data",
});
