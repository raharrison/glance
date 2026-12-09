// CSV / TSV as a table. Only the rows in view are in the page, so files with many rows scroll
// smoothly. Click a header to sort; double-click a row to see it in the source.
import type { Text } from "@codemirror/state";
import type { RichContext } from "./rich";
import { el } from "./util";

export type Csv = {
  rows: string[][];
  /** Line (1-based) each row starts on */
  lines: number[];
};

/** RFC 4180: quoted fields may hold the delimiter, `""` and line breaks. Blank lines are skipped. */
export function parseCsv(text: string, delim: string): Csv {
  const rows: string[][] = [];
  const lines: number[] = [];
  const n = text.length;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let line = 1;
  while (i < n) {
    const row: string[] = [];
    const start = line;
    for (;;) {
      let f: string;
      if (text[i] === '"') {
        i++;
        f = "";
        for (;;) {
          const q = text.indexOf('"', i);
          const part = text.slice(i, q < 0 ? n : q);
          f += part;
          for (let k = part.indexOf("\n"); k >= 0; k = part.indexOf("\n", k + 1)) line++;
          if (q < 0) { i = n; break; }
          if (text[q + 1] === '"') { f += '"'; i = q + 2; }
          else { i = q + 1; break; }
        }
        // stray text after the closing quote belongs to the field
        while (i < n && text[i] !== delim && text[i] !== "\n" && text[i] !== "\r") f += text[i++];
      } else {
        let j = i;
        while (j < n) {
          const c = text[j];
          if (c === delim || c === "\n" || c === "\r") break;
          j++;
        }
        f = text.slice(i, j);
        i = j;
      }
      row.push(f);
      if (i < n && text[i] === delim) { i++; continue; }
      if (text[i] === "\r") i++;
      if (text[i] === "\n") i++;
      line++;
      break;
    }
    if (row.length > 1 || row[0] !== "") {
      rows.push(row);
      lines.push(start);
    }
  }
  return { rows, lines };
}

