// Ctrl + mouse wheel scrolls faster (like Eclipse), in whatever scrolls under the mouse:
// the editor, rendered views, the tree, search results, ...
import { setting } from "./settings";

/** Pixels per wheel "line" (deltaMode 1), as browsers scroll them */
const LINE_PX = 16;

/** The nearest element under `el` (itself included) that can scroll in the wheel's direction. */
function scroller(el: Element | null, vertical: boolean): HTMLElement | null {
  for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
    if (!(e instanceof HTMLElement)) continue;
    const st = getComputedStyle(e);
    const overflow = vertical ? st.overflowY : st.overflowX;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    if (vertical ? e.scrollHeight > e.clientHeight : e.scrollWidth > e.clientWidth) return e;
  }
  return null;
}

window.addEventListener("wheel", (e) => {
  if (!e.ctrlKey || e.altKey || e.defaultPrevented) return;
  // Shift+wheel scrolls sideways, as it does without Ctrl
  const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
  const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
  const target = scroller(e.target as Element, Math.abs(dy) >= Math.abs(dx));
  if (!target) return;
  e.preventDefault();
  const unit = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? target.clientHeight : 1;
  const f = setting("editor.fastScrollSensitivity") * unit;
  target.scrollBy({ left: dx * f, top: dy * f });
}, { passive: false });
