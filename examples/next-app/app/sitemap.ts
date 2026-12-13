import type { MetadataRoute } from "next";
import { posts } from "../lib/posts";
import { siteUrl } from "../lib/site";

// Every public page. agent-ready's llms.txt and llms-full.txt read this file to discover pages.
// /dashboard is intentionally missing (and excluded in next.config.ts).
export default function sitemap(): MetadataRoute.Sitemap {
  const latestPost = posts.map((p) => p.date).sort().at(-1) ?? "2026-01-01";

  return [
    { url: siteUrl, lastModified: latestPost, changeFrequency: "weekly", priority: 1 },
    { url: `${siteUrl}/docs/getting-started`, lastModified: "2026-09-01", changeFrequency: "monthly", priority: 0.9 },
    { url: `${siteUrl}/pricing`, lastModified: "2026-08-15", changeFrequency: "monthly", priority: 0.8 },
    { url: `${siteUrl}/blog`, lastModified: latestPost, changeFrequency: "weekly", priority: 0.7 },
    ...posts.map((post) => ({
      url: `${siteUrl}/blog/${post.slug}`,
      lastModified: post.date,
      changeFrequency: "yearly" as const,
      priority: 0.6,
    })),
    { url: `${siteUrl}/client-only`, lastModified: "2026-10-01", changeFrequency: "monthly", priority: 0.3 },
  ];
}
