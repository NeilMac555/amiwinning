import { isDisplayUnit, type DisplayUnit } from "./display-unit";
import { cache } from "react";
import { PROTECTED_PROFILE_OWNER } from "./profile-access";
// Public tipster profiles. Every signed-up user has one (auto-created by the
// `on_auth_user_created` Supabase trigger — see migration 0003).
//
// This module provides the client-side read/write helpers used by the
// /settings page. The server-rendered /u/[handle] page uses its own server-
// only fetcher (see `getProfileServer` further down).

import { createClient } from "@supabase/supabase-js";
import { supabase } from "./supabase";

export interface Profile {
  userId: string;
  handle: string;
  isPublic: boolean;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  displayUnit?: DisplayUnit;
  createdAt: string;
}

interface ProfileRow {
  user_id: string;
  handle: string;
  is_public: boolean;
  display_name: string | null;
  bio: string | null;
  avatar_url: string | null;
  display_unit?: string | null;
  created_at: string;
}

function rowToProfile(r: ProfileRow): Profile {
  return {
    userId: r.user_id,
    displayUnit: isDisplayUnit(r.display_unit) ? r.display_unit : "u",
    handle: r.handle,
    isPublic: r.is_public,
    displayName: r.display_name,
    bio: r.bio,
    avatarUrl: r.avatar_url,
    createdAt: r.created_at,
  };
}

// Handle constraint enforced by the DB check; we mirror it here for
// fast client-side validation feedback.
import { isReservedHandle } from "./reserved-handles";

const HANDLE_RE = /^[a-z0-9_]{2,32}$/;

export function validateHandle(handle: string): string | null {
  if (!handle) return "Handle is required.";
  if (handle.length < 2) return "At least 2 characters.";
  if (handle.length > 32) return "Maximum 32 characters.";
  if (!HANDLE_RE.test(handle))
    return "Only lowercase letters, digits, and underscores.";
  // As of 2026-08-17 the profile URL is /{handle} — so a handle that
  // collides with a top-level route (learn, compare, settings, etc.)
  // would produce a profile page unreachable by URL. Reject before
  // the sign-up completes.
  if (isReservedHandle(handle))
    return "That handle is reserved by the site — please choose a different one.";
  return null;
}

/**
 * Load the signed-in user's own profile row. Uses the `profiles_select_own`
 * RLS policy. Returns null if not signed in or no row exists (which would
 * indicate the trigger didn't fire — corrupted state, surface to user).
 */
export async function loadMyProfile(): Promise<Profile | null> {
  if (!supabase) return null;
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) return null;

  const { data, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return null;
  return rowToProfile(data as ProfileRow);
}

/**
 * Check whether a handle is available. Returns true if free, false if taken
 * by another user. Returns true for the user's OWN current handle (so the
 * Settings form doesn't block on saving the same handle they already have).
 */
export async function isHandleAvailable(
  handle: string,
  excludeUserId?: string,
): Promise<boolean> {
  if (!supabase) return false;
  const { data, error } = await supabase
    .from("profiles")
    .select("user_id")
    .eq("handle", handle)
    .maybeSingle();
  if (error) return false;
  if (!data) return true;
  // Row exists but is owned by the caller → still "available" to them.
  return excludeUserId != null && data.user_id === excludeUserId;
}

interface ProfileUpdate {
  handle?: string;
  isPublic?: boolean;
  displayName?: string | null;
  bio?: string | null;
  avatarUrl?: string | null;
}

/**
 * Update the signed-in user's profile. RLS ensures they can only update
 * their own row. Returns the updated profile or an error message.
 */
export async function updateMyProfile(
  patch: ProfileUpdate,
): Promise<{ profile?: Profile; error?: string }> {
  if (!supabase) return { error: "Supabase not configured" };
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) return { error: "Sign in required" };

  const row: Partial<ProfileRow> = {};
  if (patch.handle !== undefined) row.handle = patch.handle;
  if (patch.isPublic !== undefined) row.is_public = patch.isPublic;
  if (patch.displayName !== undefined) row.display_name = patch.displayName;
  if (patch.bio !== undefined) row.bio = patch.bio;
  if (patch.avatarUrl !== undefined) row.avatar_url = patch.avatarUrl;

  const { data, error } = await supabase
    .from("profiles")
    .update(row)
    .eq("user_id", userId)
    .select("*")
    .maybeSingle();
  if (error) {
    // Unique-violation on handle → friendlier error.
    if (error.code === "23505") return { error: "That handle is taken." };
    return { error: error.message };
  }
  if (!data) return { error: "Profile not found." };
  return { profile: rowToProfile(data as ProfileRow) };
}

// ─ Avatar upload / delete ─────────────────────────────────────────────────

const AVATAR_BUCKET = "avatars";

