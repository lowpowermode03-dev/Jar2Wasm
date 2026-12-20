"use client";

import { useEffect, useState } from "react";

/** Registers the offline service worker and shows an "offline-ready"
 *  badge once it actually controls the page. Renders nothing until then,
 *  so it never claims offline support that is not active. */
export function ServiceWorker() {
  const [controlling, setControlling] = useState(false);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let cancelled = false;
    navigator.serviceWorker
      .register("/sw.js")
      .then(() => {
        if (!cancelled) setControlling(!!navigator.serviceWorker.controller);
      })
      .catch(() => undefined);
    const onControllerChange = () => setControlling(true);
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
    };
  }, []);

  if (!controlling) return null;
  return <span className="badge badge-ok" title="Service worker active: app shell and samples are cached for offline use">offline-ready</span>;
}
