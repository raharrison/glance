import fs from "node:fs";
import { defineConfig, type Plugin } from "vite";

/**
 * `virtual:material-icons`: the parts of material-icon-theme's manifest that icons.ts uses, built
 * once here instead of bundling the whole 450 KB manifest: keys lowercased, icon ids resolved to
 * SVG file names, no light / high-contrast / language variants. Open folders are listed only where
 * their icon is not simply the closed one plus "-open".
 */
function materialIcons(): Plugin {
  const id = "virtual:material-icons";
  return {
    name: "material-icons",
    resolveId: (source) => (source === id ? "\0" + id : undefined),
    load(resolved) {
      if (resolved !== "\0" + id) return;
      const m = JSON.parse(fs.readFileSync("node_modules/material-icon-theme/dist/material-icons.json", "utf8"));
      const file = (icon: string) => {
        const p: string | undefined = m.iconDefinitions[icon]?.iconPath;
        return p ? p.slice(p.lastIndexOf("/") + 1, -4) : "file";
      };
      const table = (o: Record<string, string>) =>
        Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), file(v)]));
      const folderNamesOpen = Object.fromEntries(
        Object.entries<string>(m.folderNamesExpanded)
          .filter(([k, v]) => file(v) !== file(m.folderNames[k]) + "-open")
          .map(([k, v]) => [k.toLowerCase(), file(v)]),
      );
      const icons = {
        file: file(m.file),
        folder: file(m.folder),
        folderOpen: file(m.folderExpanded),
        fileNames: table(m.fileNames),
        fileExtensions: table(m.fileExtensions),
        folderNames: table(m.folderNames),
        folderNamesOpen,
      };
      // a JSON string parses faster than the same data as an object literal
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(icons))});`;
    },
  };
}

/**
 * main.ts imports the app (`./app`) only once the settings are in. A modulepreload link for the app
 * chunk and what it imports lets the webview fetch and compile them meanwhile (build only).
 */
function preloadApp(): Plugin {
  return {
    name: "preload-app",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const bundle = ctx.bundle;
        if (!bundle) return;
        const app = Object.values(bundle).find((c) => c.type === "chunk" && c.isDynamicEntry && c.name === "app");
        if (!app || app.type !== "chunk") return;
        // (not the entry: its script tag loads it already)
        const files = [app.fileName, ...app.imports].filter((f) => !(bundle[f]?.type === "chunk" && bundle[f].isEntry));
        return files.map((f) => ({
          tag: "link",
          attrs: { rel: "modulepreload", crossorigin: true, href: `/${f}` },
          injectTo: "head" as const,
        }));
      },
    },
  };
}

export default defineConfig({
  clearScreen: false,
  plugins: [materialIcons(), preloadApp()],
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  build: { target: "es2022", chunkSizeWarningLimit: 5000 },
});
