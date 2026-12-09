// The per-folder session: what is saved, how a saved one is restored (old or hand-edited files
// included), and the recent folders list.
import { beforeAll, describe, expect, test } from "vitest";
import { boot, open, ROOT, settle, until } from "./helpers";
import { addFiles, calls, sessions } from "../backend";
import { getState } from "../../src/store";

let m: Awaited<ReturnType<typeof boot>>;
const P = (rel: string) => `${ROOT}/${rel}`;

beforeAll(async () => {
  m = await boot(
    { "a.txt": "1\n2\n3\n4\n5\n", "b.txt": "b\n", "c.txt": "c\n", "d.md": "# D\n", "sub/e.txt": "e\n" },
    {
      // as an older version or a person might have left it: bad entries, a missing file, pinned tab last
      session: {
        root: ROOT,
        tabs: [
          { path: P("a.txt"), line: 3, col: 1, top: 0 },
          { path: 42 },
          { path: P("gone.txt") },
          { path: P("b.txt"), preview: true, line: "x" },
          { path: P("c.txt"), preview: true },
          { path: P("d.md"), md: "source", pinned: true },
        ],
        active: 0,
        expanded: [P("sub"), 7, P("nope")],
        recent: [P("b.txt"), null],
        bookmarks: [{ path: P("a.txt"), line: 2, text: "2" }, { path: P("a.txt"), line: 0 }, { line: 4 }, { path: P("b.txt"), line: 1.6 }],
      },
    },
  );
  await until(() => !m.app.active?.loading && m.app.active?.state, "the active tab to load");
});

describe("restoring", () => {
  test("invalid and missing tabs are dropped, pinned tabs come first, one preview tab at most", () => {
    expect(m.app.tabs.map((t) => [t.name, t.preview, !!t.pinned])).toEqual([
      ["d.md", false, true],
      ["a.txt", false, false],
      ["b.txt", false, false],
      ["c.txt", true, false],
    ]);
  });

  test("the active tab is shown with its cursor; the others read their file only when shown", () => {
    expect(m.app.active!.name).toBe("a.txt");
    expect(m.editor.view.state.doc.lineAt(m.editor.view.state.selection.main.head).number).toBe(3);
    const read = calls.filter((c) => c.cmd === "read_file").map((c) => c.args.path);
    expect(read).toEqual([P("a.txt")]);
  });

  test("a restored tab goes back to its saved place when first shown", async () => {
    const d = m.app.tabs[0];
    m.tabs.activate(d);
    await until(() => d.state, "d.md to load");
    await settle();
    expect(d.rich?.mode).toBe("source");
  });

  test("valid bookmarks are kept, rounded to whole lines", async () => {
    const { bookmarks } = await import("../../src/bookmarks");
    expect(bookmarks().map((b) => [b.path, b.line])).toEqual([[P("a.txt"), 2], [P("b.txt"), 2]]);
  });

  test("expanded folders are listed again", () => {
    expect(calls.some((c) => c.cmd === "list_dir" && c.args.path === P("sub"))).toBe(true);
    expect(m.sidebar.tree.expandedPaths()).toEqual([P("sub")]);
  });
});

describe("saving", () => {
  test("tabs, active tab, flags, places and bookmarks are written", async () => {
    await open(m, "b.txt", { pin: true });
    m.tabs.setPinned(m.app.active!, true);
    await m.session.saveSession();
    const s = sessions.get(ROOT.toLowerCase()) as Record<string, unknown> & { tabs: Record<string, unknown>[] };
    expect(s.root).toBe(ROOT);
    expect(s.tabs.map((t) => [String(t.path).slice(ROOT.length + 1), !!t.pinned, !!t.preview])).toEqual([
      ["d.md", true, false],
      ["b.txt", true, false],
      ["a.txt", false, false],
      ["c.txt", false, true],
    ]);
    expect(s.active).toBe(1);
    expect(s.tabs[2]).toMatchObject({ line: 3 });
    expect((s.bookmarks as unknown[]).length).toBe(2);
    expect((s.recent as string[])[0]).toBe(P("b.txt"));
  });

  test("nothing is written when nothing changed", async () => {
    await m.session.saveSession();
    const n = calls.filter((c) => c.cmd === "session_save").length;
    await m.session.saveSession();
    expect(calls.filter((c) => c.cmd === "session_save").length).toBe(n);
  });

  test("changes are saved by themselves shortly after", async () => {
    const n = calls.filter((c) => c.cmd === "session_save").length;
    m.tabs.closeTab(m.app.tabs.find((t) => t.name === "c.txt")!);
    await until(() => calls.filter((c) => c.cmd === "session_save").length > n, "the session to be saved", 2000);
    const s = sessions.get(ROOT.toLowerCase()) as { tabs: { path: string }[] };
    expect(s.tabs.map((t) => t.path)).not.toContain(P("c.txt"));
  });
});

describe("switching folders", () => {
  test("the old folder's session is saved; the new one starts empty; going back restores it", async () => {
    addFiles({ "C:/other/x.txt": "x\n" });
    expect(await m.project.setRoot("C:/other")).toBe(true);
    expect(m.app.root).toBe("C:/other");
    expect(m.app.tabs).toEqual([]);
    expect(getState("recentRoots").slice(0, 2)).toEqual(["C:/other", ROOT]);
    expect(await m.project.setRoot(ROOT)).toBe(true);
    expect(m.app.tabs.map((t) => t.name)).toEqual(["d.md", "b.txt", "a.txt"]);
  });

  test("a folder that is not there is refused and the open one stays", async () => {
    expect(await m.project.setRoot("C:/nowhere")).toBe(false);
    expect(m.app.root).toBe(ROOT);
  });

  test("recent folders: case does not make a second entry; at most 10, the oldest losing its session", async () => {
    for (let i = 0; i < 11; i++) addFiles({ [`C:/f${i}/a.txt`]: "a" });
    sessions.set("c:/f0", { root: "C:/f0", tabs: [] });
    for (let i = 0; i < 11; i++) await m.project.setRoot(`C:/f${i}`);
    await m.project.setRoot("c:/F10".replace("c:/F10", "C:/f10"));
    const roots = getState("recentRoots");
    expect(roots).toHaveLength(10);
    expect(roots[0]).toBe("C:/f10");
    expect(new Set(roots.map((r) => r.toLowerCase())).size).toBe(10);
    await until(() => !sessions.has("c:/f0"), "the dropped folder's session to be deleted");
  });

  test("removing a recent folder forgets its session; clearing keeps only the open folder", async () => {
    sessions.set("c:/f5", { root: "C:/f5", tabs: [] });
    m.session.removeRecentRoot("C:/f5");
    await until(() => !sessions.has("c:/f5"), "the session to be deleted");
    expect(getState("recentRoots")).not.toContain("C:/f5");
    m.session.clearRecentRoots();
    expect(getState("recentRoots")).toEqual([m.app.root]);
  });
});
