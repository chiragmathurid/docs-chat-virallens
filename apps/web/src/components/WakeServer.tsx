"use client";

import { useEffect } from "react";
import { wakeServer } from "@/lib/api";

/** Pings the API as soon as any page loads, so a sleeping free-tier server starts booting early. */
export function WakeServer() {
  useEffect(() => wakeServer(), []);
  return null;
}
