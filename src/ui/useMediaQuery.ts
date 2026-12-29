import { useSyncExternalStore } from "react";

/** Phone-sized viewports: below Tailwind's `sm` breakpoint (640px). */
const MOBILE_QUERY = "(max-width: 639px)";

function subscribe(onStoreChange: () => void): () => void {
  const mql = window.matchMedia(MOBILE_QUERY);
  mql.addEventListener("change", onStoreChange);
  return () => mql.removeEventListener("change", onStoreChange);
}

function getSnapshot(): boolean {
  return window.matchMedia(MOBILE_QUERY).matches;
}

/**
 * Reactive phone-viewport flag. Client-only app (no SSR), so the server
 * snapshot is never rendered; it mirrors the client query for safety.
 */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}