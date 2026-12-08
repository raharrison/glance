// File/folder icons from material-icon-theme (MIT), resolved like VS Code does.
import manifest from "material-icon-theme/dist/material-icons.json";

const urls = import.meta.glob("/node_modules/material-icon-theme/icons/*.svg", {
  query: "?url",
  import: "default",
  eager: true,
}) as Record<string, string>;

const byFile = new Map<string, string>();
for (const [p, u] of Object.entries(urls)) byFile.set(p.slice(p.lastIndexOf("/") + 1, -4), u);

type Manifest = {
  iconDefinitions: Record<string, { iconPath: string }>;
  fileNames: Record<string, string>;
  fileExtensions: Record<string, string>;
  folderNames: Record<string, string>;
  folderNamesExpanded: Record<string, string>;
  file: string;
  folder: string;
  folderExpanded: string;
};
const m = manifest as unknown as Manifest;

const lower = (o: Record<string, string>) => {
  const r = new Map<string, string>();
  for (const k in o) r.set(k.toLowerCase(), o[k]);
  return r;
};
const fileNames = lower(m.fileNames);
const fileExts = lower(m.fileExtensions);
const folderNames = lower(m.folderNames);
const folderOpen = lower(m.folderNamesExpanded);

function urlFor(id: string): string {
  const def = m.iconDefinitions[id];
  const name = def ? def.iconPath.slice(def.iconPath.lastIndexOf("/") + 1, -4) : "file";
  return byFile.get(name) ?? byFile.get("file")!;
}

const fileCache = new Map<string, string>();
export function fileIcon(name: string): string {
  const n = name.toLowerCase();
  let url = fileCache.get(n);
  if (url) return url;
  let id = fileNames.get(n);
  // try the longest compound extension first: "a.test.ts" -> "test.ts" -> "ts"
  for (let i = n.indexOf("."); !id && i >= 0; i = n.indexOf(".", i + 1)) id = fileExts.get(n.slice(i + 1));
  url = urlFor(id ?? m.file);
  fileCache.set(n, url);
  return url;
}

export function folderIcon(name: string, open: boolean): string {
  const n = name.toLowerCase();
  return urlFor((open ? folderOpen : folderNames).get(n) ?? (open ? m.folderExpanded : m.folder));
}

export function iconImg(url: string, cls = "ficon"): HTMLImageElement {
  const img = document.createElement("img");
  img.className = cls;
  img.src = url;
  img.width = 16;
  img.height = 16;
  img.draggable = false;
  img.alt = "";
  return img;
}

// ---- small UI icons (stroke-based, 16x16)
const svg = (body: string) =>
  `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const UI = {
  chevron: svg(`<path d="M6 4l4 4-4 4"/>`),
  up: svg(`<path d="M4 10l4-4 4 4"/>`),
  down: svg(`<path d="M4 6l4 4 4-4"/>`),
  close: svg(`<path d="M4 4l8 8M12 4l-8 8"/>`),
  refresh: svg(`<path d="M13.5 3v3.5H10"/><path d="M13.2 6.5A5.5 5.5 0 1 0 13.5 10"/>`),
  collapse: svg(`<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.5 8h5"/>`),
  expand: svg(`<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.5 8h5M8 5.5v5"/>`),
  history: svg(`<path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9"/><path d="M2.5 2.5v2.5H5"/><path d="M8 5v3.2l2 1.3"/>`),
  context: svg(`<path d="M2.5 3.5h11M2.5 12.5h11" opacity="0.5"/><path d="M2.5 8h11"/>`),
  eye: svg(`<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>`),
  eyeOff: svg(`<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/><path d="M2.5 13.5l11-11"/>`),
  folder: svg(`<path d="M1.5 4.5a1 1 0 0 1 1-1h3.6l1.4 1.5h6a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/>`),
  wrap: svg(`<path d="M2 4h12M2 8h9.5a2 2 0 0 1 0 4H8"/><path d="M9.5 10.5L8 12l1.5 1.5M2 12h3"/>`),
  files: svg(`<path d="M4 1.5h5l3.5 3.5v8.5a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z"/><path d="M9 1.5V5h3.5"/>`),
  search: svg(`<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/>`),
  external: svg(`<path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5"/><path d="M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/>`),
  branch: svg(`<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5" r="1.5"/><path d="M4.5 5v6M11.5 6.5c0 3-7 2-7 4.5"/>`),
  gear: svg(`<circle cx="8" cy="8" r="2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/><circle cx="8" cy="8" r="4.5"/>`),
  reveal: svg(`<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="1.5"/>`),
};