/**
 * Client-side resize before upload. Big-camera-JPEGs are easily 5MB+; we
 * never need higher than 512x512 for a profile pic. Returns a JPEG blob
 * at quality 0.9 — small enough to upload over a phone connection.
 */
async function resizeImage(file: File, maxSize = 512): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const ratio = Math.min(maxSize / bitmap.width, maxSize / bitmap.height, 1);
  const w = Math.round(bitmap.width * ratio);
  const h = Math.round(bitmap.height * ratio);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context not available");
  ctx.drawImage(bitmap, 0, 0, w, h);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Encode failed"))),
      "image/jpeg",
      0.9,
    );
  });
}

/**
 * Upload a new avatar for the signed-in user. Resizes client-side,
 * overwrites any existing avatar (single canonical path per user), and
 * updates profiles.avatar_url with the public URL.
 *
 * Returns the new public URL on success, or an error string.
 */
export async function uploadMyAvatar(
  file: File,
): Promise<{ url?: string; error?: string }> {
  if (!supabase) return { error: "Supabase not configured" };
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) return { error: "Sign in required" };

  if (!file.type.startsWith("image/")) {
    return { error: "That doesn't look like an image." };
  }
  if (file.size > 10 * 1024 * 1024) {
    return { error: "Image is too large (max 10MB)." };
  }

  let blob: Blob;
  try {
    blob = await resizeImage(file);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Resize failed." };
  }

  // Canonical path: <user_id>/avatar.jpg. Reusing the same name lets us
  // upsert without leaving orphaned files behind.
  const path = `${userId}/avatar.jpg`;

  const { error: uploadError } = await supabase.storage
    .from(AVATAR_BUCKET)
    .upload(path, blob, {
      contentType: "image/jpeg",
      cacheControl: "300", // 5min — short enough that updates show fast.
      upsert: true,
    });
  if (uploadError) return { error: uploadError.message };

  const { data } = supabase.storage.from(AVATAR_BUCKET).getPublicUrl(path);
  // Append a cache-buster so the new image shows immediately even if a
  // cached version is in the browser/CDN.
  const url = `${data.publicUrl}?v=${Date.now()}`;

  const upd = await updateMyProfile({ avatarUrl: url });
  if (upd.error) return { error: upd.error };
  return { url };
}

/** Remove the avatar — deletes the file and clears profiles.avatar_url. */
export async function removeMyAvatar(): Promise<{ error?: string }> {
  if (!supabase) return { error: "Supabase not configured" };
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) return { error: "Sign in required" };

  // Best-effort delete; even if the file is already gone, we still want to
  // clear the column. Ignore the storage error.
  await supabase.storage
    .from(AVATAR_BUCKET)
    .remove([`${userId}/avatar.jpg`]);

  const upd = await updateMyProfile({ avatarUrl: null });
  return { error: upd.error };
}

// ─ Server-side fetchers ────────────────────────────────────────────────────
//
// Used by the /[handle] route and its OG image generator. These run on
// the server with the public anon key — RLS lets them through only when
// is_public = true, which is exactly what we want.
//
// Both fetchers are wrapped in React's cache(): generateMetadata and the
// page itself each ask for the same profile, and without it every profile
// view downloaded the owner's whole bet history twice.

// The only bet columns a public profile needs. Listed explicitly so the
// owner's private fields (notes, tipster, tags, bookmaker, and the raw
// import row) are never pulled out of the database for a public view,
// and so a 5,000-bet profile doesn't ship 5,000 JSON blobs it won't use.
const PUBLIC_BET_COLUMNS =
  "id, book_id, kickoff, sport, league, home, away, event, market, selection, odds, stake, closing_odds, status, pl, source, imported_at";

interface PublicProfileFetchResult {
  profile: Profile | null;
  /** All bets owned by the profile owner. Empty if profile is private/
   *  not found, since the RLS policy on bets gates on profile publicity. */
  bets: import("./import/types").ImportedBet[];
}

export function getPublicProfileServer(
  handle: string,
  accessToken?: string,
): Promise<PublicProfileFetchResult> {
  // Always pass both arguments: cache() keys on the argument list, so
  // f(handle) and f(handle, undefined) would otherwise be two entries.
  return fetchPublicProfile(handle, accessToken);
}

