"use client";

// Display-unit context. The numbers in the data layer are dimensionless — this
// only changes how we format them: "u" for unit-based trackers (bettin.gs,
// Track-A-Bet, most pro bettors), "$"/"£"/"€" for users who stake in real money.
//
// Per-bet currency would be a per-bookmaker concern; not modelled in v1 since
// most bettors stake in a single denomination.

import { createContext, useContext } from "react";

import type { DisplayUnit } from "@/lib/display-unit";
export type { DisplayUnit } from "@/lib/display-unit";
export { fmtUnit, fmtPL, fmtStake } from "@/lib/display-unit";

const UnitContext = createContext<DisplayUnit>("$");

export function UnitProvider({
  unit,
  children,
}: {
  unit: DisplayUnit;
  children: React.ReactNode;
}) {
  return <UnitContext.Provider value={unit}>{children}</UnitContext.Provider>;
}

export function useUnit(): DisplayUnit {
  return useContext(UnitContext);
}