/** The delimiter of a file: from its extension, else the one splitting the first lines most evenly. */
export function sniffDelimiter(text: string, name: string): string {
  if (/\.(tsv|tab)$/i.test(name)) return "\t";
  if (/\.psv$/i.test(name)) return "|";
  const sample = text.slice(0, 50_000).split(/\r?\n/).filter((l) => l.trim()).slice(0, 30);
  let best = ",";
  let bestScore = 0;
  for (const d of [",", ";", "\t", "|"]) {
    const counts = sample.map((l) => l.split(d).length - 1);
    if (!counts[0]) continue;
    const same = counts.filter((c) => c === counts[0]).length;
    const score = same * 1000 + counts[0];
    if (score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}

const DELIM_NAME: Record<string, string> = { ",": "comma", ";": "semicolon", "\t": "tab", "|": "pipe" };

const ROW_H = 26;
/** Rows rendered above and below the visible ones */
const OVERSCAN = 20;
/** Tables with more columns than this only draw the columns in view */
const WIDE = 50;
/** Characters of a cell put in the page (the full text is in its tooltip) */
const CELL_MAX = 300;

const THOUSANDS = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;

/** The number a cell holds (`1,234.5` included), NaN for text and empty cells. */
export function cellNumber(s: string): number {
  const t = s.trim();
  if (!t) return NaN;
  return Number(THOUSANDS.test(t) ? t.replace(/,/g, "") : t);
}

/** What each document shown parsed to, and the name it was parsed under (the delimiter can depend on it) */
const parsed = new WeakMap<Text, { name: string; delim: string; csv: Csv }>();

/** Render CSV / TSV document `doc` (of a file called `name`) as a table into `container`. */
export function renderTable(container: HTMLElement, doc: Text, name: string, ctx: RichContext) {
  let hit = parsed.get(doc);
  if (hit?.name !== name) {
    const text = doc.toString();
    const delim = sniffDelimiter(text, name);
    parsed.set(doc, (hit = { name, delim, csv: parseCsv(text, delim) }));
  }
  const { delim, csv } = hit;
  const cols = csv.rows.reduce((m, r) => Math.max(m, r.length), 0);
  // sort and header row as they were the last time this tab showed its table
  const memo = (ctx.memo.table ??= { sortCol: -1, sortDir: 1, header: csv.rows.length > 1 });
  if (memo.sortCol >= cols) memo.sortCol = -1; // the file changed
  let order: number[] = [];
  let selected = -1;

  const bar = el("div", "rich-bar");
  const info = el("span", "rich-info");
  const headerBtn = el("button", "text-btn");
  headerBtn.title = "Use the first row as column names";
  bar.append(info, headerBtn);
  const grid = el("div", "tb");
  const head = el("div", "tb-row tb-head");
  const body = el("div", "tb-body");
  const win = el("div", "tb-win");
  body.append(win);
  grid.append(head, body);
  const wrap = el("div", "tbl");
  wrap.append(bar, grid);
  container.replaceChildren(wrap);

  const first = () => (memo.header ? 1 : 0);

  // column widths and alignment from the first rows and rows spread over the rest
  const sample = csv.rows.slice(0, 500);
  const step = Math.max(1, Math.floor(csv.rows.length / 1500));
  for (let k = 500; k < csv.rows.length; k += step) sample.push(csv.rows[k]);
  const widths: number[] = [];
  const numeric: boolean[] = [];
  for (let c = 0; c < cols; c++) {
    let len = 0;
    let nums = 0;
    let filled = 0;
    sample.forEach((r, k) => {
      const v = r[c] ?? "";
      len = Math.max(len, Math.min(v.length, 60));
      if (k > 0 && v.trim()) {
        filled++;
        if (!Number.isNaN(cellNumber(v))) nums++;
      }
    });
    widths.push(Math.max(48, Math.min(360, len * 8 + 24)));
    numeric.push(filled > 0 && nums / filled >= 0.9);
  }
  const numW = Math.max(40, String(csv.rows.length).length * 8 + 20);
  grid.style.setProperty("--cols", `${numW}px ${widths.map((w) => `${w}px`).join(" ")}`);
  grid.style.width = `${numW + widths.reduce((a, b) => a + b, 0)}px`;

  function sortRows() {
    const base = first();
    order = Array.from({ length: Math.max(0, csv.rows.length - base) }, (_, k) => k + base);
    const c = memo.sortCol;
    if (c < 0) return;
    const dir = memo.sortDir;
    if (numeric[c]) {
      // parsed once, not in every comparison; empty and text cells last either way
      const key = new Float64Array(csv.rows.length);
      for (const i of order) key[i] = cellNumber(csv.rows[i][c] ?? "");
      order.sort((a, b) => {
        const x = key[a];
        const y = key[b];
        if (Number.isNaN(x) || Number.isNaN(y)) return Number.isNaN(x) === Number.isNaN(y) ? 0 : Number.isNaN(x) ? 1 : -1;
        return (x - y) * dir;
      });
    } else {
      const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
      order.sort((a, b) => coll.compare(csv.rows[a][c] ?? "", csv.rows[b][c] ?? "") * dir);
    }
  }

  function renderHead() {
    head.replaceChildren(el("div", "tb-cell tb-num", "#"));
    for (let c = 0; c < cols; c++) {
      const label = memo.header ? csv.rows[0][c] ?? "" : columnName(c);
      const cell = el("div", "tb-cell" + (numeric[c] ? " right" : ""), label);
      cell.title = `${label}\nClick to sort`;
      if (c === memo.sortCol) cell.append(el("span", "tb-sort", memo.sortDir > 0 ? " ▲" : " ▼"));
      cell.onclick = () => {
        // ascending, descending, unsorted
        if (memo.sortCol !== c) { memo.sortCol = c; memo.sortDir = 1; }
        else if (memo.sortDir === 1) memo.sortDir = -1;
        else memo.sortCol = -1;
        refresh();
      };
      head.append(cell);
    }
    headerBtn.textContent = memo.header ? "Header row: on" : "Header row: off";
    headerBtn.classList.toggle("on", memo.header);
    const n = order.length;
    info.textContent = `${n.toLocaleString()} ${n === 1 ? "row" : "rows"} × ${cols} ${cols === 1 ? "column" : "columns"}  ·  ${DELIM_NAME[delim]}-separated`;
  }

  // left edge of each column; a wide table only draws the columns in view
  const colX: number[] = [];
  for (let c = 0, x = numW; c < cols; x += widths[c++]) colX.push(x);
  /** Columns in view (and a couple either side), all of them for a table this narrow or less */
  function columnsInView(): [number, number] {
    if (cols <= WIDE) return [0, cols];
    // the number column stays over the left edge
    const left = container.scrollLeft + numW;
    const right = container.scrollLeft + container.clientWidth;
    let a = 0;
    while (a < cols - 1 && colX[a] + widths[a] <= left) a++;
    let b = a;
    while (b < cols && colX[b] < right) b++;
    return [Math.max(0, a - 2), Math.min(cols, b + 2)];
  }

  /** Rows `from:to` of `order` and the columns drawn */
  let shown = "";
  /** Put the rows in view (and a few around them) in the page. */
  function renderRows(force = false) {
    const top = container.scrollTop - body.offsetTop;
    const from = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN);
    const to = Math.min(order.length, Math.ceil((top + container.clientHeight) / ROW_H) + OVERSCAN);
    const [c0, c1] = columnsInView();
    const key = `${from}:${to}:${c0}:${c1}`;
    if (!force && shown === key) return;
    shown = key;
    win.style.transform = `translateY(${from * ROW_H}px)`;
    // only some columns: each cell is placed in its own column of the grid
    const place = c0 > 0 || c1 < cols;
    const frag = document.createDocumentFragment();
    for (let k = from; k < to; k++) {
      const idx = order[k];
      const r = csv.rows[idx];
      const row = el("div", "tb-row" + (idx === selected ? " sel" : ""));
      row.dataset.idx = String(idx);
      row.append(el("div", "tb-cell tb-num", String(idx - first() + 1)));
      for (let c = c0; c < c1; c++) {
        const v = r[c] ?? "";
        const cell = el("div", "tb-cell" + (numeric[c] ? " right" : ""), v.length > CELL_MAX ? v.slice(0, CELL_MAX) + "…" : v);
        cell.dataset.c = String(c);
        if (place) cell.style.gridColumn = String(c + 2);
        row.append(cell);
      }
      frag.append(row);
    }
    win.replaceChildren(frag);
  }

  let raf = 0;
  const scheduleRows = () => { raf ||= requestAnimationFrame(() => { raf = 0; renderRows(); }); };

  function refresh() {
    sortRows();
    renderHead();
    body.style.height = `${order.length * ROW_H}px`;
    renderRows(true);
  }

  refresh();
  container.addEventListener("scroll", scheduleRows, { passive: true, signal: ctx.signal });
  // also renders once the view is laid out (it may be hidden or sized 0 right now)
  const ro = new ResizeObserver(() => renderRows(true));
  ro.observe(container);
  ctx.signal.addEventListener("abort", () => { ro.disconnect(); cancelAnimationFrame(raf); });

  headerBtn.onclick = () => {
    memo.header = !memo.header;
    refresh();
  };

  const rowOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>(".tb-row");
  win.addEventListener("click", (e) => {
    const row = rowOf(e);
    if (!row) return;
    win.querySelector(".tb-row.sel")?.classList.remove("sel");
    row.classList.add("sel");
    selected = Number(row.dataset.idx);
  });
  win.addEventListener("dblclick", (e) => {
    const row = rowOf(e);
    if (row) ctx.showSource(csv.lines[Number(row.dataset.idx)]);
  });
  // full text of clipped cells, worked out when the mouse gets there
  win.addEventListener("mouseover", (e) => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>(".tb-cell");
    const row = cell?.parentElement;
    if (!cell || !row || cell.title || cell.classList.contains("tb-num")) return;
    const v = csv.rows[Number(row.dataset.idx)][Number(cell.dataset.c)] ?? "";
    if (cell.scrollWidth > cell.clientWidth || v.length > CELL_MAX) cell.title = v.slice(0, 5000);
  });
}

/** A, B, ..., Z, AA, AB, ... */
function columnName(c: number) {
  let s = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
