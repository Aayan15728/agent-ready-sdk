import { createRequire } from "node:module";
import { delimiter, join } from "node:path";

/** The tiny slice of the Playwright API we use (playwright is an optional, untyped dependency). */
interface PwPage {
  goto(url: string, opts: { waitUntil: string; timeout: number }): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
}
interface PwBrowser {
  newContext(opts: { userAgent: string }): Promise<{ newPage(): Promise<PwPage> }>;
  close(): Promise<void>;
}
export interface PlaywrightLike {
  chromium: { launch(opts: { headless: boolean }): Promise<PwBrowser> };
}

export type PlaywrightLoader = () => Promise<PlaywrightLike | null>;

function isPlaywright(mod: unknown): mod is PlaywrightLike {
  const m = mod as { chromium?: { launch?: unknown }; default?: unknown } | null;
  return Boolean(m && m.chromium && typeof m.chromium.launch === "function");
}

/**
 * Load playwright if it is installed: first a normal import (project dependency), then the NODE_PATH
 * directories (global installs), which ESM `import()` ignores.
 */
export const loadPlaywright: PlaywrightLoader = async () => {
  const name = "playwright";
  try {
    const mod: unknown = await import(/* @vite-ignore */ name);
    if (isPlaywright(mod)) return mod;
    const def = (mod as { default?: unknown }).default;
    if (isPlaywright(def)) return def;
  } catch {
    // not resolvable from here
  }
  const dirs = (process.env.NODE_PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    try {
      const mod: unknown = createRequire(join(dir, "noop.js"))(name);
      if (isPlaywright(mod)) return mod;
    } catch {
      // try next
    }
  }
  return null;
};

export type RenderResult = { ok: true; text: string } | { ok: false; reason: string };

/** innerText of the page body after JS ran, or a reason why it could not be rendered. */
export async function renderedText(
  pw: PlaywrightLike,
  url: string,
  opts: { timeout: number; userAgent: string },
): Promise<RenderResult> {
  let browser: PwBrowser | undefined;
  try {
    browser = await pw.chromium.launch({ headless: true });
    const context = await browser.newContext({ userAgent: opts.userAgent });
    const page = await context.newPage();
    try {
      await page.goto(url, { waitUntil: "networkidle", timeout: opts.timeout });
    } catch {
      // networkidle can time out on chatty pages; fall back to whatever has rendered.
      await page.goto(url, { waitUntil: "load", timeout: opts.timeout });
    }
    const text = await page.evaluate(() => (document.body ? document.body.innerText : ""));
    return { ok: true, text };
  } catch (err) {
    const msg = err instanceof Error ? err.message.split("\n")[0]! : String(err);
    return { ok: false, reason: msg.slice(0, 160) };
  } finally {
    await browser?.close().catch(() => undefined);
  }
}
