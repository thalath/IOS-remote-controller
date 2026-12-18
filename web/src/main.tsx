/// <reference types="vite/client" />
import { render } from "preact";
import "./styles.css";
import { App } from "./app";

export function registerServiceWorker(): void {
  if (
    import.meta.env.PROD &&
    typeof window !== "undefined" &&
    "serviceWorker" in navigator
  ) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // Non-fatal: app continues working online without offline shell caching.
      });
    });
  }
}

const root = document.getElementById("app");
if (root) {
  render(<App />, root);
}

registerServiceWorker();
