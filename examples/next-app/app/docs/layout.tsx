import Link from "next/link";
import type { ReactNode } from "react";

interface SidebarSection {
  title: string;
  items: { label: string; href?: string }[];
}

const sections: SidebarSection[] = [
  { title: "Introduction", items: [{ label: "Getting started", href: "/docs/getting-started" }] },
  { title: "Guides", items: [{ label: "Importing notes" }, { label: "Sharing a workspace" }, { label: "Templates" }] },
  { title: "Reference", items: [{ label: "CLI" }, { label: "Keyboard shortcuts" }, { label: "Sync protocol" }] },
];

export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="container docs-layout">
      <aside className="docs-sidebar" aria-label="Documentation">
        {sections.map((section) => (
          <div key={section.title}>
            <p className="docs-sidebar__title">{section.title}</p>
            <ul>
              {section.items.map((item) => (
                <li key={item.label}>
                  {item.href ? (
                    <Link href={item.href} aria-current="page">
                      {item.label}
                    </Link>
                  ) : (
                    <span className="muted" title="Coming soon">
                      {item.label}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </aside>
      <div className="docs-content">{children}</div>
    </div>
  );
}
