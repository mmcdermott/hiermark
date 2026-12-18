import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "@hiermark/editor/styles.css";
import "@hiermark/canvas/styles.css";
import "./styles.css";

import { App } from "./App";
import { CanvasE2EFixture } from "./demos/CanvasE2EFixture";

// `?fixture=canvas` swaps the docs shell for a bare canvas page that the
// Playwright layout/scroll/focus specs drive (see demos/CanvasE2EFixture.tsx).
const fixture = new URLSearchParams(window.location.search).get("fixture");

createRoot(document.getElementById("root")!).render(
  <StrictMode>{fixture === "canvas" ? <CanvasE2EFixture /> : <App />}</StrictMode>,
);
