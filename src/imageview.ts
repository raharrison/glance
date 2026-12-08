// Image viewer: fit or actual size, mouse wheel zooms around the pointer, drag to pan,
// double-click switches between fit and 1:1. Keys (with the viewer focused): 0 fit, 1 actual size,
// + / - zoom.
import { el, fmtSize } from "./util";

const MIN = 0.02;
const MAX = 64;
/** Space kept around a fitted image */
const MARGIN = 24;
/** Images this small (both sides) are fitted larger than 1:1 */
const TINY = 64;

export function renderImage(host: HTMLElement, src: string, size: number, signal: AbortSignal, extra: HTMLElement[] = []) {
  const stage = el("div", "iv");
  stage.tabIndex = 0;
  const img = el("img", "iv-img");
  img.draggable = false;
  const bar = el("div", "iv-bar");
  const fitBtn = el("button", "text-btn", "Fit");
  fitBtn.title = "Fit to the window (0, double-click)";
  const oneBtn = el("button", "text-btn", "1:1");
  oneBtn.title = "Actual size (1, double-click)";
  const out = el("button", "text-btn", "−");
  out.title = "Zoom out (-, mouse wheel)";
  const pct = el("span", "iv-pct", "");
  const inn = el("button", "text-btn", "+");
  inn.title = "Zoom in (+, mouse wheel)";
  const info = el("span", "iv-info", fmtSize(size));
  bar.append(fitBtn, oneBtn, out, pct, inn, info, ...extra);
  stage.append(img);
  host.replaceChildren(stage, bar);

  let w = 0;
  let h = 0;
  let scale = 1;
  let x = 0;
  let y = 0;
  /** Following the window size (refits when it changes) */
  let fitted = true;

  const fitScale = () => {
    const sw = stage.clientWidth - MARGIN * 2;
    const sh = stage.clientHeight - MARGIN * 2;
    const contain = Math.min(sw / w, sh / h);
    return Math.max(MIN, Math.min(contain, w <= TINY && h <= TINY ? 8 : 1));
  };

  function apply() {
    img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    // pixels as squares once they are big enough to see
    img.classList.toggle("pixelated", scale >= 2);
    pct.textContent = `${Math.round(scale * 100)}%`;
    fitBtn.classList.toggle("on", fitted);
    oneBtn.classList.toggle("on", Math.abs(scale - 1) < 1e-6);
  }

  /** Zoom to `s`, keeping the image point under (px, py) (stage coordinates) where it is. */
  function zoomAt(s: number, px: number, py: number) {
    s = Math.max(MIN, Math.min(MAX, s));
    x = px - ((px - x) * s) / scale;
    y = py - ((py - y) * s) / scale;
    scale = s;
    fitted = false;
    apply();
  }

  /** Centre the image at scale `s`. */
  function centre(s: number, fit: boolean) {
    scale = s;
    x = (stage.clientWidth - w * s) / 2;
    y = (stage.clientHeight - h * s) / 2;
    fitted = fit;
    apply();
  }

  const fit = () => centre(fitScale(), true);
  const actual = () => centre(1, false);
  const step = (dir: 1 | -1) => zoomAt(scale * (dir > 0 ? 1.25 : 0.8), stage.clientWidth / 2, stage.clientHeight / 2);

  img.onload = () => {
    // an SVG without a size has no natural size: give it one
    w = img.naturalWidth || 300;
    h = img.naturalHeight || 150;
    info.textContent = `${img.naturalWidth} × ${img.naturalHeight}  ·  ${fmtSize(size)}`;
    fit();
  };
  img.onerror = () => {
    stage.replaceChildren(el("div", "alt-title", "Could not display image"));
    info.textContent = fmtSize(size);
  };
  img.src = src;

  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (!w) return;
    const r = stage.getBoundingClientRect();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    zoomAt(scale * Math.exp(-e.deltaY * unit * 0.0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false, signal });

  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    stage.setPointerCapture(e.pointerId);
    stage.classList.add("dragging");
    const sx = e.clientX - x;
    const sy = e.clientY - y;
    const move = (m: PointerEvent) => {
      x = m.clientX - sx;
      y = m.clientY - sy;
      fitted = false;
      apply();
    };
    const up = () => {
      stage.classList.remove("dragging");
      stage.removeEventListener("pointermove", move);
      stage.removeEventListener("pointerup", up);
      stage.removeEventListener("pointercancel", up);
    };
    stage.addEventListener("pointermove", move);
    stage.addEventListener("pointerup", up);
    stage.addEventListener("pointercancel", up);
  }, { signal });

  stage.addEventListener("dblclick", (e) => {
    if (!w) return;
    if (fitted || Math.abs(scale - fitScale()) < 1e-6) {
      const r = stage.getBoundingClientRect();
      zoomAt(1, e.clientX - r.left, e.clientY - r.top);
    } else fit();
  }, { signal });

  stage.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || !w) return;
    if (e.key === "0") fit();
    else if (e.key === "1") actual();
    else if (e.key === "+" || e.key === "=") step(1);
    else if (e.key === "-") step(-1);
    else return;
    e.preventDefault();
  }, { signal });

  fitBtn.onclick = () => { if (w) fit(); };
  oneBtn.onclick = () => { if (w) actual(); };
  inn.onclick = () => { if (w) step(1); };
  out.onclick = () => { if (w) step(-1); };

  const ro = new ResizeObserver(() => { if (w && fitted) fit(); });
  ro.observe(stage);
  signal.addEventListener("abort", () => ro.disconnect());
}
