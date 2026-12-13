"use client";

import { useEffect, useState } from "react";

/**
 * Deliberately client-rendered: the server HTML only contains a loading placeholder, and all of the
 * text below is created in the browser after hydration. agent-ready converts the server HTML, so the
 * markdown version of this page is nearly empty, and `agent-ready check` flags it. That is the point.
 */

interface Activity {
  who: string;
  what: string;
  note: string;
  minutesAgo: number;
}

function loadActivity(): Activity[] {
  return [
    { who: "Ana", what: "edited", note: "Q3 launch checklist", minutesAgo: 2 },
    { who: "Ben", what: "commented on", note: "Onboarding guide for new hires", minutesAgo: 9 },
    { who: "Chen", what: "created", note: "Customer interview: Fieldwork Studio", minutesAgo: 14 },
    { who: "Dana", what: "linked", note: "Pricing experiments to Q3 launch checklist", minutesAgo: 31 },
    { who: "Eli", what: "archived", note: "2025 offsite logistics", minutesAgo: 58 },
  ];
}

export default function ClientOnlyPage() {
  const [items, setItems] = useState<Activity[] | null>(null);

  useEffect(() => {
    setItems(loadActivity());
  }, []);

  if (!items) {
    return (
      <div className="container page" aria-busy="true">
        <p className="muted">Loading…</p>
      </div>
    );
  }

  return (
    <div className="container page">
      <header className="page-header">
        <p className="eyebrow">Workspace</p>
        <h1>Live activity feed</h1>
        <p className="lead">
          Everything your team changed in the last hour, updated in real time. This text is rendered in the
          browser after hydration, so it never appears in the server-rendered HTML.
        </p>
      </header>
      <ul className="activity">
        {items.map((item) => (
          <li key={`${item.who}-${item.note}`} className="card">
            <strong>{item.who}</strong> {item.what} <em>{item.note}</em>
            <span className="muted"> · {item.minutesAgo} min ago</span>
          </li>
        ))}
      </ul>
      <p>
        Agents that only read server HTML see none of this. Render important content on the server, or accept
        that its markdown version will be close to empty.
      </p>
    </div>
  );
}
