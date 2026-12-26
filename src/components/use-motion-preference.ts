"use client";

import { useSyncExternalStore } from "react";

const query = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void) {
  const media = window.matchMedia?.(query);
  if (!media) return () => {};
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

const readPreference = () => window.matchMedia?.(query).matches ?? true;
// The server cannot read the device setting. Hydrate that same static view
// before enabling animation for browsers that explicitly allow motion.
const serverPreference = () => true;

export function useMotionPreference() {
  return useSyncExternalStore(subscribe, readPreference, serverPreference);
}
