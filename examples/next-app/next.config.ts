import type { NextConfig } from "next";
import { withAgent } from "@aayan91/agent-ready/next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
};

export default withAgent(nextConfig, {
  siteUrl: process.env.SITE_URL ?? "http://localhost:3000",
  siteName: "Acme Notes",
  exclude: ["/dashboard/**"],
  // Your policy for AI use of your content (https://contentsignals.org).
  contentSignals: { search: true, aiInput: true, aiTrain: false },
  robots: { disallow: ["/dashboard"] },
  llmsTxt: {
    description: "Acme Notes is a fast, offline-first notes app for small teams. Docs, pricing and engineering blog.",
  },
  // Hand-written markdown: agent/pricing.md replaces the converted /pricing.
  markdown: { dir: "agent" },
});
