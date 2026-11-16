"use client";
import { useEffect, useState } from "react";
/** One low-cost local timer per view; never polls the API. */
export function useCampaignClock(serverTime?: string) {
  const [current, setCurrent] = useState(serverTime);
  useEffect(() => {
    if (!serverTime) return;
    const offset = Date.parse(serverTime) - Date.now();
    const tick = () => {
      if (document.visibilityState === "visible")
        setCurrent(new Date(Date.now() + offset).toISOString());
    };
    tick();
    const timer = window.setInterval(tick, 30000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [serverTime]);
  return current ?? serverTime;
}
