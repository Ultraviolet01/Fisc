// Pieces shared by the landing page and the app: theme toggle, reveal on scroll, top nav.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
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

export const NAV = [
  ["/how-it-works", "How it works"],
  ["/security", "Security"],
  ["/docs", "Docs"],
] as const;

export function SiteNav({ current }: { current?: string }) {
  return (
    <header className="l-nav">
      <a className="wordmark" href="/">
        FISC
      </a>
      <nav>
        {NAV.map(([href, label]) => (
          <a key={href} href={href} aria-current={current === href ? "page" : undefined}>
            {label}
          </a>
        ))}
        <a href={REPO}>GitHub</a>
        <ThemeToggle />
        <a className="btn sm" href={APP}>
          Open app
        </a>
      </nav>
    </header>
  );
}

/**
 * A highlight that slides behind the active tab of a segmented control
 * (`.seg`, `.pchart-tabs`), like the sidebar's. Pass what changes the active tab.
 */
export function useSlider<T extends HTMLElement>(dep: unknown) {
  const ref = useRef<T>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current?.querySelector<HTMLElement>("button.on");
      setBox(el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [dep]);
  const indicator = box ? <span className="seg-ind" aria-hidden="true" style={{ transform: `translate(${box.x}px, ${box.y}px)`, width: box.w, height: box.h }} /> : null;
  return [ref, indicator] as const;
}
