import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { planInit, runInit } from "../../src/cli/init.js";
import { cleanupFixtures, createTestIo, fixture, NEXT_PKG } from "./helpers.js";

afterAll(cleanupFixtures);

const read = (dir: string, rel: string) => readFileSync(join(dir, rel), "utf8");

/**
 * Evaluate a generated next.config by swapping "agent-ready/next" for a stub whose withAgent tags the config.
 * Proves the output is syntactically valid and actually calls withAgent(config, options).
 */
async function evaluateConfig(dir: string, rel: string): Promise<Record<string, unknown>> {
  const stub = join(dir, "__stub.mjs");
  writeFileSync(stub, "export const withAgent = (config, options) => ({ ...config, __agentOptions: options });\n");
  const stubCjs = join(dir, "__stub.cjs");
  writeFileSync(stubCjs, "exports.withAgent = (config, options) => ({ ...config, __agentOptions: options });\n");
  const src = read(dir, rel);
  if (rel.endsWith(".cjs") || src.includes("require(\"agent-ready/next\")")) {
    const code = src.replace(`require("agent-ready/next")`, `require(${JSON.stringify(stubCjs)})`);
    const mod = { exports: {} as unknown };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function("module", "exports", "require", "process", code)(mod, mod.exports, (id: string) =>
      id === stubCjs ? { withAgent: (c: object, o: object) => ({ ...c, __agentOptions: o }) } : {},
    process);
    return mod.exports as Record<string, unknown>;
  }
  const ext = rel.endsWith(".ts") || rel.endsWith(".mts") ? ".ts" : ".mjs";
  const out = join(dir, `__eval_${Math.random().toString(36).slice(2)}${ext}`);
  writeFileSync(out, src.replace(`"agent-ready/next"`, JSON.stringify(pathToFileURL(stub).href)));
  const mod = (await import(/* @vite-ignore */ pathToFileURL(out).href)) as { default: Record<string, unknown> };
  return mod.default;
}

const TS_DEFAULT = `import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  reactStrictMode: true,
};

export default nextConfig;
`;

