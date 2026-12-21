// Pieces shared by the landing page and the app: theme toggle, reveal on scroll, top nav.

import { useEffect } from "react";
import { Moon, Sun } from "./icons";
import { useTheme } from "./theme";

export const APP = "/app";
export const REPO = "https://github.com/Ultraviolet01/Fisc";

export function ThemeToggle() {
  const [theme, toggle] = useTheme();
  const dark = theme === "dark";
  return (
    <button className="theme-btn" onClick={toggle} aria-label={dark ? "Switch to light mode" : "Switch to dark mode"} title={dark ? "Light mode" : "Dark mode"}>
      {dark ? <Sun /> : <Moon />}
    </button>
  );
}

/** Fades elements matching `selector` in as they scroll into view (once). */
export function useReveal(selector: string) {
  useEffect(() => {
    const els = [...document.querySelectorAll<HTMLElement>(selector)];
    if (!("IntersectionObserver" in window)) return;
    els.forEach((el) => el.classList.add("reveal"));
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add("in");
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [selector]);
}

export function SiteNav() {
  return (
    <header className="l-nav">
      <a className="wordmark" href="/">
        FISC
      </a>
      <nav>
        <a href="#how">How it works</a>
        <a href="#security">Security</a>
        <a href={`${REPO}#readme`}>Docs</a>
        <a href={REPO}>GitHub</a>
        <ThemeToggle />
        <a className="btn sm" href={APP}>
          Open app
        </a>
      </nav>
    </header>
  );
}
