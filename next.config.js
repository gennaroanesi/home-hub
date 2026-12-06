/** @type {import('next').NextConfig} */

const nextConfig = {
  reactStrictMode: true,
  // tests/next-build.test.ts builds into .next-test so running the test
  // suite doesn't clobber a running `npm run dev` (which uses .next).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "picsum.photos",
      },
      {
        protocol: "https",
        hostname: "s3.us-east-1.amazonaws.com",
      },
    ],
  },
  // The @uiw markdown editor + preview ESM builds inline CSS imports
  // into their component JS files, which Pages Router otherwise
  // rejects with "Global CSS cannot be imported from within
  // node_modules". transpilePackages opts these into the same CSS
  // pipeline used for App Router and our own modules.
  transpilePackages: [
    "@uiw/react-md-editor",
    "@uiw/react-markdown-preview",
  ],
  // The external API was /api/muse before it moved to /api/v1. Keeps
  // clients configured with the old URL working (a rewrite, not a redirect,
  // so POST bodies and the Authorization header pass through untouched).
  // Settings lives under /admin; /settings is the short address.
  async redirects() {
    return [
      { source: "/settings", destination: "/admin/settings", permanent: false },
      // Invoices moved from Finance → Income & tax to Home; old shared links keep working (query kept).
      { source: "/finance/invoices", destination: "/invoices", permanent: false },
    ];
  },
  async rewrites() {
    return [
      { source: "/api/muse/:path*", destination: "/api/v1/:path*" },
      // iOS Universal Links: the phone app opens links to this site.
      { source: "/.well-known/apple-app-site-association", destination: "/api/apple-app-site-association" },
    ];
  },
};

module.exports = nextConfig;
