// Bootstrap: load settings and state from disk first, so every module can read them synchronously.
import { mark } from "./startup";
mark("js start");
import "./style.css";
import { loadStore } from "./store";

loadStore().then(() => { mark("settings loaded"); return import("./app"); });
