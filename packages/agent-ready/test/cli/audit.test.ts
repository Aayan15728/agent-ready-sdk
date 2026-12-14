import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditProject, excludeGlobs, stripComments } from "../../src/cli/audit.js";
import { HOOK_BLOCK, hookFile, installHook, uninstallHook } from "../../src/cli/hooks.js";
import { main } from "../../src/cli/main.js";
import { cleanupFixtures, createTestIo, fixture, NEXT_PKG } from "./helpers.js";

afterAll(cleanupFixtures);

const WIRED_CONFIG = `import { withAgent } from "@aayan91/agent-ready/next";
export default withAgent({}, {
  siteUrl: "https://acme.dev",
  exclude: ["/dashboard/**"],
  // Turn off with robots: false or sitemap: false.
});
`;
const ROUTE = `export { GET, POST, OPTIONS } from "@aayan91/agent-ready/next/route";\n`;

function goodSite(extra: Record<string, string> = {}): string {
  return fixture({
    "package.json": NEXT_PKG,
    "next.config.ts": WIRED_CONFIG,
    "app/agent-ready/[[...path]]/route.ts": ROUTE,
    "app/layout.tsx": `export const metadata = { title: "Acme", description: "Notes for teams." };\nexport default function L({ children }) { return children; }\n`,
    "app/page.tsx": `export const metadata = { description: "Home" };\nexport default function P() { return <h1>Home</h1>; }\n`,
    "app/blog/[slug]/page.tsx": `import { notFound } from "next/navigation";\nexport async function generateMetadata() { return { description: "A post" }; }\nexport default function P() { notFound(); }\n`,
    "app/dashboard/page.tsx": `"use client";\nexport default function P() { return null; }\n`,
    "app/not-found.tsx": `export default function N() { return <h1>Not found</h1>; }\n`,
    "app/sitemap.ts": `export default function s() { return []; }\n`,
    "components/JsonLd.tsx": `export const J = () => <script type="application/ld+json" />;\n`,
    ...extra,
  });
}

