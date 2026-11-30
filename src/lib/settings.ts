// User display preferences. Currency syncs to the owner's profile, with
// localStorage retained for immediate rendering and legacy migration.
//
// Theme handling: as of the terminal-theme merge, terminal-dark is the
// ONLY theme. Palette lives in :root in globals.css. The apply*Theme
// helpers no longer set data-theme on <html>; they strip any legacy
// attribute so a stale localStorage value can't override :root.

import { useSyncExternalStore } from "react";
import type { DisplayUnit } from "@/components/UnitContext";
import { isDisplayUnit } from "./display-unit";
import { supabase } from "./supabase";

export type Theme = "terminal-dark";

export interface UserSettings {
  unit: DisplayUnit;
  theme: Theme;
}

const KEY = "aiw_settings_v1";
const OWNER_KEY = "aiw_settings_owner_v1";
let accountOwner: string | null = null;
let accountGeneration = 0;

const DEFAULTS: UserSettings = {
  unit: "u",
  theme: "terminal-dark",
};

let cachedSnapshot: UserSettings = DEFAULTS;
let snapshotInitialised = false;

const listeners = new Set<() => void>();

function readFromStorage(): UserSettings {
  if (typeof window === "undefined") return DEFAULTS;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    return {
      unit: isDisplayUnit(parsed.unit) ? parsed.unit : DEFAULTS.unit,
      theme: DEFAULTS.theme,
    };
  } catch {
    return DEFAULTS;
  }
}

function ensureSnapshot(): UserSettings {
  if (!snapshotInitialised && typeof window !== "undefined") {
    cachedSnapshot = readFromStorage();
    snapshotInitialised = true;
  }
  return cachedSnapshot;
}

function notify(): void {
  for (const cb of listeners) cb();
}

export function saveSettings(s: UserSettings): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(KEY, JSON.stringify(s));
  cachedSnapshot = s;
  snapshotInitialised = true;
  notify();
}

/** Sync only presentation preferences. Never reads or writes betting records. */
export function syncAccountSettings(userId: string | null): () => void {
  accountOwner = userId;
  const generation = ++accountGeneration;
  const current = () => generation === accountGeneration && accountOwner === userId;
  if (userId && supabase) {
    const client = supabase;
    void (async () => {
      const { data, error } = await client.from("profiles")
        .select("display_unit").eq("user_id", userId).maybeSingle();
      if (error || !data || !current()) return;
      let unit = data.display_unit;
      if (!isDisplayUnit(unit)) {
        // Adopt an explicit old browser preference only once. Never overwrite
        // an account preference with a different device's default.
        const priorOwner = window.localStorage.getItem(OWNER_KEY);
        const raw = window.localStorage.getItem(priorOwner === userId ? `${KEY}:${userId}` : KEY);
        const legacy = raw ? JSON.parse(raw) as Partial<UserSettings> : null;
        if ((!priorOwner || priorOwner === userId) && isDisplayUnit(legacy?.unit)) {
          const { data: saved, error: saveError } = await client.from("profiles")
            .update({ display_unit: legacy.unit }).eq("user_id", userId)
            .is("display_unit", null).select("display_unit").maybeSingle();
          if (saveError || !current()) return;
          if (saved) unit = saved.display_unit;
          else {
            // Another device may have saved first. Read its choice instead.
            const { data: latest } = await client.from("profiles")
              .select("display_unit").eq("user_id", userId).maybeSingle();
            unit = latest?.display_unit;
          }
        }
      }
      if (!current()) return;
      if (!isDisplayUnit(unit)) {
        // No explicit preference on this device. Do not turn a default into
        // an account choice that blocks migration from the original browser.
        window.localStorage.setItem(OWNER_KEY, userId);
        cachedSnapshot = DEFAULTS;
        snapshotInitialised = true;
        notify();
        return;
      }
      const settings = { ...DEFAULTS, unit };
      window.localStorage.setItem(OWNER_KEY, userId);
      window.localStorage.setItem(`${KEY}:${userId}`, JSON.stringify(settings));
      saveSettings(settings);
    })().catch(() => { /* Keep local preferences usable; Settings can retry. */ });
  }
  return () => { if (accountOwner === userId) { accountOwner = null; accountGeneration++; } };
}

export async function saveAccountSettings(settings: UserSettings, userId?: string): Promise<string | null> {
  if (!isDisplayUnit(settings.unit)) return "Choose a valid display currency.";
  if (userId) {
    if (!supabase || accountOwner !== userId) return "Your account is still loading. Please try again.";
    // Invalidate an in-flight initial read so it cannot undo this choice.
    accountGeneration++;
    const { data, error } = await supabase.from("profiles")
      .update({ display_unit: settings.unit }).eq("user_id", userId)
      .select("display_unit").maybeSingle();
    if (error || !data) return "Could not save your profile currency. Please try again.";
    if (accountOwner !== userId) return "Account changed. Please reopen Settings.";
    window.localStorage.setItem(OWNER_KEY, userId);
    window.localStorage.setItem(`${KEY}:${userId}`, JSON.stringify(settings));
  }
  saveSettings(settings);
  return null;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useSettings(): UserSettings {
  return useSyncExternalStore(subscribe, ensureSnapshot, () => DEFAULTS);
}

/** Strip any legacy data-theme attribute so :root (terminal-dark) wins.
 *  Called from every page effect; safe to invoke on marketing surfaces too. */
export function applyTheme(): void {
  if (typeof window === "undefined") return;
  delete document.documentElement.dataset.theme;
}

/** Alias kept so existing call-sites don't need to change. Same behaviour
 *  as applyTheme() now that terminal-dark is the only theme. */
export function applyThemeForSignedIn(): void {
  applyTheme();
}
