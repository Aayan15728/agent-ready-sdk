import type { Metadata } from "next";

// Excluded in next.config.ts (`exclude: ["/dashboard/**", "/dashboard"]`): no markdown version,
// not listed in llms.txt, and not in the sitemap.
export const metadata: Metadata = {
  title: "Dashboard",
  robots: { index: false, follow: false },
};

const stats = [
  { label: "Notes", value: "1,284" },
  { label: "Members", value: "7" },
  { label: "Edits this week", value: "312" },
  { label: "Storage used", value: "2.1 GB" },
];

export default function DashboardPage() {
  return (
    <div className="container page">
      <header className="page-header">
        <p className="eyebrow">Product team workspace</p>
        <h1>Dashboard</h1>
        <p className="lead">Private workspace overview. In a real app this page would sit behind authentication.</p>
      </header>
      <div className="stat-grid">
        {stats.map((stat) => (
          <div key={stat.label} className="card stat">
            <p className="muted">{stat.label}</p>
            <p className="stat__value">{stat.value}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
