// Served at /.well-known/apple-app-site-association (next.config.js
// rewrite): tells iOS the Home Hub app may open links to this site
// (Universal Links; the app side is `associatedDomains` in mobile/app.json
// and mobile/app/+native-intent.tsx → lib/deep-link.ts). Apple's CDN
// fetches it without a login, so it must stay public and JSON.

import type { NextApiRequest, NextApiResponse } from "next";

// Apple Team ID (developer account) + the app's bundle identifier.
export const IOS_APP_ID = "DT96R2WL95.com.cristinegennaro.homehub";

export const APP_SITE_ASSOCIATION = {
  applinks: {
    details: [
      {
        appIDs: [IOS_APP_ID],
        components: [
          // Not the API, file links or the login page: those stay in the browser.
          { "/": "/api/*", exclude: true },
          { "/": "/login*", exclude: true },
          { "/": "/_next/*", exclude: true },
          { "/": "/*" },
        ],
      },
    ],
  },
};

export default function handler(_req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.status(200).send(JSON.stringify(APP_SITE_ASSOCIATION));
}
