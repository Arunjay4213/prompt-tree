import { useSyncExternalStore } from "react";
import { layoutFor, type Layout } from "../store";

function subscribeResize(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

// The window's layout (see Layout in the store), redrawn when the window crosses the breakpoint.
export function useLayout(): Layout {
  return useSyncExternalStore(subscribeResize, () => layoutFor(window.innerWidth));
}
