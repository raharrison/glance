// Virtualized file tree with keyboard navigation, indent guides and file icons.
import { invoke } from "@tauri-apps/api/core";
import { fileIcon, folderIcon, iconImg, UI } from "./icons";
import { gitCode } from "./state";

type Entry = { name: string; path: string; is_dir: boolean };
type Node = {
  name: string;
  path: string;
  isDir: boolean;
  depth: number;
  parent: Node | null;
  children?: Node[];
  expanded: boolean;
  error?: string;
};

const ROW = 22;
const INDENT = 12;
const PAD = 6;

const div = (cls: string) => {
  const d = document.createElement("div");
  d.className = cls;
  return d;
};

export class FileTree {
  private root: Node | null = null;
  private flat: Node[] = [];
  private focus: Node | null = null;
  private activePath: string | null = null;
  private spacer = div("tree-spacer");
  private raf = 0;
  private typeBuf = "";
  private typeTimer = 0;
  private lastClick = { path: "", time: 0 };
  private refreshing: Promise<void> | null = null;
  private refreshAgain = false;
  /** What the next refresh run re-lists: everything, or these folders */
  private pendingFull = false;
  private pendingDirs = new Set<string>();
  showIgnored = false;
  /** Called when folders are expanded / collapsed or the tree scrolls */
  onChange: () => void = () => {};
  /** git status letter per file, and the strongest status per ancestor folder */
  private gitFiles = new Map<string, string>();
  private gitDirs = new Map<string, string>();

