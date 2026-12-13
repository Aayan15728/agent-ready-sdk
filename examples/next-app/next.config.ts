import type { NextConfig } from "next";
import { withAgent } from "agent-ready/next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
};

export default withAgent(nextConfig, {
  siteUrl: process.env.SITE_URL ?? "http://localhost:3000",
  siteName: "Acme Notes",
  exclude: ["/dashboard/**", "/dashboard"],
  // Your policy for AI use of your content (https://contentsignals.org).
  contentSignals: { search: true, aiInput: true, aiTrain: false },
  // Serves /robots.txt with explicit AI bot rules (replaces app/robots.ts).
  robots: { aiBots: "allow", disallow: ["/dashboard"] },
  markdown: {
    negotiation: true, // Accept: text/markdown on the normal URL
    suffix: true, // /page.md
    dir: "agent", // hand-written markdown: agent/pricing.md replaces the converted /pricing
  },
  apiCatalog: true,
  preview: true, // /agent-ready/.preview (on in dev by default; forced on for this demo)
});
