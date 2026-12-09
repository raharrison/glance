// Document symbols straight from the Lezer syntax tree (no language server).
import type { EditorState, Text } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";

export type Kind =
  | "function" | "method" | "class" | "interface" | "type" | "enum" | "struct" | "trait"
  | "impl" | "module" | "variable" | "constant" | "heading" | "selector" | "key";

export type Sym = { name: string; kind: Kind; from: number; to: number; line: number; depth: number };

const KINDS: Record<string, Kind> = {
  FunctionDeclaration: "function", FunctionDefinition: "function", FunctionItem: "function",
  FunctionDecl: "function", MacroDefinition: "function",
  MethodDeclaration: "method", MethodDecl: "method", ConstructorDeclaration: "method",
  ClassDeclaration: "class", ClassDefinition: "class", ClassSpecifier: "class",
  InterfaceDeclaration: "interface", TraitItem: "trait",
  TypeAliasDeclaration: "type", TypeItem: "type", TypeSpec: "type",
  EnumDeclaration: "enum", EnumItem: "enum", EnumSpecifier: "enum",
  StructItem: "struct", StructSpecifier: "struct", UnionItem: "struct",
  ImplItem: "impl", ModItem: "module", NamespaceDefinition: "module", ModuleDeclaration: "module",
  ConstItem: "constant", StaticItem: "constant",
  RuleSet: "selector",
};

const DEF_NAMES = new Set([
  "VariableDefinition", "TypeDefinition", "PropertyDefinition", "Definition", "BoundIdentifier",
  "DefName", "TypeIdentifier", "Name",
]);
const ANY_NAMES = new Set([
  ...DEF_NAMES, "VariableName", "Identifier", "FieldIdentifier", "ScopedIdentifier", "QualifiedIdentifier",
  "DestructorName", "OperatorName", "PropertyName", "FieldName", "TypeName",
]);
const SKIP = new Set([
  "Block", "Body", "ClassBody", "DeclarationList", "FieldDeclarationList", "ParamList", "Parameters",
  "ParameterList", "ArgList", "CompoundStatement", "ObjectExpression", "TypeParamList", "TypeParameters",
  "Arguments", "ArrowFunction", "FunctionExpression", "EnumBody", "InterfaceBody",
]);
const FN_VALUES = new Set(["ArrowFunction", "FunctionExpression"]);
const BODY_REQUIRED = new Set(["StructSpecifier", "ClassSpecifier", "EnumSpecifier"]);

function findName(node: SyntaxNode, text: (n: SyntaxNode) => string, depth = 0): string | null {
  for (const names of [DEF_NAMES, ANY_NAMES]) {
    for (let c = node.firstChild; c; c = c.nextSibling) if (names.has(c.name)) return text(c);
  }
  if (depth < 2) {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (SKIP.has(c.name) || !c.firstChild) continue;
      const r = findName(c, text, depth + 1);
      if (r) return r;
    }
  }
  return null;
}

/** Containers of data files (JSON arrays, YAML sequences): their items have no names, so nothing
 *  inside one is a symbol. Skipping them keeps a big data file from giving a symbol per key. */
const LISTS = new Set(["Array", "BlockSequence", "FlowSequence"]);

/** Files over this many characters have no syntax tree (see BIG_DOC in tabs.ts), so no symbols */
export const MAX_SYMBOL_DOC = 3_000_000;