  constructor(
    private host: HTMLElement,
    private onOpen: (path: string, pin: boolean) => void,
    private onContext: (path: string, isDir: boolean, x: number, y: number) => void,
  ) {
    host.tabIndex = 0;
    host.append(this.spacer);
    host.addEventListener("scroll", () => { this.schedule(); this.onChange(); });
    new ResizeObserver(() => this.schedule()).observe(host);
    host.addEventListener("keydown", (e) => this.onKey(e));
    this.spacer.addEventListener("click", (e) => {
      const n = this.nodeFromEvent(e);
      if (!n) return;
      // rows are rebuilt on every render, so the browser's dblclick event is unreliable;
      // detect the second click ourselves
      const now = performance.now();
      const isDouble = this.lastClick.path === n.path && now - this.lastClick.time < 450;
      this.lastClick = { path: isDouble ? "" : n.path, time: now };
      this.focus = n;
      if (n.isDir) {
        if (!isDouble) this.toggle(n);
      } else {
        this.onOpen(n.path, isDouble);
        this.render();
      }
    });
    // middle-click on a file: open it in a tab of its own (never the preview tab)
    this.spacer.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); }); // no autoscroll
    this.spacer.addEventListener("auxclick", (e) => {
      if (e.button !== 1) return;
      const n = this.nodeFromEvent(e);
      if (!n || n.isDir) return;
      e.preventDefault();
      this.focus = n;
      this.onOpen(n.path, true);
      this.render();
    });
    this.spacer.addEventListener("contextmenu", (e) => {
      const n = this.nodeFromEvent(e);
      if (!n) return;
      e.preventDefault();
      this.focus = n;
      this.render();
      this.onContext(n.path, n.isDir, e.clientX, e.clientY);
    });
  }

  private nodeFromEvent(e: Event): Node | undefined {
    const r = (e.target as HTMLElement).closest<HTMLElement>(".row");
    return r ? this.flat[Number(r.dataset.i)] : undefined;
  }

  async setRoot(path: string) {
    this.root = { name: path, path, isDir: true, depth: -1, parent: null, expanded: true };
    this.focus = null;
    await this.load(this.root);
    this.host.scrollTop = 0;
    this.rebuild();
  }

  private async load(n: Node) {
    try {
      const es = await invoke<Entry[]>("list_dir", { path: n.path, showIgnored: this.showIgnored });
      n.children = es.map((e) => ({
        name: e.name, path: e.path, isDir: e.is_dir, depth: n.depth + 1, parent: n, expanded: false,
      }));
      n.error = undefined;
    } catch (e) {
      n.children = [];
      n.error = String(e);
    }
  }

  private contextMenuKey() {
    const f = this.focus;
    if (!f) return;
    const i = this.flat.indexOf(f);
    const r = this.host.getBoundingClientRect();
    this.onContext(f.path, f.isDir, r.left + 40, r.top + i * ROW - this.host.scrollTop + ROW);
  }

  async toggle(n: Node, open = !n.expanded) {
    if (!n.isDir) return;
    if (open && !n.children) await this.load(n);
    n.expanded = open;
    this.rebuild();
  }

  private rebuild() {
    const out: Node[] = [];
    const walk = (n: Node) => {
      for (const c of n.children ?? []) {
        out.push(c);
        if (c.expanded) walk(c);
      }
    };
    if (this.root) walk(this.root);
    this.flat = out;
    this.spacer.style.height = `${out.length * ROW}px`;
    this.render();
    this.onChange();
  }

  private schedule() {
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); });
  }

  private render() {
    const top = this.host.scrollTop;
    const h = this.host.clientHeight;
    const start = Math.max(0, Math.floor(top / ROW) - 10);
    const end = Math.min(this.flat.length, Math.ceil((top + h) / ROW) + 10);
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) frag.append(this.rowEl(this.flat[i], i));
    this.spacer.replaceChildren(frag);
  }

  private rowEl(n: Node, i: number) {
    const r = div("row" + (n.isDir ? " dir" : " file"));
    r.dataset.i = String(i);
    r.style.top = `${i * ROW}px`;
    r.style.paddingLeft = `${PAD + n.depth * INDENT}px`;
    if (n === this.focus) r.classList.add("focused");
    if (n.path === this.activePath) r.classList.add("active");
    // indent guides; the one belonging to the active file's folder is brighter
    const activeParent = this.activePath ? this.activePath.slice(0, this.activePath.lastIndexOf("/")) : null;
    let anc: Node | null = n.parent;
    for (let d = n.depth - 1; d >= 0 && anc; d--, anc = anc.parent) {
      const g = div("guide" + (anc.path === activeParent ? " hot" : ""));
      g.style.left = `${PAD + d * INDENT + 8}px`;
      r.append(g);
    }
    const chev = div("chev" + (n.expanded ? " open" : ""));
    if (n.isDir) chev.innerHTML = UI.chevron;
    r.append(chev, iconImg(n.isDir ? folderIcon(n.name, n.expanded) : fileIcon(n.name)));
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = n.name;
    r.append(name);
    // (inside an untracked folder: untracked too)
    const g = (n.isDir && this.gitDirs.get(n.path)) || gitCode(this.gitFiles, n.path);
    if (g) {
      r.classList.add("git-" + g);
      const badge = document.createElement("span");
      badge.className = "git-badge";
      badge.textContent = n.isDir ? "●" : g;
      r.append(badge);
    }
    if (n.error) {
      const err = document.createElement("span");
      err.className = "err";
      err.textContent = "unreadable";
      err.title = n.error;
      r.append(err);
    }
    r.title = n.name;
    return r;
  }

  private ensureVisible(i: number, center = false) {
    const y = i * ROW;
    const st = this.host.scrollTop;
    const h = this.host.clientHeight;
    if (y >= st && y + ROW <= st + h) return;
    this.host.scrollTop = center ? y - h / 2 + ROW / 2 : y < st ? y : y + ROW - h;
  }

  private move(i: number) {
    if (!this.flat.length) return;
    i = Math.max(0, Math.min(this.flat.length - 1, i));
    this.focus = this.flat[i];
    this.ensureVisible(i);
    this.render();
  }

  private onKey(e: KeyboardEvent) {
    const f = this.focus;
    const i = f ? this.flat.indexOf(f) : -1;
    const page = Math.max(1, Math.floor(this.host.clientHeight / ROW) - 1);
    let handled = true;
    switch (e.key) {
      case "ArrowDown": this.move(i + 1); break;
      case "ArrowUp": this.move(i < 0 ? 0 : i - 1); break;
      case "PageDown": this.move(i + page); break;
      case "PageUp": this.move(i - page); break;
      case "Home": this.move(0); break;
      case "End": this.move(this.flat.length - 1); break;
      case "ArrowRight":
        if (f?.isDir) {
          if (!f.expanded) this.toggle(f, true);
          else if (f.children?.length) this.move(i + 1);
        }
        break;
      case "ArrowLeft":
        if (f?.isDir && f.expanded) this.toggle(f, false);
        else if (f?.parent && f.parent !== this.root) {
          this.focus = f.parent;
          this.ensureVisible(this.flat.indexOf(f.parent));
          this.render();
        }
        break;
      case "Enter":
        if (f) f.isDir ? this.toggle(f) : this.onOpen(f.path, true);
        break;
      case " ":
        if (f) f.isDir ? this.toggle(f) : this.onOpen(f.path, false);
        break;
      case "ContextMenu":
        this.contextMenuKey();
        break;
      case "F10":
        if (e.shiftKey) this.contextMenuKey();
        else handled = false;
        break;
      default:
        handled = false;
        if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
          handled = true;
          this.typeAhead(e.key.toLowerCase(), i);
        }
    }
    if (handled) e.preventDefault();
  }

  private typeAhead(ch: string, from: number) {
    clearTimeout(this.typeTimer);
    this.typeTimer = window.setTimeout(() => (this.typeBuf = ""), 700);
    this.typeBuf += ch;
    const n = this.flat.length;
    const startOff = this.typeBuf.length === 1 ? 1 : 0;
    for (let k = 0; k < n; k++) {
      const j = (from + startOff + k + n) % n;
      if (this.flat[j].name.toLowerCase().startsWith(this.typeBuf)) {
        this.move(j);
        return;
      }
    }
  }

  setGit(files: Map<string, string>) {
    const rank: Record<string, number> = { C: 5, D: 4, M: 3, R: 2, A: 2, U: 1 };
    const dirs = new Map<string, string>();
    const rootPath = this.root?.path;
    for (const [p, code] of files) {
      if (code === "D") continue; // deleted files have no row; don't colour folders for them either
      for (let d = p.slice(0, p.lastIndexOf("/")); d && d !== rootPath && d.length > 3; d = d.slice(0, d.lastIndexOf("/"))) {
        const cur = dirs.get(d);
        if (cur && rank[cur] >= rank[code]) break;
        dirs.set(d, code);
      }
    }
    this.gitFiles = files;
    this.gitDirs = dirs;
    this.render();
  }

  setActive(path: string | null) {
    this.activePath = path;
    this.render();
  }

  /** Expand ancestors of `path`, scroll it into view and give it the keyboard cursor. */
  async reveal(path: string) {
    const root = this.root;
    if (!root) return;
    const pre = root.path.endsWith("/") ? root.path : root.path + "/";
    if (!path.startsWith(pre)) return;
    const segs = path.slice(pre.length).split("/");
    let n = root;
    for (let k = 0; k < segs.length; k++) {
      if (!n.children) await this.load(n);
      const c = n.children!.find((c) => c.name === segs[k]);
      if (!c) break;
      if (k < segs.length - 1 && c.isDir && !c.expanded) {
        if (!c.children) await this.load(c);
        c.expanded = true;
      }
      n = c;
    }
    if (this.root !== root) return;
    this.rebuild();
    const i = this.flat.indexOf(n);
    if (i >= 0) {
      this.focus = n;
      this.ensureVisible(i, true);
      this.render();
    }
  }

  /**
   * Re-list folders: with `changed` (paths that were created, removed or renamed) only the folders
   * they are in, else the root and every expanded folder. Calls made while one runs are coalesced
   * into one more run.
   */
  refresh(changed?: string[]): Promise<void> {
    if (!changed) this.pendingFull = true;
    else {
      for (const p of changed) {
        const i = p.lastIndexOf("/");
        this.pendingDirs.add(i <= 2 ? p.slice(0, i + 1) : p.slice(0, i)); // ("C:/x" is in "C:/")
        this.pendingDirs.add(p); // (a folder that was itself changed, when it is listed)
      }
    }
    if (this.refreshing) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      try {
        do {
          this.refreshAgain = false;
          const [full, dirs] = [this.pendingFull, this.pendingDirs];
          this.pendingFull = false;
          this.pendingDirs = new Set();
          if (full) await this.refreshOnce();
          else await this.refreshDirs(dirs);
        } while (this.refreshAgain);
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  /** Re-list the listed folders among `dirs`. Entries that stay keep their nodes (and with them
   *  what is expanded below them). */
  private async refreshDirs(dirs: Set<string>) {
    const root = this.root;
    if (!root) return;
    const listed: Node[] = [];
    const walk = (n: Node) => {
      if (!n.children) return;
      if (dirs.has(n.path)) listed.push(n);
      for (const c of n.children) if (c.isDir) walk(c);
    };
    walk(root);
    if (!listed.length) return;
    const fresh = await Promise.all(listed.map(async (n) => {
      // collapsed: listed again when it is next expanded
      if (!n.expanded) return null;
      const f: Node = { ...n, children: undefined };
      await this.load(f);
      return f;
    }));
    if (this.root !== root) return; // another folder was opened meanwhile
    listed.forEach((n, i) => {
      const f = fresh[i];
      if (!f) {
        n.children = undefined;
        return;
      }
      const old = new Map((n.children ?? []).map((c) => [c.path, c]));
      n.children = (f.children ?? []).map((c) => {
        const o = old.get(c.path);
        if (o && o.isDir === c.isDir) {
          o.name = c.name; // (a change of case only)
          return o;
        }
        c.parent = n;
        return c;
      });
      n.error = f.error;
    });
    const focusPath = this.focus?.path;
    this.rebuild();
    this.focus = this.flat.find((n) => n.path === focusPath) ?? null;
    this.render();
  }

  private async refreshOnce() {
    const root = this.root;
    if (!root) return;
    const open = new Set<string>();
    const walk = (n: Node) => {
      for (const c of n.children ?? []) if (c.expanded) { open.add(c.path); walk(c); }
    };
    walk(root);
    // build the new tree off to the side, so the visible one stays intact until it is complete
    const fresh: Node = { ...root, children: undefined };
    await this.load(fresh);
    const restore = async (n: Node): Promise<void> => {
      await Promise.all(
        (n.children ?? [])
          .filter((c) => c.isDir && open.has(c.path))
          .map(async (c) => { await this.load(c); c.expanded = true; await restore(c); }),
      );
    };
    await restore(fresh);
    if (this.root !== root) return; // another folder was opened meanwhile
    // keep folders that were expanded (e.g. by reveal) while we were loading
    const expandedNow = new Map<string, Node>();
    const collect = (n: Node) => {
      for (const c of n.children ?? []) if (c.expanded) { expandedNow.set(c.path, c); collect(c); }
    };
    collect(root);
    const merge = (n: Node) => {
      for (const c of n.children ?? []) {
        const old = expandedNow.get(c.path);
        if (!c.expanded && c.isDir && old) {
          c.children = old.children;
          c.expanded = true;
          for (const g of c.children ?? []) g.parent = c;
        }
        if (c.expanded) merge(c);
      }
    };
    merge(fresh);
    const focusPath = this.focus?.path;
    root.children = fresh.children;
    root.error = fresh.error;
    for (const c of root.children ?? []) c.parent = root;
    this.rebuild();
    this.focus = this.flat.find((n) => n.path === focusPath) ?? null;
    this.render();
  }

  /** Paths of the expanded folders, parents before children. */
  expandedPaths(): string[] {
    const out: string[] = [];
    const walk = (n: Node) => { for (const c of n.children ?? []) if (c.expanded) { out.push(c.path); walk(c); } };
    if (this.root) walk(this.root);
    return out;
  }

  /** Expand the given folders (those whose parents are expanded too); unknown paths are ignored. */
  async expandPaths(paths: string[]) {
    const root = this.root;
    if (!root || !paths.length) return;
    const want = new Set(paths);
    const go = async (n: Node): Promise<void> => {
      await Promise.all(
        (n.children ?? [])
          .filter((c) => c.isDir && want.has(c.path))
          .map(async (c) => { if (!c.children) await this.load(c); c.expanded = true; await go(c); }),
      );
    };
    await go(root);
    if (this.root === root) this.rebuild();
  }

  get scrollTop() { return this.host.scrollTop; }
  set scrollTop(y: number) { this.host.scrollTop = y; this.render(); }

  collapseAll() {
    const walk = (n: Node) => { for (const c of n.children ?? []) { c.expanded = false; walk(c); } };
    if (this.root) walk(this.root);
    this.host.scrollTop = 0;
    this.rebuild();
  }

  focusTree() {
    this.host.focus();
    if (!this.focus && this.flat.length) this.move(0);
  }
}
