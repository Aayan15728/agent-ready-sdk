/** Public URL of the site. Keep in sync with the `siteUrl` passed to withAgent() in next.config.ts. */
export const siteUrl = (process.env.SITE_URL ?? "http://localhost:3000").replace(/\/+$/, "");

export const siteName = "Acme Notes";
export const siteDescription =
  "Acme Notes is a fast, offline-first notes app for small teams. Write in markdown, link ideas, and sync everywhere.";
