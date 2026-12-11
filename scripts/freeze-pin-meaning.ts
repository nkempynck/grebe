// Write each Kinship/Branches pin's MEANING into the pin: the stats group it counts under and
// the names of its group clades (FrozenMeaning in src/data/pinnedPuzzles.ts).
//
// A pin stores ids, and ids are only readable while the tree still holds them. New pins carry
// their meaning from the moment they are written; this fills it into rows pinned before that,
// reading it from the tree in this checkout. Run it from the commit whose tree players saw:
// a row from an older tree may name ids this tree has dropped, and those simply stay unnamed
// (counted below), rather than being guessed.
//
// Rows that already carry their meaning are left alone, so a second run changes nothing.
// --refresh rewrites it on FUTURE rows only (after a name-only tree change, so the record
// matches what players will see); a day that has been played keeps the record it has.
//
//   npm run freeze-pins                 # dry run: counts only, writes nothing
//   npm run freeze-pins -- --write      # fill rows that have no meaning yet
//   npm run freeze-pins -- --refresh --write
//
// Requires env: SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.

import { createClient } from "@supabase/supabase-js";
import taxonomy from "../src/data/taxonomy.json";
import augment from "../src/data/taxonomyAugment.json";
import { richNodes, type AugmentDoc } from "../src/data/richTree";
import { buildTree, type TaxonNode, type Tree } from "../src/core";
import { todayKey } from "../src/core/daily";
import { CLADE_COMMON } from "../src/data/cladeNames";
import { SPECIES_COMMON } from "../src/data/speciesCommon";
import {
  decodePuzzle, encodePuzzle, freezeMeaning, type BranchesPuzzle, type KinshipPuzzle,
} from "../src/data/pinnedPuzzles";

const GAMES = ["kinship", "branches"] as const;
type G = (typeof GAMES)[number];
const CHUNK = 200;

const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY."); process.exit(1); }
const write = process.argv.includes("--write");
const refresh = process.argv.includes("--refresh");

// The same tree the app and the pinner build for these two games (see pin-puzzles.ts).
const withCommon = (nodes: TaxonNode[]): Tree =>
  buildTree(nodes.map((n) => {
    const fixed = n.rank === "species" ? SPECIES_COMMON[n.sciName] : CLADE_COMMON[n.sciName];
    return fixed ? { ...n, common: fixed } : n;
  }));
const tree = withCommon(richNodes((taxonomy as { nodes: TaxonNode[] }).nodes, augment as AugmentDoc<TaxonNode>));

const client = createClient(url, key, { auth: { persistSession: false } });
type Row = { game: G; puzzle_date: string; payload: unknown; version: number };
const rows: Row[] = [];
for (let offset = 0; ; offset += 1000) {
  const { data, error } = await client
    .from("daily_puzzles").select("game, puzzle_date, payload, version")
    .in("game", [...GAMES]).order("puzzle_date").range(offset, offset + 999);
  if (error) { console.error(error.message); process.exit(1); }
  rows.push(...(data as Row[]));
  if (!data || data.length < 1000) break;
}

const today = todayKey();
const out: Row[] = [];
for (const game of GAMES) {
  const mine = rows.filter((r) => r.game === game);
  let kept = 0, noGroup = 0, partial = 0, unreadable = 0;
  const badPast: string[] = [];
  for (const r of mine) {
    const p = decodePuzzle(game, r.payload) as KinshipPuzzle | BranchesPuzzle | null;
    if (!p) { unreadable++; continue; }
    const frozen = p.statsGroup !== undefined || p.names !== undefined;
    if (frozen && !(refresh && r.puzzle_date > today)) { kept++; continue; }
    const f = freezeMeaning(tree, p);
    const clades = "tiles" in f ? f.groups.map((g) => g.cladeId) : [f.rootId, ...f.groupIds];
    const missing = clades.filter((id) => !f.names?.[id]).length;
    if (!f.statsGroup) noGroup++;
    if (missing) partial++;
    if ((missing || !f.statsGroup) && r.puzzle_date <= today) badPast.push(r.puzzle_date);
    out.push({ ...r, payload: encodePuzzle(game, f as never) });
  }
  // Counts only: future boards are unplayed, and their contents stay unprinted.
  console.log(
    `${game}: ${mine.length} rows · ${kept} already frozen · ${mine.length - kept - unreadable} to write` +
      ` · ${noGroup} with no stats group · ${partial} with a clade this tree lacks` +
      (unreadable ? ` · ${unreadable} unreadable` : "")
  );
  if (badPast.length) console.log(`  played days not fully readable from this tree: ${badPast.slice(0, 12).join(", ")}${badPast.length > 12 ? ` (+${badPast.length - 12})` : ""}`);
}

if (!write) { console.log(`\nDry run: nothing written. Re-run with --write to write ${out.length} rows.`); process.exit(0); }

// Same (game, puzzle_date) key and version: only the payload gains fields. pinned_at is not
// sent, so it keeps the time the board was pinned.
for (let i = 0; i < out.length; i += CHUNK) {
  const chunk = out.slice(i, i + CHUNK);
  let attempt = 0;
  for (;;) {
    const { error } = await client.from("daily_puzzles").upsert(chunk, { onConflict: "game,puzzle_date" });
    if (!error) break;
    if (++attempt >= 4) { console.error(`Chunk ${i / CHUNK} failed: ${error.message}. Re-run to resume.`); process.exit(1); }
    await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
  }
  console.log(`  …${Math.min(i + CHUNK, out.length)}/${out.length}`);
}
console.log("Done.");
