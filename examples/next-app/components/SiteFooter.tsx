import Link from "next/link";

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container site-footer__grid">
        <div>
          <p className="brand">Acme Notes</p>
          <p className="muted">Notes that keep up with your team.</p>
        </div>
        <nav aria-label="Footer">
          <ul>
            <li>
              <Link href="/blog">Blog</Link>
            </li>
            <li>
              <Link href="/docs/getting-started">Docs</Link>
            </li>
            <li>
              <Link href="/pricing">Pricing</Link>
            </li>
            <li>
              <a href="/llms.txt">llms.txt</a>
            </li>
          </ul>
        </nav>
        <p className="muted site-footer__legal">© 2026 Acme Notes, Inc. All rights reserved.</p>
      </div>
    </footer>
  );
}
