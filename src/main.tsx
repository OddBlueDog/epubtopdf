import "@/index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "@/app/app";

// Flags shared with public/browser-check.js, which runs before this bundle.
Reflect.set(globalThis, "__epubtopdfBooted", true);
const unsupported = Reflect.get(globalThis, "__epubtopdfUnsupported") === true;

const container = document.querySelector("#root");
if (container === null) {
  throw new Error("Root element #root is missing from index.html");
}

// When the browser is missing required features, browser-check.js has already shown a message.
if (!unsupported) {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
