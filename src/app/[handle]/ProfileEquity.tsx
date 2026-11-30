"use client";

// Thin client wrapper around the existing EquityCurve component. Lives in
// its own file so the server-rendered ProfilePage can stay a server
// component (it can import a "use client" child but can't directly use
// React hooks itself).

import { EquityCurve } from "@/components/EquityCurve";
import { UnitProvider, type DisplayUnit } from "@/components/UnitContext";
import type { EquityData } from "@/lib/data";

interface Props {
  unit?: DisplayUnit;
  equity: EquityData;
  weekly: number[];
  isSample?: boolean;
  showClv?: boolean;
  /** "4d ago" for the most recent settled bet. */
  lastBetAgo?: string;
}

export function ProfileEquity({ unit = "u", equity, weekly, isSample = false, showClv = true, lastBetAgo }: Props) {
  return (
    // Always use the record owner's denomination, never the viewer's.
    <UnitProvider unit={unit}>
      <EquityCurve
        showClv={showClv}
        data={equity}
        weekly={weekly}
        mode="cumulative"
        lastBetAgo={lastBetAgo}
        statusLabel={isSample ? "Illustrative sample data" : undefined}
      />
    </UnitProvider>
  );
}
