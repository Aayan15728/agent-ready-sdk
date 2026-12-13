import { defineConfig } from "tsup";
export default defineConfig([
  {
    entry: { index: "src/index.ts", "next/index": "src/next/index.ts", "next/markdown-route": "src/next/markdown-route.ts", "next/route": "src/next/markdown-route.ts", "node/index": "src/node/index.ts" },
    format: ["esm", "cjs"], dts: true, clean: true, external: ["next", "react"],
  },
  {
    entry: { "cli/index": "src/cli/index.ts" },
    format: ["esm"], banner: { js: "#!/usr/bin/env node" }, external: ["playwright"],
  },
]);
