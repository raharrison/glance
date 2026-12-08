// Lightweight context menu.
export type MenuItem =
  | { label: string; action: () => void; shortcut?: string; disabled?: boolean; checked?: boolean }
  | "sep";

let current: HTMLElement | null = null;
let cleanup: (() => void) | null = null;

export function closeMenu() {
  current?.remove();
  current = null;
  cleanup?.();
  cleanup = null;
}

export function showMenu(x: number, y: number, items: MenuItem[]) {
  closeMenu();
  const menu = document.createElement("div");
  menu.className = "ctx-menu";
  const buttons: HTMLElement[] = [];
  for (const it of items) {
    if (it === "sep") {
      const s = document.createElement("div");
      s.className = "ctx-sep";
      menu.append(s);
      continue;
    }
    const b = document.createElement("div");
    b.className = "ctx-item" + (it.disabled ? " disabled" : "");
    const check = document.createElement("span");
    check.className = "ctx-check";
    check.textContent = it.checked ? "✓" : "";
    const label = document.createElement("span");
    label.className = "ctx-label";
    label.textContent = it.label;
    b.append(check, label);
    if (it.shortcut) {
      const k = document.createElement("span");
      k.className = "ctx-key";
      k.textContent = it.shortcut;
      b.append(k);
    }
    if (!it.disabled) {
      b.onmouseenter = () => setSel(buttons.indexOf(b));
      b.onclick = () => { closeMenu(); it.action(); };
      buttons.push(b);
    }
    menu.append(b);
  }
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - r.width - 4)}px`;
  menu.style.top = `${y + r.height > window.innerHeight - 4 ? Math.max(4, y - r.height) : y}px`;
  current = menu;

  let sel = -1;
  const setSel = (i: number) => {
    buttons[sel]?.classList.remove("sel");
    sel = i;
    buttons[sel]?.classList.add("sel");
  };
  const onDown = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) closeMenu(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") closeMenu();
    else if (e.key === "ArrowDown" && buttons.length) setSel((sel + 1) % buttons.length);
    else if (e.key === "ArrowUp" && buttons.length) setSel((sel - 1 + buttons.length) % buttons.length);
    else if (e.key === "Enter" && sel >= 0) buttons[sel].click();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onBlur = () => closeMenu();
  setTimeout(() => {
    // the menu may already be closed (or replaced) again: its listeners must not outlive it
    if (current !== menu) return;
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("wheel", onBlur, true);
  });
  cleanup = () => {
    window.removeEventListener("mousedown", onDown, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("wheel", onBlur, true);
  };
}
