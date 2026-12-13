"use client";

import { useState } from "react";

/**
 * A fake consent banner. It is server-rendered on every page on purpose: it is exactly the kind of
 * boilerplate the markdown converter has to strip out.
 */
export function CookieBanner() {
  const [open, setOpen] = useState(true);
  if (!open) return null;

  return (
    <div className="cookie-banner" role="region" aria-label="Cookie consent">
      <p>
        We use cookies to remember your preferences and measure traffic. You can change your choice at any time.
      </p>
      <div className="cookie-banner__actions">
        <button type="button" className="button button--ghost" onClick={() => setOpen(false)}>
          Reject all
        </button>
        <button type="button" className="button" onClick={() => setOpen(false)}>
          Accept all cookies
        </button>
      </div>
    </div>
  );
}
