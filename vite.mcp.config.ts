import { defineConfig } from "vite";

// The MCP server (`src/mcp`), as one file for Node with everything it needs in it: the
// core, the module abstractions (`import.meta.glob` in `core/pdlib.ts`) and its packages.
export default defineConfig({
  build: {
    ssr: "src/mcp/main.ts",
    outDir: "dist-mcp",
    target: "node20",
    rollupOptions: { output: { entryFileNames: "gridelle-mcp.js" } },
  },
  ssr: { noExternal: true },
});
