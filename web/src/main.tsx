import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import Landing from "./Landing";
import "./styles.css";
import { applySavedTheme } from "./theme";

applySavedTheme();

// "/" is the landing page and "/app" the app.
const path = window.location.pathname.replace(/\/+$/, "");
const Page = path.startsWith("/app") ? App : Landing;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