const fetchPublicProfile = cache(async function fetchPublicProfile(
  handle: string,
  accessToken: string | undefined,
): Promise<PublicProfileFetchResult> {
  // Special case: /sample is the demo profile linked from the landing
  // page. Hardcoded data, no Supabase query — ensures the demo always
  // renders identically and doesn't rely on any real user existing.
  if (handle === "sample") {
    const { SAMPLE_PROFILE, SAMPLE_BETS } = await import("./sample-profile");
    return { profile: SAMPLE_PROFILE, bets: SAMPLE_BETS };
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return { profile: null, bets: [] };

  // Anon client — RLS gates everything. We rely on three policies:
  //   - profiles_select_public: lets us read public profile rows
  //   - books_select_public_profile (mig 0005): lets us read books
  //     for users with public profiles, so we can pick which to share
  //   - bets_select_public_profile (mig 0003): lets us read bets the
  //     same way
  // The profile.is_public WHERE clause below is the privacy gate.
  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(accessToken ? { global: { headers: { Authorization: `Bearer ${accessToken}` } } } : {}),
  });

  // 1. Profile — gated on is_public = true. Critical privacy check.
  const { data: profileRow } = await client
    .from("profiles")
    .select("*")
    .eq("handle", handle)
    .eq("is_public", true)
    .maybeSingle();
  if (!profileRow) return { profile: null, bets: [] };

  const profile = rowToProfile(profileRow as ProfileRow);
  if (profile.userId === PROTECTED_PROFILE_OWNER) {
    if (!accessToken) return { profile: null, bets: [] };
    const { data, error } = await client.auth.getUser(accessToken);
    if (error || !data.user || data.user.is_anonymous) return { profile: null, bets: [] };
  }

  // 2. Pick which book to share publicly. Order of preference:
  //    a. Any book the user has explicitly marked is_public = true
  //    b. The oldest book — auto-created "Personal" on first sign-in
  // The user's other books (e.g. "Tennis") stay private unless they
  // flip is_public on them. This stops the profile from accidentally
  // mixing strategies together.
  interface BookRow {
    id: string;
    name: string;
    is_public: boolean;
    created_at: string;
  }
  const { data: bookRows } = await client
    .from("books")
    .select("id, name, is_public, created_at")
    .eq("user_id", profile.userId)
    .order("created_at", { ascending: true });
  const books = (bookRows ?? []) as BookRow[];
  if (books.length === 0) {
    // User has no books — return empty bets but still show the profile.
    return { profile, bets: [] };
  }
  const publicBooks = books.filter((b) => b.is_public);
  const selectedBook = (publicBooks[0] ?? books[0]) as BookRow;

  // 3. Fetch every bet in that book. Paginate to dodge Supabase's
  //    default 1000-row cap.
  const PAGE_SIZE = 1000;
  const MAX_PAGES = 100;
  const allRows: RawBetRow[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const { data: pageRows, error } = await client
      .from("bets")
      .select(PUBLIC_BET_COLUMNS)
      .eq("user_id", profile.userId)
      .eq("book_id", selectedBook.id)
      .order("kickoff", { ascending: true })
      // Tiebreaker: thousands of bets share a kickoff date, and paging
      // on a non-unique sort can skip or repeat rows between pages.
      .order("id", { ascending: true })
      .range(from, to);
    if (error) break;
    const rows = (pageRows ?? []) as unknown as RawBetRow[];
    allRows.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }

  // Also pick up any legacy bets without a book_id (pre-books system),
  // but only when the chosen book is the user's oldest — by convention
  // those belong to the "Personal" book.
  if (selectedBook.id === books[0].id) {
    for (let page = 0; page < MAX_PAGES; page++) {
      const from = page * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      const { data: pageRows, error } = await client
        .from("bets")
        .select(PUBLIC_BET_COLUMNS)
        .eq("user_id", profile.userId)
        .is("book_id", null)
        .order("kickoff", { ascending: true })
        // Tiebreaker: thousands of bets share a kickoff date, and paging
        // on a non-unique sort can skip or repeat rows between pages.
        .order("id", { ascending: true })
        .range(from, to);
      if (error) break;
      const rows = (pageRows ?? []) as unknown as RawBetRow[];
      allRows.push(...rows);
      if (rows.length < PAGE_SIZE) break;
    }
  }

  // Match the signed-in dashboard: landing-demo seeds are not real history.
  // Filter only the returned view; never delete or rewrite stored records.
  const bets = allRows.filter((row) => !row.id.startsWith("seed-")).map(supabaseRowToImportedBet);

  return { profile, bets };
});

// ─────────────────────────────────────────────────────────────────────────
// Per-book public profile fetcher.
//
// Powers /u/<handle>/<bookSlug>. Strict privacy contract, three sequential
// gates that must ALL pass or we return { profile: null, bets: [] }:
//
//   1. profiles: is_public = true AND handle matches.
//   2. books:    is_public = true AND public_slug matches AND belongs to
//                the profile owner.
//   3. bets:     .eq("user_id", <owner>).eq("book_id", <selectedBook.id>)
//                Double-filter — even if RLS had a hole, the query only
//                returns rows for that specific book.
//
// No fallback, no soft-render, no "if the slug doesn't match maybe just
// show the first public book" behaviour. Any missing gate returns a null
// profile and the calling route renders a 404.
//
// Legacy no-book-id bets are intentionally NOT included here (unlike the
// bare-handle fetcher which folds them into the oldest book by convention).
// A named book should never inherit pre-books-system orphan bets.
// Those belong to Personal.
// ─────────────────────────────────────────────────────────────────────────

