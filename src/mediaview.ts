// Audio and video: the webview's own player, streamed from disk through the asset protocol.
// The play position of each file is kept while the app runs, so switching tabs and back resumes it.
import { el, fmtSize } from "./util";

/** Where playback was, per file (absolute path) */
const positions = new Map<string, number>();

const fmtTime = (s: number) => {
  if (!Number.isFinite(s)) return "";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60).toString().padStart(2, "0");
  return h ? `${h}:${m.toString().padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

export function renderMedia(host: HTMLElement, path: string, src: string, size: number, video: boolean, signal: AbortSignal) {
  const stage = el("div", "mv" + (video ? " mv-video" : " mv-audio"));
  const media = el(video ? "video" : "audio", "mv-media") as HTMLMediaElement;
  media.controls = true;
  media.preload = "metadata";
  const bar = el("div", "iv-bar");
  const loop = el("button", "text-btn", "Loop");
  loop.title = "Play again from the start when it ends";
  const speed = el("select", "mv-speed") as HTMLSelectElement;
  speed.title = "Playback speed";
  for (const r of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
    const o = el("option", undefined, `${r}×`) as HTMLOptionElement;
    o.value = String(r);
    o.selected = r === 1;
    speed.append(o);
  }
  const info = el("span", "iv-info", fmtSize(size));
  bar.append(loop, speed, info);
  stage.append(media);
  host.replaceChildren(stage, bar);

  loop.onclick = () => {
    media.loop = !media.loop;
    loop.classList.toggle("on", media.loop);
  };
  speed.onchange = () => { media.playbackRate = Number(speed.value); };

  media.addEventListener("loadedmetadata", () => {
    const parts = [fmtTime(media.duration)];
    if (media instanceof HTMLVideoElement && media.videoWidth) parts.unshift(`${media.videoWidth} × ${media.videoHeight}`);
    parts.push(fmtSize(size));
    info.textContent = parts.filter(Boolean).join("  ·  ");
    const at = positions.get(path);
    if (at && at < media.duration) media.currentTime = at;
  }, { signal });
  media.addEventListener("error", () => {
    stage.replaceChildren(
      el("div", "alt-title", "Could not play this file"),
      el("div", "alt-info", "The webview does not support its format or codec"),
    );
  }, { signal });
  media.src = src;

  // leaving the file (another tab, a reload): stop, and remember where it was
  signal.addEventListener("abort", () => {
    if (media.currentTime > 0 && !media.ended) positions.set(path, media.currentTime);
    else positions.delete(path);
    media.pause();
    media.removeAttribute("src");
    media.load(); // lets go of the file
  });
}