const git = (cwd: string, ...args: string[]) =>
  spawnSync("git", ["-c", "user.email=t@t.t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });

describe("audit: code checks", () => {
  it("scores a well set-up Next.js project 100", () => {
    const a = auditProject(goodSite());
    expect(a.stack).toBe("next");
    expect(a.checks.filter((c) => c.status !== "pass")).toEqual([]);
    expect(a.score).toBe(100);
  });

  it("finds what a live scan can't: private pages, client pages, localhost siteUrl, missing descriptions", () => {
    const dir = goodSite({
      "next.config.ts": `import { withAgent } from "@aayan91/agent-ready/next";\nexport default withAgent({}, { siteUrl: "http://localhost:3000" });\n`,
      "app/(app)/settings/billing/page.tsx": `export default function P() { return null; }\n`,
      "app/pricing/page.tsx": `"use client";\nexport default function P() { return <h1>Pricing</h1>; }\n`,
    });
    const a = auditProject(dir);
    const byId = Object.fromEntries(a.checks.map((c) => [c.id, c]));
    expect(byId["site-url"]!.status).toBe("fail");
    expect(byId["site-url"]!.where).toEqual(["next.config.ts"]);
    // Route groups don't count as URL segments.
    expect(byId["private-pages"]!.detail).toContain("/settings/billing");
    expect(byId["private-pages"]!.detail).toContain("/dashboard");
    expect(byId["private-pages"]!.how).toContain(`"/settings/**"`);
    expect(byId["client-pages"]!.detail).toContain("/pricing");
    expect(byId["client-pages"]!.where).toEqual(["app/pricing/page.tsx"]);
    expect(byId.descriptions!.detail).toMatch(/2\/3 pages/);
    expect(a.score).toBeLessThan(80);
  });

  it("treats an env var siteUrl with a localhost fallback as a warning unless a production env file sets it", () => {
    const config = `import { withAgent } from "@aayan91/agent-ready/next";\nexport default withAgent({}, { siteUrl: process.env.SITE_URL ?? "http://localhost:3000", exclude: ["/dashboard/**"] });\n`;
    const warn = auditProject(goodSite({ "next.config.ts": config })).checks.find((c) => c.id === "site-url")!;
    expect(warn.status).toBe("warn");
    expect(warn.detail).toContain("SITE_URL");
    const ok = auditProject(goodSite({ "next.config.ts": config, ".env.production": "SITE_URL=https://acme.dev\n" })).checks.find((c) => c.id === "site-url")!;
    expect(ok.status).toBe("pass");
  });

  it("counts a generated sitemap as partial, unless turned off; comments don't count as options", () => {
    const dir = goodSite();
    writeFileSync(join(dir, "app/sitemap.ts"), "");
    const noOwn = fixture({ "package.json": NEXT_PKG, "next.config.ts": WIRED_CONFIG, "app/agent-ready/[[...path]]/route.ts": ROUTE, "app/page.tsx": "export default () => null;\n" });
    expect(auditProject(noOwn).checks.find((c) => c.id === "sitemap")!.points).toBe(7);
    const off = fixture({
      "package.json": NEXT_PKG,
      "next.config.ts": WIRED_CONFIG.replace("siteUrl", "sitemap: false, siteUrl"),
      "app/agent-ready/[[...path]]/route.ts": ROUTE,
      "app/page.tsx": "export default () => null;\n",
    });
    expect(auditProject(off).checks.find((c) => c.id === "sitemap")!.points).toBe(0);
  });

  it("flags dynamic pages that never call notFound()", () => {
    const a = auditProject(goodSite({ "app/docs/[id]/page.tsx": `export const metadata = { description: "x" };\nexport default function P() { return null; }\n` }));
    const nf = a.checks.find((c) => c.id === "not-found")!;
    expect(nf.status).toBe("warn");
    expect(nf.where).toContain("app/docs/[id]/page.tsx");
  });

  it("asks for setup when withAgent() is missing, with init as the auto-fix", () => {
    const a = auditProject(fixture({ "package.json": NEXT_PKG, "next.config.ts": "export default {};\n", "app/page.tsx": "export default () => null;\n" }));
    const setup = a.checks.find((c) => c.id === "setup")!;
    expect(setup.points).toBe(0);
    expect(setup.autoFix).toBe(true);
    expect(a.checks.find((c) => c.id === "site-url")!.status).toBe("skip");
  });

  it("audits the Node adapter setup", () => {
    const dir = fixture({
      "package.json": JSON.stringify({ name: "api", dependencies: { express: "5.0.0" } }),
      "server.js": `import { agentReady } from "@aayan91/agent-ready/node";\napp.use(agentReady({ siteUrl: "https://acme.dev" }));\n`,
    });
    const a = auditProject(dir);
    expect(a.stack).toBe("node");
    expect(a.score).toBe(100);
  });

  it("parses exclude globs and strips comments but not URLs", () => {
    expect(excludeGlobs(`withAgent(c, { exclude: ["/admin/**", 'account/*'] })`)).toEqual(["/admin/**", "/account/*"]);
    expect(stripComments(`// sitemap: false\nsiteUrl: "https://a.dev", /* x */ y`)).toBe(`\nsiteUrl: "https://a.dev",  y`);
  });
});

describe("audit command", () => {
  it("prints the table and the fixes, and exits 1 below --min", async () => {
    const dir = goodSite({ "app/pricing/page.tsx": `"use client";\nexport default () => null;\n` });
    const io = createTestIo({ cwd: dir });
    expect(await main(["audit", "--no-live", "--min", "99"], { io })).toBe(1);
    const t = io.text();
    expect(t).toContain("Code score");
    expect(t).toContain("Fix first");
    expect(t).toContain("app/pricing/page.tsx");
    expect(t).toContain("below --min 99");
  });

  it("--json gives the checks and fixes", async () => {
    const io = createTestIo({ cwd: goodSite() });
    expect(await main(["audit", "--no-live", "--json"], { io })).toBe(0);
    const json = JSON.parse(io.stdout) as { score: number; fixes: unknown[]; live: unknown };
    expect(json.score).toBe(100);
    expect(json.fixes).toEqual([]);
    expect(json.live).toBeNull();
  });

  it("points other projects at `check <url>`", async () => {
    const io = createTestIo({ cwd: fixture({ "README.md": "x" }) });
    expect(await main(["audit", "--no-live"], { io })).toBe(0);
    expect(io.text()).toContain("npx @aayan91/agent-ready check <url>");
  });

  describe("with a dev server", () => {
    let server: Server;
    let url: string;
    beforeAll(async () => {
      server = createServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html><head><title>x</title></head><body><h1>Hello</h1></body></html>");
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    it("says the server isn't running the set-up code instead of listing every SDK check", async () => {
      const io = createTestIo({ cwd: goodSite() });
      expect(await main(["audit", "--url", url, "--hook"], { io })).toBe(0);
      const t = io.text();
      expect(t).toMatch(/code 100\/100 .*live \d+\/100/);
      expect(t).toContain("Dev server isn't running this code");
      expect(t).not.toContain("Markdown via Accept header");
    });
  });
});

// Spawning git is slow on Windows: give these tests room.
describe("git hook", { timeout: 60_000 }, () => {
  const repo = () => {
    const dir = goodSite({ "app/pricing/page.tsx": `"use client";\nexport default () => null;\n` });
    git(dir, "init", "-q");
    return dir;
  };

  it("installs, is idempotent, keeps an existing hook and uninstalls cleanly", () => {
    const dir = repo();
    const file = hookFile(dir)!;
    writeFileSync(file, "#!/bin/sh\necho mine\n");
    expect(installHook(dir).status).toBe("installed");
    expect(installHook(dir).status).toBe("unchanged");
    const text = readFileSync(file, "utf8");
    expect(text).toContain("echo mine");
    expect(text).toContain(HOOK_BLOCK);
    // Windows has no executable bit; git for Windows runs the hook anyway.
    if (process.platform !== "win32") expect(statSync(file).mode & 0o111).toBeTruthy();
    expect(uninstallHook(dir).status).toBe("removed");
    expect(readFileSync(file, "utf8")).toBe("#!/bin/sh\necho mine\n");
    expect(uninstallHook(dir).status).toBe("absent");
  });

  it("removes a hook file it created alone", () => {
    const dir = repo();
    installHook(dir);
    uninstallHook(dir);
    expect(existsSync(hookFile(dir)!)).toBe(false);
  });

  it("runs the audit in the app's folder in a monorepo", () => {
    const dir = repo();
    const app = join(dir, "apps", "web");
    mkdirSync(app, { recursive: true });
    installHook(app);
    expect(readFileSync(hookFile(dir)!, "utf8")).toContain(`audit --hook --cwd "apps/web"`);
  });

  it("uses Husky's folder when core.hooksPath points at .husky/_", () => {
    const dir = repo();
    git(dir, "config", "core.hooksPath", ".husky/_");
    expect(hookFile(dir)).toBe(join(dir, ".husky", "post-commit"));
  });

  it("reports outside a git repo", async () => {
    const io = createTestIo({ cwd: fixture({ "README.md": "x" }) });
    expect(await main(["hooks", "install"], { io })).toBe(1);
    expect(io.text()).toContain("not in a git repository");
  });

  it("runs after a commit: prints the score and the change since the last commit", async () => {
    const dir = repo();
    const io = createTestIo({ cwd: dir });
    expect(await main(["hooks", "install"], { io })).toBe(0);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "one");
    // The hook calls `npx --no-install @aayan91/agent-ready audit --hook`; run that step directly.
    const first = createTestIo({ cwd: dir });
    await main(["audit", "--hook", "--no-live"], { io: first });
    expect(first.text()).toMatch(/agent-ready {2}code \d+\/100/);
    expect(first.text()).toContain("Pages render on the server");
    writeFileSync(join(dir, "app/pricing/page.tsx"), `export const metadata = { description: "Plans" };\nexport default () => null;\n`);
    const second = createTestIo({ cwd: dir });
    await main(["audit", "--hook", "--no-live"], { io: second });
    expect(second.text()).toMatch(/code 100\/100 \(\+\d+\)/);
    // Nothing written into the working tree.
    expect(git(dir, "status", "--porcelain").stdout).toBe(" M app/pricing/page.tsx\n");
  });

  it("init adds the hook unless --no-hooks", async () => {
    const a = repo();
    await main(["init", "--yes", "--cwd", a], { io: createTestIo({ cwd: a }), noInstall: true });
    expect(readFileSync(hookFile(a)!, "utf8")).toContain(HOOK_BLOCK);
    const b = repo();
    await main(["init", "--yes", "--no-hooks", "--cwd", b], { io: createTestIo({ cwd: b }), noInstall: true });
    expect(existsSync(hookFile(b)!)).toBe(false);
  });
});
