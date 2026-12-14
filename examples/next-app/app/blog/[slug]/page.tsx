import { AgentLinks } from "@aayan91/agent-ready/next";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { JsonLd } from "../../../components/JsonLd";
import { formatDate, getPost, posts } from "../../../lib/posts";
import { siteName, siteUrl } from "../../../lib/site";

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return posts.map((post) => ({ slug: post.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) return {};
  return {
    title: post.title,
    description: post.description,
    authors: [{ name: post.author }],
    alternates: { canonical: `/blog/${post.slug}` },
    openGraph: {
      type: "article",
      title: post.title,
      description: post.description,
      publishedTime: post.date,
      url: `/blog/${post.slug}`,
    },
  };
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) notFound();

  const path = `/blog/${post.slug}`;
  const others = posts.filter((p) => p.slug !== post.slug);

  return (
    <div className="container page">
      {/* <link rel="alternate" type="text/markdown" href=".../blog/<slug>.md"> in the document head */}
      <AgentLinks path={path} />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BlogPosting",
          headline: post.title,
          description: post.description,
          datePublished: post.date,
          author: { "@type": "Person", name: post.author },
          publisher: { "@type": "Organization", name: siteName, url: siteUrl },
          mainEntityOfPage: `${siteUrl}${path}`,
        }}
      />

      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link href="/">Home</Link> <span aria-hidden="true">/</span> <Link href="/blog">Blog</Link>
      </nav>

      <div className="post-layout">
        <article className="prose">
          <header>
            <h1>{post.title}</h1>
            <p className="muted">
              By {post.author} · <time dateTime={post.date}>{formatDate(post.date)}</time> ·{" "}
              {post.readingMinutes} min read
            </p>
          </header>
          {post.body()}
        </article>

        <aside className="post-aside" aria-label="More from the blog">
          <h2>More from the blog</h2>
          <ul>
            {others.map((p) => (
              <li key={p.slug}>
                <Link href={`/blog/${p.slug}`}>{p.title}</Link>
              </li>
            ))}
          </ul>
          <div className="card card--accent">
            <p>
              <strong>Try Acme Notes free</strong>
            </p>
            <p>Free for teams of up to three people.</p>
            <Link href="/pricing" className="button">
              Compare plans
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