export function getPublicProfileServerByBookSlug(
  handle: string,
  bookSlug: string,
  accessToken?: string,
): Promise<PublicProfileFetchResult> {
  return fetchPublicProfileByBookSlug(handle, bookSlug, accessToken);
}

const fetchPublicProfileByBookSlug = cache(async function fetchPublicProfileByBookSlug(
  handle: string,
  bookSlug: string,
  accessToken: string | undefined,
): Promise<PublicProfileFetchResult> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return { profile: null, bets: [] };

  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(accessToken ? { global: { headers: { Authorization: `Bearer ${accessToken}` } } } : {}),
  });

  // Gate 1: profile is_public.
  const { data: profileRow } = await client
    .from("profiles")
    .select("*")
    .eq("handle", handle)
    .eq("is_public", true)
    .maybeSingle();
  if (!profileRow) return { profile: null, bets: [] };
  const profile = rowToProfile(profileRow as ProfileRow);
  if (profile.userId === PROTECTED_PROFILE_OWNER) {
    if (!accessToken) return { profile: null, bets: [] };
    const { data, error } = await client.auth.getUser(accessToken);
    if (error || !data.user || data.user.is_anonymous) return { profile: null, bets: [] };
  }

  // Gate 2: book is_public AND public_slug matches AND belongs to owner.
  interface BookRow {
    id: string;
    user_id: string;
    name: string;
    is_public: boolean;
    public_slug: string | null;
    created_at: string;
  }
  const { data: bookRow } = await client
    .from("books")
    .select("id, user_id, name, is_public, public_slug, created_at")
    .eq("user_id", profile.userId)
    .eq("public_slug", bookSlug)
    .eq("is_public", true)
    .maybeSingle();
  if (!bookRow) return { profile: null, bets: [] };
  const book = bookRow as BookRow;

  // Belt-and-braces re-check — the .eq() filters above should have made
  // these impossible, but if the DB is ever restored from a snapshot
  // where the constraint is missing, we still hard-fail closed.
  if (!book.is_public || book.public_slug !== bookSlug) {
    return { profile: null, bets: [] };
  }
  if (book.user_id !== profile.userId) {
    return { profile: null, bets: [] };
  }

  // Gate 3: bets scoped by BOTH user_id and book_id. Paginate to dodge
  // the 1000-row Supabase default.
  const PAGE_SIZE = 1000;
  const MAX_PAGES = 100;
  const allRows: RawBetRow[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const { data: pageRows, error } = await client
      .from("bets")
      .select(PUBLIC_BET_COLUMNS)
      .eq("user_id", profile.userId)
      .eq("book_id", book.id)
      .order("kickoff", { ascending: true })
      // Tiebreaker: thousands of bets share a kickoff date, and paging
      // on a non-unique sort can skip or repeat rows between pages.
      .order("id", { ascending: true })
      .range(from, to);
    if (error) break;
    const rows = (pageRows ?? []) as unknown as RawBetRow[];
    allRows.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }

  // Match the signed-in dashboard, including every real bet unchanged.
  const bets = allRows.filter((row) => !row.id.startsWith("seed-")).map(supabaseRowToImportedBet);
  return { profile, bets };
});

// Shape of a row selected with PUBLIC_BET_COLUMNS.
interface RawBetRow {
  id: string;
  book_id: string | null;
  kickoff: string;
  sport: string;
  league: string | null;
  home: string | null;
  away: string | null;
  event: string;
  market: string | null;
  selection: string;
  odds: number;
  stake: number;
  closing_odds: number | null;
  status: string;
  pl: number;
  source: string;
  imported_at: string;
}

function supabaseRowToImportedBet(
  r: RawBetRow,
): import("./import/types").ImportedBet {
  return {
    id: r.id,
    bookId: r.book_id ?? undefined,
    kickoff: r.kickoff,
    sport: r.sport,
    league: r.league ?? undefined,
    home: r.home ?? undefined,
    away: r.away ?? undefined,
    event: r.event,
    market:
      (r.market as import("./import/types").MarketGuess) ?? undefined,
    selection: r.selection,
    odds: Number(r.odds),
    stake: Number(r.stake),
    closingOdds: r.closing_odds != null ? Number(r.closing_odds) : undefined,
    // tipster / tags / notes / bookmaker are private to the owner and are
    // deliberately not selected for public views.
    status: r.status as import("./import/types").Status,
    pl: Number(r.pl),
    source: r.source,
    importedAt: r.imported_at,
    // `raw` is the optional original-row dump from the importer; not
    // surfaced on public profiles, so we always pass an empty object.
    raw: {},
  };
}
