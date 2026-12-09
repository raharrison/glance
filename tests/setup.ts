// Runs before each test file: the page's HTML, the browser APIs jsdom lacks, and the fake backend
// (tests/backend.ts) behind Tauri's IPC.
import { mockConvertFileSrc, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import html from "../index.html?raw";
import { handle } from "./backend";

// the app's markup, as the modules look their elements up when they load
document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1].replace(/<script[\s\S]*?<\/script>/g, "");

// layout: jsdom has none, so everything measures 0 (enough for the code paths, not for geometry)
class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
Object.assign(globalThis, { ResizeObserver: ResizeObserverStub, IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } } });
window.matchMedia ??= ((q: string) => ({
  matches: false, media: q, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
})) as typeof window.matchMedia;
const rect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} }) as DOMRect;
Range.prototype.getBoundingClientRect = rect;
Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
// the minimap draws on a canvas; jsdom has no 2D context (and warns on every call)
HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
Element.prototype.scrollIntoView ??= function () {};
HTMLElement.prototype.scrollTo ??= function () {};
(document as unknown as { fonts: unknown }).fonts ??= { ready: Promise.resolve(), add() {}, delete() {}, check: () => true, load: async () => [] };
// the app reads the platform for path case (store.ts pathKey)
Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) jsdom", configurable: true });

mockWindows("main");
mockConvertFileSrc("windows");
mockIPC((cmd, args) => handle(cmd, args as Record<string, unknown>), { shouldMockEvents: true });
// settings and state handed over before the page's code runs (store.rs boot_script)
(window as unknown as Record<string, unknown>).__GLANCE_STORE__ = { settings: {}, state: {}, warnings: [] };
(window as unknown as Record<string, unknown>).__GLANCE_ROOT__ = null;