/** Reads names out of a document */
function reader(doc: Text) {
  const text = (n: SyntaxNode) => doc.sliceString(n.from, Math.min(n.to, n.from + 200));
  const header = (n: SyntaxNode) => text(n).split(/[{\n]/)[0].replace(/\s+/g, " ").trim().slice(0, 80);
  return { text, header };
}

/** What node `c` defines, if anything. `depth` counts the symbols around it, `objDepth` the keys. */
function classify(c: SyntaxNode, depth: number, objDepth: number, r: ReturnType<typeof reader>): { kind: Kind; name: string } | null {
  const { text, header } = r;
  let kind: Kind | undefined = KINDS[c.name];
  let name: string | null = null;

  if (kind && BODY_REQUIRED.has(c.name) && !c.getChild("FieldDeclarationList") && !c.getChild("EnumeratorList")) kind = undefined;

  if (kind === "impl" || kind === "selector") name = header(c);
  else if (kind) name = findName(c, text);
  else if (c.name === "VariableDeclaration" || c.name === "LexicalDeclaration") {
    // const foo = () => {} counts as a function; other top-level consts as variables
    const def = c.getChild("VariableDefinition");
    if (def) {
      let isFn = false;
      for (let k = def.nextSibling; k; k = k.nextSibling) if (FN_VALUES.has(k.name)) isFn = true;
      if (isFn || depth === 0) {
        kind = isFn ? "function" : /^\s*const\b/.test(text(c)) ? "constant" : "variable";
        name = text(def);
      }
    }
  } else if (c.name === "PropertyDeclaration") {
    const def = c.getChild("PropertyDefinition");
    let isFn = false;
    for (let k = def?.nextSibling; k; k = k.nextSibling) if (FN_VALUES.has(k.name)) isFn = true;
    if (def && isFn) { kind = "method"; name = text(def); }
  } else if ((c.name === "Property" || c.name === "Pair") && objDepth < 2) {
    const key = c.getChild("PropertyName") ?? c.getChild("Key");
    if (key) { kind = "key"; name = text(key).replace(/^["']|["']$/g, ""); }
  }
  return kind && name ? { kind, name } : null;
}

/** Symbols of a document from its syntax tree `tree` (as far as it is parsed). */
export function extractSymbols(state: EditorState, markdown: boolean, tree: Tree): Sym[] {
  if (state.doc.length > MAX_SYMBOL_DOC) return [];
  const doc = state.doc;
  const r = reader(doc);
  const out: Sym[] = [];

  if (markdown) {
    tree.iterate({
      enter(n) {
        const m = /^(?:ATXHeading|SetextHeading)(\d)$/.exec(n.name);
        if (!m) return;
        const line = doc.lineAt(n.from).text.replace(/^\s*#+\s*/, "").replace(/\s*#+\s*$/, "").trim();
        out.push({ name: line || "(empty heading)", kind: "heading", from: n.from, to: n.to, line: doc.lineAt(n.from).number, depth: Number(m[1]) - 1 });
        return false;
      },
    });
    return out;
  }

  const walk = (node: SyntaxNode, depth: number, objDepth: number) => {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (LISTS.has(c.name)) continue;
      const sym = classify(c, depth, objDepth, r);
      if (sym) {
        out.push({ ...sym, from: c.from, to: c.to, line: doc.lineAt(c.from).number, depth });
        walk(c, depth + 1, objDepth + (sym.kind === "key" ? 1 : 0));
      } else {
        walk(c, depth, objDepth);
      }
    }
  };
  walk(tree.topNode, 0, 0);
  return out;
}

/** The symbols (not markdown headings) whose nodes contain `pos`, outermost first: what
 *  `extractSymbols` would find around `pos`, without walking the whole tree. */
export function symbolsAround(state: EditorState, tree: Tree, pos: number): Sym[] {
  if (state.doc.length > MAX_SYMBOL_DOC) return [];
  const chain: SyntaxNode[] = [];
  for (let n: SyntaxNode | null = tree.resolveInner(pos, 1); n && n.parent; n = n.parent) chain.push(n);
  chain.reverse();
  const doc = state.doc;
  const r = reader(doc);
  const out: Sym[] = [];
  let depth = 0;
  let objDepth = 0;
  for (const c of chain) {
    if (LISTS.has(c.name)) break;
    const sym = classify(c, depth, objDepth, r);
    if (!sym) continue;
    out.push({ ...sym, from: c.from, to: c.to, line: doc.lineAt(c.from).number, depth });
    depth++;
    if (sym.kind === "key") objDepth++;
  }
  return out;
}

export const KIND_LABEL: Record<Kind, string> = {
  function: "ƒ", method: "m", class: "C", interface: "I", type: "T", enum: "E", struct: "S",
  trait: "Tr", impl: "i", module: "M", variable: "v", constant: "c", heading: "#", selector: "§", key: "k",
};

/** Case-insensitive subsequence match with a simple score; returns matched indices. */
export function fuzzyMatch(query: string, s: string): { score: number; idx: number[] } | null {
  if (!query) return { score: 0, idx: [] };
  const q = query.toLowerCase();
  const t = s.toLowerCase();
  const idx: number[] = [];
  let score = 0;
  let prev = -2;
  let j = 0;
  for (let i = 0; i < t.length && j < q.length; i++) {
    if (t[i] !== q[j]) continue;
    const boundary = i === 0 || /[^a-z0-9]/i.test(s[i - 1]) || (s[i] >= "A" && s[i] <= "Z" && s[i - 1] >= "a" && s[i - 1] <= "z");
    score += 1 + (i === prev + 1 ? 3 : 0) + (boundary ? 2 : 0);
    idx.push(i);
    prev = i;
    j++;
  }
  if (j < q.length) return null;
  return { score: score - s.length * 0.01, idx };
}
