import Link from "next/link";

const links = [
  { href: "/", label: "Product" },
  { href: "/blog", label: "Blog" },
  { href: "/docs/getting-started", label: "Docs" },
  { href: "/pricing", label: "Pricing" },
];

export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="container site-header__inner">
        <Link href="/" className="brand" aria-label="Acme Notes home">
          <span className="brand__mark" aria-hidden="true">
            A
          </span>
          Acme Notes
        </Link>
        <nav aria-label="Main">
          <ul className="nav-links">
            {links.map((link) => (
              <li key={link.href}>
                <Link href={link.href}>{link.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="site-header__actions">
          <Link href="/dashboard" className="nav-signin">
            Sign in
          </Link>
          <Link href="/pricing" className="button">
            Start free trial
          </Link>
        </div>
      </div>
    </header>
  );
}
