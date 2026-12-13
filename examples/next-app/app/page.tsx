import type { Metadata } from "next";
import Link from "next/link";
import { JsonLd } from "../components/JsonLd";
import { formatDate, posts } from "../lib/posts";
import { siteDescription, siteName, siteUrl } from "../lib/site";

export const metadata: Metadata = {
  alternates: { canonical: "/" },
};

const features = [
  {
    title: "Works offline",
    text: "Every note is stored on your device first. Write on a plane, sync when you land, never see a conflict dialog.",
  },
  {
    title: "Plain markdown",
    text: "Notes are markdown files. Export a whole workspace as a zip at any time, no lock-in.",
  },
  {
    title: "Linked thinking",
    text: "Type [[ to link notes together. Backlinks show where an idea has been used before.",
  },
  {
    title: "Fast search",
    text: "Full-text search across 10,000 notes returns results while you are still typing.",
  },
  {
    title: "Shared workspaces",
    text: "Invite your team to a workspace and see edits live, with per-note history.",
  },
  {
    title: "End-to-end encryption",
    text: "Business workspaces encrypt note bodies on the device. We cannot read them, and neither can anyone else.",
  },
];

export default function HomePage() {
  const latest = posts.slice(-2).reverse();

  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "SoftwareApplication",
          name: siteName,
          url: siteUrl,
          description: siteDescription,
          applicationCategory: "ProductivityApplication",
          operatingSystem: "macOS, Windows, Linux, iOS, Android",
          offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        }}
      />

      <section className="hero">
        <div className="container hero__inner">
          <p className="eyebrow">Offline-first notes for small teams</p>
          <h1>Notes that keep up with your team</h1>
          <p className="lead">
            Acme Notes is a fast markdown notes app that works without a connection and syncs when you are back
            online. Link ideas together, find anything in milliseconds, and share a workspace with your team.
          </p>
          <div className="hero__actions">
            <Link href="/docs/getting-started" className="button button--large">
              Get started
            </Link>
            <Link href="/pricing" className="button button--ghost button--large">
              See pricing
            </Link>
          </div>
        </div>
      </section>

      <section className="container section">
        <h2>Why teams switch to Acme Notes</h2>
        <div className="feature-grid">
          {features.map((feature) => (
            <article key={feature.title} className="card">
              <h3>{feature.title}</h3>
              <p>{feature.text}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="container section">
        <h2>How it works</h2>
        <ol className="steps">
          <li>
            <strong>Install the app</strong> on macOS, Windows, Linux, iOS or Android.
          </li>
          <li>
            <strong>Create a workspace</strong> and import existing markdown files, or start from a template.
          </li>
          <li>
            <strong>Invite your team</strong> with a link. Changes sync peer to peer and through our relay.
          </li>
        </ol>
        <blockquote className="testimonial">
          <p>
            &quot;We replaced a wiki, a shared drive and half of our chat history with one Acme Notes workspace. New
            hires find answers on their own now.&quot;
          </p>
          <footer>Rosa Delgado, Head of Operations at Fieldwork Studio</footer>
        </blockquote>
      </section>

      <section className="container section">
        <h2>From the blog</h2>
        <ul className="post-list">
          {latest.map((post) => (
            <li key={post.slug} className="card">
              <p className="muted">{formatDate(post.date)}</p>
              <h3>
                <Link href={`/blog/${post.slug}`}>{post.title}</Link>
              </h3>
              <p>{post.description}</p>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
