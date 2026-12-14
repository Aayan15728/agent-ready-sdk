/**
 * Preview page at /agent-ready/.preview: what agents get from every page, side by side with the HTML.
 * On in development, off in production unless `preview: true`. Read-only; everything it shows is public.
 */
import { context, resolvePaths } from "./llms.js";
import { isExcluded } from "./config.js";
import { mapLimit } from "./http.js";
import type { ResolvedAgentReadyOptions } from "./types.js";

export function previewEnabled(config: ResolvedAgentReadyOptions): boolean {
  return config.preview ?? process.env.NODE_ENV !== "production";
}

interface PageRow {
  path: string;
  status: number;
  source: string;
  tokens: number;
  htmlBytes: number;
  mdBytes: number;
  ms: number;
  title: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

async function inspect(origin: string, basePath: string, path: string): Promise<PageRow & { markdown: string }> {
  const url = `${origin}${basePath}${path}`;
  const t0 = performance.now();
  const [md, html] = await Promise.all([
    fetch(url, { headers: { accept: "text/markdown", "user-agent": "agent-ready-preview" } }),
    fetch(url, { headers: { accept: "text/html", "user-agent": "agent-ready-preview" } }),
  ]);
  const markdown = await md.text();
  const htmlText = await html.text();
  const title = /^title:\s*"?(.*?)"?\s*$/m.exec(markdown)?.[1] ?? path;
  return {
    path,
    status: md.status,
    source: md.headers.get("x-markdown-source") ?? (md.ok ? "converted" : "none"),
    tokens: Number(md.headers.get("x-markdown-tokens") ?? Math.round(markdown.length / 4)),
    htmlBytes: Buffer.byteLength(htmlText),
    mdBytes: Buffer.byteLength(markdown),
    ms: Math.round(performance.now() - t0),
    title,
    markdown,
  };
}

/** Converted pages with very little text usually render their content in the browser only. */
const thin = (r: PageRow) => r.status === 200 && r.source === "converted" && r.tokens < 150;
const kb = (n: number) => (n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
const saved = (r: PageRow) => (r.htmlBytes ? `${Math.max(0, Math.round((1 - r.mdBytes / r.htmlBytes) * 100))}%` : "–");

export async function servePreview(request: Request, config: ResolvedAgentReadyOptions): Promise<Response> {
  if (!previewEnabled(config)) return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const ctx = context(request);
  const selected = new URL(request.url).searchParams.get("path");
  const base = `${ctx.basePath}/agent-ready/.preview`;
  let body: string;

  // Only plain page paths: no "//host", no query (which could nest the preview), no internal or excluded pages.
  const safe =
    selected !== null &&
    /^\/(?!\/)[^\s?#\\]*$/.test(selected) &&
    !selected.split("/").includes("..") &&
    !isExcluded(selected.replace(/\/+$/, "") || "/", config.exclude);
  if (selected && safe) {
    const row = await inspect(ctx.origin, ctx.basePath, selected);
    const mdUrl = config.markdown.suffix ? `${ctx.basePath}${selected === "/" ? "/index" : selected}.md` : `${ctx.basePath}${selected}`;
    body = `
      <header class="bar">
        <a class="back" href="${esc(base)}">← All pages</a>
        <h1>${esc(row.title)}</h1>
        <div class="stats">
          <span class="pill ${row.source === "hand-written" ? "pill--hand" : ""}">${esc(row.source)}</span>
          <span><b>${row.tokens.toLocaleString("en-US")}</b> tokens</span>
          <span>${kb(row.htmlBytes)} HTML → <b>${kb(row.mdBytes)}</b> markdown (${saved(row)} smaller)</span>
          <a href="${esc(mdUrl)}" target="_blank" rel="noreferrer">Open raw ↗</a>
          <button type="button" id="copy">Copy markdown</button>
        </div>
      </header>
      <main class="split">
        <section><h2>What people see</h2><iframe src="${esc(ctx.basePath + selected)}" title="HTML page"></iframe></section>
        <section><h2>What agents get</h2><pre id="md">${esc(row.markdown)}</pre></section>
      </main>
      <script>document.getElementById("copy").onclick=async(e)=>{await navigator.clipboard.writeText(document.getElementById("md").textContent);e.target.textContent="Copied";setTimeout(()=>e.target.textContent="Copy markdown",1500)}</script>`;
  } else {
    const paths = await resolvePaths(ctx, undefined);
    const rows = await mapLimit(paths, 5, (p) => inspect(ctx.origin, ctx.basePath, p));
    const totalTokens = rows.reduce((n, r) => n + (r.status === 200 ? r.tokens : 0), 0);
    const hand = rows.filter((r) => r.source === "hand-written").length;
    const failing = rows.filter((r) => r.status !== 200).length;
    const thinCount = rows.filter(thin).length;
    body = `
      <header class="bar">
        <h1>Agent preview</h1>
        <p class="lead">${rows.length} pages · ${totalTokens.toLocaleString("en-US")} tokens in total · ${hand} hand-written · ${
          failing ? `<span class="bad">${failing} without markdown</span>` : "every page has markdown"
        }${thinCount ? ` · <span class="warn">${thinCount} thin (check they render on the server)</span>` : ""}</p>
      </header>
      <main>
        <table>
          <thead><tr><th>Page</th><th>Source</th><th class="num">Tokens</th><th class="num">HTML</th><th class="num">Markdown</th><th class="num">Smaller</th><th class="num">Time</th></tr></thead>
          <tbody>${rows
            .map(
              (r) => `<tr>
              <td><a href="${esc(base)}?path=${encodeURIComponent(r.path)}"><span class="path">${esc(r.path)}</span><span class="title">${esc(r.title)}</span></a></td>
              <td>${r.status === 200 ? `<span class="pill ${r.source === "hand-written" ? "pill--hand" : ""}">${esc(r.source)}</span>${thin(r) ? ` <span class="pill pill--warn" title="Very little text in the HTML. The page may render its content in the browser only.">thin</span>` : ""}` : `<span class="bad">HTTP ${r.status}</span>`}</td>
              <td class="num">${r.tokens.toLocaleString("en-US")}</td>
              <td class="num">${kb(r.htmlBytes)}</td>
              <td class="num">${kb(r.mdBytes)}</td>
              <td class="num">${saved(r)}</td>
              <td class="num">${r.ms} ms</td>
            </tr>`,
            )
            .join("")}</tbody>
        </table>
        <p class="hint">Hand-write a page: <code>npx @aayan91/agent-ready pages ${esc(ctx.origin)} --only /pricing</code>, edit <code>${esc(config.markdown.dir ?? "agent")}/pricing.md</code> and set <code>markdown: { dir: "${esc(config.markdown.dir ?? "agent")}" }</code>.</p>
      </main>`;
  }

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Agent preview · ${esc(config.siteName)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}

const CSS = `
:root{--bg:#fafafa;--fg:#171717;--muted:#737373;--line:#e5e5e5;--card:#fff;--accent:#0a7cff;--hand:#7c3aed;--bad:#dc2626;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#0a0a0a;--fg:#ededed;--muted:#a1a1a1;--line:#262626;--card:#111;--accent:#4ea1ff;--hand:#a78bfa;--bad:#f87171}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.bar{padding:20px 24px;border-bottom:1px solid var(--line);background:var(--card)}
h1{font-size:20px;margin:0 0 4px;letter-spacing:-.01em}.lead{margin:0;color:var(--muted)}.back{font-size:13px}
.stats{display:flex;flex-wrap:wrap;gap:16px;align-items:center;color:var(--muted);margin-top:8px}.stats b{color:var(--fg)}
button{font:inherit;padding:4px 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);cursor:pointer}
main{padding:24px}table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:8px;overflow:hidden}
th,td{padding:10px 14px;border-bottom:1px solid var(--line);text-align:left;vertical-align:middle}th{font-size:12px;font-weight:500;color:var(--muted)}
tr:last-child td{border-bottom:0}.num{text-align:right;font-variant-numeric:tabular-nums}
.path{display:block;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}.title{display:block;color:var(--muted);font-size:12px}
.pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;border:1px solid var(--line);color:var(--muted)}
.pill--hand{color:var(--hand);border-color:currentColor}.bad{color:var(--bad)}.warn,.pill--warn{color:#b45309}.pill--warn{border-color:currentColor}
.hint{color:var(--muted);margin-top:16px}code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;background:var(--card);border:1px solid var(--line);padding:1px 5px;border-radius:4px}
.split{display:grid;grid-template-columns:1fr 1fr;gap:16px;padding:16px;height:calc(100vh - 120px)}
.split section{display:flex;flex-direction:column;min-height:0}h2{font-size:12px;font-weight:500;color:var(--muted);margin:0 0 8px;text-transform:uppercase;letter-spacing:.04em}
iframe,pre{flex:1;width:100%;border:1px solid var(--line);border-radius:8px;background:var(--card);margin:0}
pre{padding:16px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:12.5px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace}
@media (max-width:900px){.split{grid-template-columns:1fr;height:auto}iframe,pre{height:70vh}}
`;
