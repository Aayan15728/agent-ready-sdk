import type { Metadata } from "next";
import Link from "next/link";
import { formatDate, posts } from "../../lib/posts";

export const metadata: Metadata = {
  title: "Blog",
  description: "Product news, engineering deep dives and tips from the team behind Acme Notes.",
  alternates: { canonical: "/blog" },
};

export default function BlogIndexPage() {
  const sorted = [...posts].sort((a, b) => b.date.localeCompare(a.date));

  return (
    <div className="container page">
      <header className="page-header">
        <p className="eyebrow">Blog</p>
        <h1>Notes from the Acme Notes team</h1>
        <p className="lead">Product news, engineering deep dives and tips for getting more out of your notes.</p>
      </header>
      <ul className="post-list">
        {sorted.map((post) => (
          <li key={post.slug} className="card">
            <p className="muted">
              <time dateTime={post.date}>{formatDate(post.date)}</time> · {post.author} · {post.readingMinutes} min
              read
            </p>
            <h2>
              <Link href={`/blog/${post.slug}`}>{post.title}</Link>
            </h2>
            <p>{post.description}</p>
            <ul className="tags" aria-label="Tags">
              {post.tags.map((tag) => (
                <li key={tag}>{tag}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