describe("init: next.config shapes", () => {
  it("wraps `export default nextConfig;` in next.config.ts and creates the routes", async () => {
    const dir = fixture({ "package.json": NEXT_PKG, "tsconfig.json": "{}", "app/page.tsx": "", "next.config.ts": TS_DEFAULT });
    const io = createTestIo({ cwd: dir });
    expect(await runInit({ cwd: dir, yes: true }, io)).toBe(0);
    expect(io.prompts).toEqual([]);

    expect(read(dir, "app/agent-ready/[[...path]]/route.ts")).toContain(
      `export { GET } from "agent-ready/next/markdown-route";`,
    );
    expect(read(dir, "app/llms.txt/route.ts")).toBe(
      `import { llmsTxt } from "agent-ready/next";\n\nexport const GET = llmsTxt({ title: "my-site" });\n`,
    );
    expect(read(dir, "app/llms-full.txt/route.ts")).toContain(`llmsFullTxt({ title: "my-site" })`);

    const config = read(dir, "next.config.ts");
    expect(config).toContain(`import type { NextConfig } from "next";\nimport { withAgent } from "agent-ready/next";\n`);
    expect(config).toContain("export default withAgent(nextConfig, {\n");
    expect(config).toContain("// TODO: set NEXT_PUBLIC_SITE_URL");
    expect(config).toContain(`siteUrl: process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000",`);

    const evaluated = await evaluateConfig(dir, "next.config.ts");
    expect(evaluated.reactStrictMode).toBe(true);
    expect(evaluated.__agentOptions).toEqual({ siteUrl: process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000" });
    expect(io.text()).toContain("Install the package: npm install agent-ready");
  });

  it("wraps an inline `export default { ... }` object in next.config.mjs", async () => {
    const dir = fixture({
      "package.json": NEXT_PKG,
      "app/page.jsx": "",
      "next.config.mjs": `// @ts-check\n\nexport default {\n  images: { domains: ["a.com"] },\n  webpack(config) {\n    config.module.rules.push({ test: /\\.svg$/, use: "x" });\n    return config;\n  },\n};\n`,
    });
    expect(await runInit({ cwd: dir, yes: true, siteUrl: "https://example.com/" }, createTestIo())).toBe(0);
    const config = read(dir, "next.config.mjs");
    expect(config.startsWith(`// @ts-check\nimport { withAgent } from "agent-ready/next";\n`)).toBe(true);
    expect(config).toContain(`export default withAgent({\n  images:`);
    expect(config).toContain(`}, {\n  siteUrl: "https://example.com",\n});\n`);
    expect(config).not.toContain("TODO");
    const evaluated = await evaluateConfig(dir, "next.config.mjs");
    expect(evaluated.images).toEqual({ domains: ["a.com"] });
    expect(evaluated.__agentOptions).toEqual({ siteUrl: "https://example.com" });
    // JS project → JS route files
    expect(existsSync(join(dir, "app/llms.txt/route.js"))).toBe(true);
  });

  it("wraps `module.exports = nextConfig` in next.config.js with require()", async () => {
    const dir = fixture({
      "package.json": NEXT_PKG,
      "app/page.js": "",
      "next.config.js": `/** @type {import('next').NextConfig} */\nconst nextConfig = {\n  output: "standalone",\n}\n\nmodule.exports = nextConfig\n`,
    });
    expect(await runInit({ cwd: dir, yes: true }, createTestIo())).toBe(0);
    const config = read(dir, "next.config.js");
    expect(config.startsWith(`const { withAgent } = require("agent-ready/next");\n\n/** @type`)).toBe(true);
    expect(config).toContain("module.exports = withAgent(nextConfig, {\n");
    const evaluated = await evaluateConfig(dir, "next.config.js");
    expect(evaluated.output).toBe("standalone");
    expect(evaluated.__agentOptions).toBeTruthy();
  });

  it("wraps `module.exports = { ... }` in next.config.cjs", async () => {
    const dir = fixture({
      "package.json": NEXT_PKG,
      "src/app/page.js": "",
      "next.config.cjs": `"use strict";\nmodule.exports = {\n  basePath: "/docs",\n};\n`,
    });
    expect(await runInit({ cwd: dir, yes: true }, createTestIo())).toBe(0);
    const config = read(dir, "next.config.cjs");
    expect(config.startsWith(`"use strict";\nconst { withAgent } = require("agent-ready/next");`)).toBe(true);
    const evaluated = await evaluateConfig(dir, "next.config.cjs");
    expect(evaluated.basePath).toBe("/docs");
    // src/app is detected
    expect(existsSync(join(dir, "src/app/agent-ready/[[...path]]/route.js"))).toBe(true);
  });

  it("wraps plugin calls and `satisfies` expressions", async () => {
    const dir = fixture({
      "package.json": NEXT_PKG,
      "tsconfig.json": "{}",
      "app/page.tsx": "",
      "next.config.ts": `import type { NextConfig } from "next";\nconst withX = (c: NextConfig): NextConfig => ({ ...c, x: 1 } as NextConfig);\n\nexport default withX({\n  poweredByHeader: false,\n} satisfies NextConfig)\n`,
    });
    expect(await runInit({ cwd: dir, yes: true }, createTestIo())).toBe(0);
    const config = read(dir, "next.config.ts");
    expect(config).toContain("export default withAgent(withX({\n  poweredByHeader: false,\n} satisfies NextConfig), {");
    const evaluated = await evaluateConfig(dir, "next.config.ts");
    expect(evaluated.poweredByHeader).toBe(false);
    expect(evaluated.x).toBe(1);
  });

  it("skips a config that is already wrapped", async () => {
    const wrapped = `import { withAgent } from "agent-ready/next";\nexport default withAgent({}, { siteUrl: "https://a.com" });\n`;
    const dir = fixture({ "package.json": NEXT_PKG, "app/page.js": "", "next.config.mjs": wrapped });
    const plan = planInit({ cwd: dir });
    expect(plan.changes.map((c) => c.rel)).not.toContain("next.config.mjs");
    expect(plan.done.some((d) => d.startsWith("next.config.mjs"))).toBe(true);
    await runInit({ cwd: dir, yes: true }, createTestIo());
    expect(read(dir, "next.config.mjs")).toBe(wrapped);
  });

  it("creates next.config.ts when there is none (TypeScript project)", async () => {
    const dir = fixture({ "package.json": NEXT_PKG, "tsconfig.json": "{}", "app/page.tsx": "" });
    expect(await runInit({ cwd: dir, yes: true, siteUrl: "https://x.dev" }, createTestIo())).toBe(0);
    const config = read(dir, "next.config.ts");
    expect(config).toContain(`const nextConfig: NextConfig = {};`);
    expect((await evaluateConfig(dir, "next.config.ts")).__agentOptions).toEqual({ siteUrl: "https://x.dev" });
  });

  it("creates next.config.mjs when there is none (JavaScript project)", async () => {
    const dir = fixture({ "package.json": NEXT_PKG, "app/page.js": "" });
    await runInit({ cwd: dir, yes: true }, createTestIo());
    expect(existsSync(join(dir, "next.config.mjs"))).toBe(true);
    expect(existsSync(join(dir, "next.config.ts"))).toBe(false);
  });

  it("does not wrap a function config and prints manual instructions", async () => {
    const src = `module.exports = (phase) => ({ distDir: phase })\n`;
    const dir = fixture({ "package.json": NEXT_PKG, "app/page.js": "", "next.config.js": src });
    const io = createTestIo();
    expect(await runInit({ cwd: dir, yes: true }, io)).toBe(0);
    expect(read(dir, "next.config.js")).toBe(src);
    expect(io.text()).toContain("Could not update next.config.js automatically");
    expect(io.text()).toContain("withAgent(nextConfig, {");

    const src2 = `function config(phase) { return {}; }\nexport default config;\n`;
    const dir2 = fixture({ "package.json": NEXT_PKG, "app/page.js": "", "next.config.mjs": src2 });
    const plan = planInit({ cwd: dir2 });
    expect(plan.changes.map((c) => c.rel)).not.toContain("next.config.mjs");
    expect(plan.warnings.join()).toContain("function");
  });
});

describe("init: idempotency and safety", () => {
  it("second run reports already set up and changes nothing", async () => {
    const dir = fixture({ "package.json": NEXT_PKG, "tsconfig.json": "{}", "app/page.tsx": "", "next.config.ts": TS_DEFAULT });
    await runInit({ cwd: dir, yes: true }, createTestIo());
    const snapshot = ["next.config.ts", "app/llms.txt/route.ts", "app/agent-ready/[[...path]]/route.ts"].map((f) =>
      read(dir, f),
    );
    const io = createTestIo();
    expect(await runInit({ cwd: dir }, io)).toBe(0);
    expect(io.text()).toContain("already set up");
    expect(io.prompts).toEqual([]);
    expect(planInit({ cwd: dir }).changes).toEqual([]);
    expect(["next.config.ts", "app/llms.txt/route.ts", "app/agent-ready/[[...path]]/route.ts"].map((f) => read(dir, f))).toEqual(
      snapshot,
    );
  });

  it("leaves customized agent-ready route files alone", async () => {
    const custom = `import { llmsTxt } from "agent-ready/next";\nexport const GET = llmsTxt({ title: "Custom", routes: ["/"] });\n`;
    const dir = fixture({ "package.json": NEXT_PKG, "app/page.js": "", "app/llms.txt/route.js": custom });
    const plan = planInit({ cwd: dir });
    expect(plan.changes.map((c) => c.rel)).not.toContain("app/llms.txt/route.js");
    expect(plan.changes.map((c) => c.rel)).not.toContain("app/llms.txt/route.ts");
  });

  it("never overwrites a foreign file under --yes; shows a diff and overwrites only when confirmed", async () => {
    const foreign = `export function GET() {\n  return new Response("hand written");\n}\n`;
    const dir = fixture({ "package.json": NEXT_PKG, "tsconfig.json": "{}", "app/page.tsx": "", "app/llms.txt/route.ts": foreign });

    const yesIo = createTestIo();
    await runInit({ cwd: dir, yes: true }, yesIo);
    expect(read(dir, "app/llms.txt/route.ts")).toBe(foreign);
    expect(yesIo.text()).toContain("app/llms.txt/route.ts already exists with different content");

    const io = createTestIo({ answer: "y" });
    expect(await runInit({ cwd: dir }, io)).toBe(0);
    expect(io.text()).toContain("app/llms.txt/route.ts (overwrite (existing file differs))");
    expect(io.text()).toContain(`-  return new Response("hand written");`);
    expect(read(dir, "app/llms.txt/route.ts")).toContain("llmsTxt(");
  });

  it("warns and skips when public/llms.txt exists", () => {
    const dir = fixture({ "package.json": NEXT_PKG, "app/page.js": "", "public/llms.txt": "# Hi\n" });
    const plan = planInit({ cwd: dir });
    expect(plan.changes.some((c) => c.rel.startsWith("app/llms.txt/"))).toBe(false);
    expect(plan.changes.some((c) => c.rel.startsWith("app/llms-full.txt/"))).toBe(true);
    expect(plan.warnings.join()).toContain("public/llms.txt");
  });
});

describe("init: diff output and prompt", () => {
  it("prints a unified diff of every change and writes nothing when declined", async () => {
    const dir = fixture({ "package.json": NEXT_PKG, "tsconfig.json": "{}", "app/page.tsx": "", "next.config.ts": TS_DEFAULT });
    const io = createTestIo({ answer: "n" });
    expect(await runInit({ cwd: dir }, io)).toBe(1);
    expect(io.prompts).toEqual(["Apply? (y/N) "]);
    const out = io.text();
    expect(out).toContain("--- /dev/null\n+++ b/app/llms.txt/route.ts\n@@ -0,0 +1,3 @@\n+import { llmsTxt } from \"agent-ready/next\";");
    expect(out).toContain("+++ b/app/agent-ready/[[...path]]/route.ts");
    expect(out).toContain("+++ b/app/llms-full.txt/route.ts");
    expect(out).toContain("--- a/next.config.ts\n+++ b/next.config.ts\n@@ -1,8 +1,12 @@");
    expect(out).toContain("-export default nextConfig;\n+export default withAgent(nextConfig, {");
    expect(out).toContain(" import type { NextConfig } from \"next\";\n+import { withAgent } from \"agent-ready/next\";");
    expect(out).toContain("Aborted");
    expect(existsSync(join(dir, "app/llms.txt"))).toBe(false);
    expect(read(dir, "next.config.ts")).toBe(TS_DEFAULT);
  });

  it("an empty answer means no; 'yes' applies", async () => {
    const dir = fixture({ "package.json": NEXT_PKG, "app/page.js": "" });
    expect(await runInit({ cwd: dir }, createTestIo({ answer: "" }))).toBe(1);
    expect(existsSync(join(dir, "next.config.mjs"))).toBe(false);
    expect(await runInit({ cwd: dir }, createTestIo({ answer: "YES" }))).toBe(0);
    expect(existsSync(join(dir, "next.config.mjs"))).toBe(true);
  });

  it("colors the diff only when color is enabled", async () => {
    const dir = fixture({ "package.json": NEXT_PKG, "app/page.js": "" });
    const plain = createTestIo({ answer: "n" });
    await runInit({ cwd: dir }, plain);
    expect(plain.stdout).not.toContain("\u001b[");
    const colored = createTestIo({ answer: "n", color: true });
    await runInit({ cwd: dir }, colored);
    expect(colored.stdout).toContain("\u001b[32m+");
  });
});

describe("init: errors", () => {
  it("fails without package.json", async () => {
    const dir = fixture({ "README.md": "" });
    const io = createTestIo();
    expect(await runInit({ cwd: dir, yes: true }, io)).toBe(1);
    expect(io.stderr).toContain("No package.json");
  });

  it("fails when next is not a dependency", async () => {
    const dir = fixture({ "package.json": JSON.stringify({ name: "x" }), "app/page.js": "" });
    const io = createTestIo();
    expect(await runInit({ cwd: dir, yes: true }, io)).toBe(1);
    expect(io.stderr).toContain(`"next"`);
  });

  it("explains that the Pages Router is not supported", async () => {
    const dir = fixture({ "package.json": NEXT_PKG, "pages/index.js": "" });
    const io = createTestIo();
    expect(await runInit({ cwd: dir, yes: true }, io)).toBe(1);
    expect(io.stderr).toContain("App Router");
  });

  it("rejects an invalid --site-url", async () => {
    const dir = fixture({ "package.json": NEXT_PKG, "app/page.js": "" });
    const io = createTestIo();
    expect(await runInit({ cwd: dir, yes: true, siteUrl: "example.com" }, io)).toBe(1);
    expect(io.stderr).toContain("--site-url");
  });
});
