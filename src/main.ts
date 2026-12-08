// Bootstrap: load settings and state from disk first, so every module can read them synchronously.
import "./style.css";
import { loadStore } from "./store";

loadStore().then(() => import("./app"));
