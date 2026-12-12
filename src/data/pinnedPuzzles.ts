// The frozen-puzzle read layer + per-game resolver registry.
//
// Puzzles are a deterministic function of (date, code, taxonomy, seeding), so
// changing any of those retroactively changes what a PAST date resolves to and
// silently breaks old leaderboards. To stop that, once a day has been played its
// puzzle is PINNED in Supabase (daily_puzzles, see supabase/puzzles.sql) and read
// back from there instead of recomputed. Future code/data changes then only move
// dates that aren't pinned yet.
//
// This module is the single source of truth for "what is a game's puzzle": the
// resolver registry is used BOTH by the client read path (below) and by the
// prefill script that writes the pins, so the two can never diverge.
//
// Read-through contract:
//   • computePuzzle(game, tree, date)  — synchronous generator result. Instant,
//     works offline / with no backend. The fallback for un-pinned/future dates.
//   • fetchPinnedPuzzle(game, date)    — the frozen row from Supabase, or null.
//     RLS returns nothing for a date whose day hasn't arrived, so players can't
//     read ahead. Prefer this over computePuzzle when it resolves non-null.

import type { BranchesBoard, GridBoard, Tree } from "../core";
import { DAILY_EPOCH, todayKey } from "../core/daily";
import { resolveDailyRules, dailyAnswerFor } from "./dailySchedule";
import { gridBoardFor } from "./gridDaily";
import { branchesBoardFor } from "./branchesDaily";
import { mosaicDayFor, mosaicScopeId, mosaicTierForDate } from "../core/mosaic";
import { guardFrom } from "./boardGuardCore";
import { boardGroupOf } from "./clades";
import { supabase } from "./supabase";

export type Game = "lineage" | "kinship" | "branches" | "mosaic";

/** A Lineage daily, fully frozen: the answer plus the rules the player faced. */
export interface LineagePuzzle {
  answerId: string;
  scopeRootId: string;
  winWithin: number;
  assist: boolean;
  tier: number;
}

/** A board's meaning on its day, written beside the ids when it is pinned. The game still
 *  draws its labels from the current tree; these are the record, so an old board can be read
 *  (and its stats grouped) after the tree has renamed or dropped its clades. Optional: a row
 *  pinned before these existed has none until the backfill writes them. */
export interface FrozenMeaning {
  /** The stats group (CLADE_GROUPS id) the board counts under. */
  statsGroup?: string;
  /** The board's group clades by id: common and scientific name as the tree gave them. */
  names?: Record<string, { common?: string; sci?: string }>;
}

/** A Kinship board, frozen by identity (species/clade ids + colour rank + tile
 *  order). Display labels are re-derived from the current tree at read time, so
 *  renaming a clade never changes which puzzle a pinned date is. */
export interface KinshipPuzzle extends FrozenMeaning {
  tier: number;
  groups: { cladeId: string; memberIds: string[]; level: number }[];
  tiles: string[];
}

/** A Branches board, frozen by identity (ids only); the drawn skeleton + labels
 *  are re-derived from the current tree at read time, so a relabelling never
 *  changes which puzzle a pinned date is. */
export interface BranchesPuzzle extends FrozenMeaning {
  tier: number;
  rootId: string;
  leafIds: string[];
  anchorIds: string[];
  slotIds: string[];
  groupIds: string[];
  tray: string[];
}

/** A Mosaic daily: one species, plus the pool it was drawn from and the band it was drawn for.
 *
 *  The picture is NOT frozen. It is fetched live from Wikipedia at play time, so a photograph
 *  swapped upstream changes the tiles a pinned date shows. That is deliberate: freezing a URL
 *  would pin a file that can be deleted, and the puzzle is the animal, not the photograph. */
export interface MosaicPuzzle {
  answerId: string;
  scopeRootId: string;
  tier: number;
  /** How many times this answer was dealt before (v6+). Picks the photograph, so a repeat
   *  shows a different one: 0 or absent is the usual picture, n the n-th alternate. */
  photo?: number;
}

export interface PuzzleByGame {
  lineage: LineagePuzzle;
  kinship: KinshipPuzzle;
  branches: BranchesPuzzle;
  mosaic: MosaicPuzzle;
}

/** How the DB stores a puzzle: the resolved payload, base64'd so a glance in the
 *  Supabase table editor doesn't spoil upcoming answers (obfuscation, not
 *  security — the RLS date-gate is the real wall). */
interface StoredPayload {
  enc: string;
}

// ---- utf8-safe base64 (payloads are a handful of ASCII ids — tiny) ----
function b64encode(s: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(s)));
}
function b64decode(s: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
}

/** Extra input a generator may want that it cannot derive from (tree, date) alone.
 *
 *  Optional by construction: the client fallback passes nothing, so computing a puzzle stays
 *  cheap and offline. Only the pinner fills this in, and only the pin is authoritative. */
export interface ComputeOpts {
  /** Species another game is already using on a date, so Mosaic does not deal the same animal
   *  twice on one day. Reaches mosaicAnswerFor's `avoidOn`.
   *
   *  Pin-time only, and it has to be: the answer walk asks this for EVERY date from the anchor
   *  onward, and the honest source is the other games' pinned boards, which the client cannot
   *  read in bulk. Regenerating them instead would put two board generators on a render path,
   *  which is seconds of work per day, per day walked. */
  avoidOn?: (dateKey: string) => ReadonlySet<string>;
}

interface Resolver<G extends Game> {
  game: G;
  /** Bump when this game's generation logic changes, so a pin records which
   *  version produced it (diagnostics; the pin itself stays authoritative). */
  version: number;
  /** The canonical puzzle for a date, from the committed generator. Returns null
   *  only if the tree can't field one. This is the fallback AND what the pinner
   *  freezes. */
  compute(tree: Tree, date: string, opts?: ComputeOpts): PuzzleByGame[G] | null;
  encode(p: PuzzleByGame[G]): StoredPayload;
  decode(raw: StoredPayload): PuzzleByGame[G];
}

const lineageResolver: Resolver<"lineage"> = {
  game: "lineage",
  // v2: the in-set tree was rebuilt Wikipedia-first (different species set, names, and
  // pageview prominence), so the daily answer a date resolves to changed.
  //   v3: the daily is now a weekday RESOLUTION ramp (family Mon/Tue → genus Wed → species
  //   Thu–Sun; assist off at the weekend), scope is a decoupled spaced variety draw, the
  //   answer pick pre-filters to rank-eligible species on family/genus days, and winTargetId
  //   no longer balloons past a mis-ranked ancestor (Sauria). Scope/winWithin/assist/answer
  //   all moved for most dates. Re-pin un-played future dates (Admin ▸ Pins ▸ Re-pin, or
  //   npm run pin -- --force); past pins stay frozen.
  // v4 (2026-08-14): no Lineage code change, but the shipped taxonomy did change — 20 base
  //   species whose "common name" was really a scientific synonym lost it (patch-latin-names),
  //   which moves any answer/scope draw that touched them. Re-pin un-played future dates.
  // v5 (2026-09-05): again no Lineage code change, but the base tree lost a species —
  //   Ameranthropoides loysi, "De Loys's ape", a 1929 hoax named from one photograph, which
  //   the base pool carried because the cryptid exclusion only ever screened the augment.
  //   The answer is `xmur3(date::scope) % leaves.length` into a list of ids, so removing one
  //   leaf moves every unpinned draw in any scope containing it. More to the point, a pinned
  //   future answer_id pointing AT it would now dangle and break that whole day. → re-pin
  //   un-played future dates.
  // v6 (2026-12-11): no Lineage code change. Base birds are regrouped to follow their Clements
  //   genus and family, and the base names now come from the current naming steps (sourced names
  //   added where true, false ones dropped), which moves scopes, targets and draws. → re-pin.
  //   Same version: the species of scripts/added-species.json joined before anything was pinned
  //   at v6.
  version: 6,
  compute(tree, date) {
    const rules = resolveDailyRules(date);
    return {
      answerId: dailyAnswerFor(tree, date),
      scopeRootId: rules.config.scopeRootId,
      winWithin: rules.config.winWithin,
      assist: rules.assist,
      tier: rules.tier,
    };
  },
  encode: (p) => ({ enc: b64encode(JSON.stringify(p)) }),
  decode: (raw) => JSON.parse(b64decode(raw.enc)) as LineagePuzzle,
};

/** A board's clade ids (Kinship's groups; Branches' root and groups) and the ids its stats
 *  group is read from, clade ids first (see boardGroupOf). */
function boardParts(p: KinshipPuzzle | BranchesPuzzle): { clades: string[]; all: string[] } {
  if ("tiles" in p) {
    const clades = p.groups.map((g) => g.cladeId);
    return { clades, all: [...clades, ...p.tiles] };
  }
  const clades = [p.rootId, ...p.groupIds];
  return { clades, all: [...clades, ...p.leafIds] };
}

/** A copy of a board with its meaning (stats group + group names) read from `tree` and
 *  written in. Used at pin time, and by the backfill for rows pinned before these fields
 *  existed. Ids the tree does not know get no name, and a board none of whose ids the tree
 *  knows gets no stats group: missing is honest, a guess is not. */
export function freezeMeaning<P extends KinshipPuzzle | BranchesPuzzle>(tree: Tree, p: P): P {
  const { clades, all } = boardParts(p);
  const names: Record<string, { common?: string; sci?: string }> = {};
  for (const id of clades) {
    const n = tree.byId.get(id);
    if (!n) continue;
    names[id] = { ...(n.common ? { common: n.common } : {}), ...(n.sciName ? { sci: n.sciName } : {}) };
  }
  const statsGroup = boardGroupOf(tree, all);
  return { ...p, ...(statsGroup ? { statsGroup } : {}), names };
}

/** The stats group a pinned board counts under: the frozen one when the row has it, else
 *  read from `tree` (null when the tree knows none of the board's ids). */
export function pinnedStatsGroup(tree: Tree, p: KinshipPuzzle | BranchesPuzzle): string | null {
  return p.statsGroup ?? boardGroupOf(tree, boardParts(p).all);
}

const kinshipResolver: Resolver<"kinship"> = {
  game: "kinship",
  // v5: difficulty = MEDIAN PAIRWISE MRCA separation of the four groups (maxed with
  // obscurity), reveal mode (name+pic → name-only → picture-only) the primary lever;
  // the pool was expanded (augment adds out-of-set genera + whole families) and members
  // are now sampled weighted by pageviews. Board identity changed → re-pin un-played
  // future dates (Admin ▸ Pins ▸ Re-pin); past pins stay frozen.
  //   v6: anti-repeat now bars any INDIVIDUAL group (clade) from recurring within a week
  //   — not just the exact four-category SET — so back-to-back boards no longer share 3 of
  //   4 groups (and their famous species); and the anti-repeat replay is anchored before
  //   the pre-launch days (was DAILY_EPOCH, which gave pre-launch previews empty history).
  //   The board sequence shifted for most dates → re-pin un-played future dates.
  // v7 (2026-08-14): difficulty and data both moved. Mammal containers must now sit half a
  //   rank closer than the day's band (CLASS_BAND_SHIFT), boards carry at most two
  //   hard-to-name groups, two accentors left the mint family they had been grafted into,
  //   and 51 Latin-synonym "common names" became Latin-pool filler. Board identity changed
  //   at most dates → re-pin un-played future dates.
  // v8 (2026-08-16): two rank-free distance gates. Separation is read off the RANK of a
  //   pair's MRCA and most of the tree carries no rank to read — 88% of fish boards and 82%
  //   of bird ones resolve all the way up to `infraclass` — so those classes scored a
  //   near-constant 4 and four different bird ORDERS cleared every difficulty gate onto a
  //   Sunday. Counting splits needs no ranks: every day a board's tightest pair must be
  //   genuinely tight (110 boards in two years had nothing confusable on them at all → 0),
  //   and the picture-only weekend also caps the median spread (37 → 0). Amphibians get one
  //   unit of slack, their subtree being too coarse to reach the flat cap. Board identity
  //   changed at most dates → re-pin un-played future dates.
  // v9 (2026-08-17): the separation ruler can finally see birds and fish, and the anti-repeat
  //   memory is no longer fiction. `infraclass` scored 4 — the trap floor — but the only
  //   infraclasses the walk reaches are Neognathae and Teleostei, so "these two share nothing
  //   below all modern birds" read as "confusably close" and four different bird ORDERS
  //   cleared every gate (38 such boards over two years → 0). Corrected to 1, which is only
  //   safe now that the 54 orders below it carry a sepRank of their own; and birds and fish
  //   take the relaxed tightest-pair floor, their orders being the honest unit of confusion
  //   (a bird order is kingfishers-and-rollers tight, Carnivora spans cats to seals). Variety
  //   improves rather than pays for it: 420 distinct boards over 730 days against 405, and
  //   725 near-repeats against 925. SEPARATELY, the anti-repeat replay now takes the boards
  //   really served from the pinned rows instead of regenerating the past with today's code
  //   (see setServedGridHistory) — every generator change had been rewriting the history it
  //   was meant to avoid. Board identity changed at most dates → re-pin un-played future
  //   dates.
  // v10 (2026-08-20): no generator change at all — the TREE moved under it. New genera were
  //   grafted onto their family instead of their subfamily, so `Ovis` sat beside `Caprinae`
  //   rather than inside it and a board could show a group of sheep next to "Sheep & goats"
  //   (nine such boards in the next year; see scripts/pull-genus-anchors.mjs). Bumped anyway,
  //   because the version is how the admin calendar tells a repinned date from one still
  //   holding an old-tree board, and board identity moved at most dates: freed of the split,
  //   Caprinae stopped being the year's most-reused group at 24 boards. → re-pin un-played
  //   future dates.
  // v11 (2026-08-21): two changes that measure as one. The `named` rank tier is gone, so a
  //   Latin-labelled group no longer ranks below an equally recognisable common-named one —
  //   the label is the reveal, not the puzzle, and the small set of common-named groups was
  //   saturating the anti-repeat window while famous Latin ones idled. And 22 unnamed
  //   junctions became real clades (see scripts/patch-junction-splits.mjs), so goats, garter
  //   snakes, clownfish and nightjars can be groups at all. Together: distinct groups 249 ->
  //   267, distinct four-group sets 291 -> 345, max reuse of any one group 17 -> 12, off-band
  //   boards 27 -> 17. Latin LABELS go 65% -> 77% of slots; Latin TILES stay at 1%, so what
  //   players read while playing is unchanged. Every board moves → re-pin un-played future
  //   dates.
  // v12 (2026-09-05): two changes. A group may no longer be followed by its own ANCESTOR or
  //   DESCENDANT within the anti-repeat window. The window compared clade ids, and
  //   mixed-granularity containers put a group and its child in one candidate pool, so
  //   2026-09-03 followed 09-02 with Cebidae → Callitrichinae and Atelidae → Atelinae: four
  //   "fresh" ids, two of them yesterday's groups one rank down, on a second consecutive
  //   Simiiformes board. Consecutive-day nesting 6·7 → 0·0 a year with no measurable variety
  //   cost (distinct sets 345·341 → 334·343, all inside the noise band). And the tree lost
  //   De Loys's ape, so any board that used it as a tile is now invalid. → re-pin un-played
  //   future dates.
  // v13 (2026-10-04): groups on a board sit at matching depth (levelOrder: the same number of
  //   named steps below the container, within LEVEL_SLACK), and every named group, Latin or
  //   English, is offered as itself, so genera no longer get stranded under a newly named
  //   clade. A board may not share three groups with one from the last 30 days. Plants come
  //   only on easy days and inside the band. Every tile has a real photograph. A shared name
  //   word only counts against a group when no other group on the board shows it, so look-alike
  //   groups ("… whale", "… warbler") can appear. Difficulty reads each pair through the
  //   look-alike table (src/core/lookalike.ts): Bovidae counts looser, snakes, fish, frogs and
  //   moths tighter. The rich tree grew (augment add-only: Wikidata English names, a pageview
  //   floor) and gained clade names from Open Tree, the Mammal Diversity Database and the
  //   Catalogue of Life. → re-pin un-played future dates.
  // v14 (2026-10-04): no two tiles on one board may read the same. A few species share an
  //   English name across genera, and eleven of those names were wrong outright (the large
  //   white butterfly was "Cabbage moth"), now corrected. → re-pin un-played future dates.
  // v15 (2026-10-05): plants on Tuesdays only, no longer Mondays. → re-pin un-played future
  //   dates.
  // v16 (2026-10-05): plant boards span orders (one confusable pair, the other groups from
  //   elsewhere in the plants) instead of four groups from one order. Maianthemum and
  //   Sansevieria moved out of the nightshades; shorebirds, pelicans and herons, crocodiles
  //   and some cockroach and mantis groups get back the ranks a mis-ranked ancestor had
  //   stripped. → re-pin un-played future dates.
  // v17 (2026-10-05): a board may not share three groups with one from the last 60 days
  //   (was 30), so the same three groups no longer return after six weeks. → re-pin un-played
  //   future dates.
  // v18 (2026-10-05): a step easier every day (Mon 2-3, Tue 2.5-3.5, Wed-Fri 3-4.5, Sat 4-6, Sun 4.5-6);
  //   a fourth group may come from anywhere in the class, so easy days can carry an outgroup;
  //   mammals shift +0.5 only from Wednesday; no class two weeks running on one weekday; a
  //   species stays away 75 days, not 45; turtles, songbirds, gamebirds, beetles, orthopterans
  //   and mantises count as look-alikes; Mon-Tue allow one confusable pair, not of a look-alike
  //   family's genera, and no trio; on name days no name word runs through three groups; spider
  //   and amphibian boards sit a step further apart, insect boards half a step. Family bags in
  //   the rich tree resolved. → re-pin un-played future dates.
  // v19 (2026-12-11): no code change. The rich tree is rebuilt from Open Tree's synthesis over
  //   every species (weak bird placements follow Clements), and joined labels that stopped
  //   describing their clade are dropped while 43 new ones are added. → re-pin un-played dates.
  //   Same version: the species of scripts/added-species.json joined before anything was pinned
  //   at v19.
  //   Same version again: the shared-word rules count neighbouring words closed up too, so
  //   "tree frog" matches "treefrog" (nameWords.ts).
  //   Same version again: a board's clade used in the last 30 days costs a little
  //   (GRID_CLADE_SPACING).
  version: 19,
  compute(tree, date) {
    const board = gridBoardFor(tree, date);
    if (!board) return null;
    return freezeMeaning(tree, {
      tier: board.tier,
      groups: board.groups.map((g) => ({ cladeId: g.cladeId, memberIds: g.memberIds, level: g.level })),
      tiles: board.tiles,
    });
  },
  encode: (p) => ({ enc: b64encode(JSON.stringify(p)) }),
  decode: (raw) => JSON.parse(b64decode(raw.enc)) as KinshipPuzzle,
};

const branchesResolver: Resolver<"branches"> = {
  game: "branches",
  // v2: an anchor (prefilled tree species) may no longer share a name word with any
  // answer tile ("Gould's wattled bat" beside "Chocolate wattled bat"), which gave
  // the placement away; a group with no clean anchor now goes unanchored.
  //   v2.1/2.2 (same stored version — nothing was pinned at v2 yet): worked-example
  //   anchors sit in a DIFFERENT branch of the group than the slot (never the
  //   answer's own final clade); labelled CONTEXT CLADES (non-answer families, each
  //   with a representative species) fill the tree and teach by elimination; the
  //   collision rule is now distinctive-word (only a word unique to one answer is a
  //   give-away, so all-"squid" boards still populate); and container choice is
  //   depth-biased by tier (easy = spread-out groups, hard = tight siblings).
  //   v3: the shared Kinship/Branches rich tree was expanded (augment now adds out-of-set
  //   genera AND whole families via OTL topology), so the container/species pool — and
  //   thus which boards a date produces — changed.
  //   v4: Kinship-parity + fairness overhaul. (a) NO CROSS-CLASS boards — a container
  //   spanning ≥2 classes (Amniota/Bilateria) can't host a board (broadGroupOf), and the
  //   day's class is LOCKED once & chosen uniformly so no lineage floods a tier (fixes the
  //   plant/mammal bias); plants/molluscs gated to Thu+, spiders to the weekend. (b)
  //   Difficulty by MRCA-RANK separation (shared medianSeparationTier), not raw depth. (c)
  //   SHARED-WORD FLOOR on the tray (2→4) counted on HEAD NOUNS ("sparrow", not "-tailed").
  //   (d) Slot/anchor species weighted-random by pageviews; slots are common-named only.
  //   Board identity changed at every tier.
  //   v5: worked-example anchors are placed FIRST (before context-clade decoys) and now
  //   sit in the slot's OWN final branch (slotBranchLeaves) — the strongest recognition
  //   hint — so slots are placeable by recognition instead of a cold guess; the anchor
  //   budget is bumped ×1.1 (capped one per slot) to lift easy/mid coverage. The
  //   distinctive-word give-away guard is unchanged. Fixes the near-zero in-group anchor
  //   coverage that made gentle/tricky boards (incl. Daily #1) too hard. Board identity
  //   changed at most tiers → re-pin un-played future dates.
  // Board identity changed → re-pin un-played future dates (Admin ▸ Pins ▸ Re-pin,
  // or npm run pin -- --force); past pins stay frozen.
  // v6 (2026-08-14): no Branches code change, but it reads the same rich tree Kinship does,
  //   and that tree changed (accentor re-parenting, 51 cleared Latin names). Re-pin.
  // v7 (2026-08-17): again no Branches rule change, and again the ground moved under it.
  //   Branches grades a board by the same medianSeparationTier Kinship does, so correcting
  //   `infraclass` and ranking the 54 orders re-scores its bird and fish boards too: 130 of
  //   365 days draw a different board, none fails to generate, no weekday tier moves. Its
  //   anti-repeat replay also takes the really-served boards now (setServedBranchesHistory).
  //   Re-pin un-played future dates.
  // v8 (2026-08-17): a PER-GROUP anti-repeat window, the counterpart to the grid's. Branches
  //   guarded only the exact board signature, so a board counted as fresh the moment one
  //   species differed and individual groups came straight back: over a year 1368 group
  //   reappearances, 210 inside a week, 63 inside three days, the soonest the very next day.
  //   Two boards four days apart shared three of six groups. Now a board reusing a group seen
  //   inside 14 days ranks below one that does not, and when every candidate repeats — thin
  //   classes like amphibians and bivalves field few containers — the mildest repeat wins
  //   rather than the first found. Measured over 365 days: repeats inside a week 210 -> 37,
  //   inside three days 63 -> 10, most-used group 32 -> 20, median gap 36 -> 46 days, all 365
  //   days still field a board and the separation gradient is unmoved (2.44 -> 2.47).
  //   Re-pin un-played future dates.
  // v9 (2026-08-20): the same tree fix as Kinship v10, which Branches shares. Seven boards in
  //   the next year labelled a clade AND a genus inside it (Arvicolinae over Microtus four
  //   times, Colobinae over Semnopithecus twice, Lutrinae over Lontra once) → 0. Variety is
  //   untouched: 295/365 distinct group-sets either way and an identical tier histogram.
  //   → re-pin un-played future dates.
  // v10 (2026-08-21): the 22 junction splits Kinship v11 describes; Branches shares the tree.
  //   41% of boards move (the `named` change is Kinship-only and does not touch this
  //   generator). → re-pin un-played future dates.
  // v11 (2026-08-30): prefilled species stop being a difficulty lever. One tapering budget
  //   covered both worked examples and context species and it reached zero on Sunday:
  //   2026-08-30 served four clams over four unlabelled Latin clades with nothing placed
  //   anywhere, and 14 of 26 Sundays had that shape. Now the taper governs worked examples
  //   alone (floored at one per four slots); context species in non-answer clades draw on a
  //   separate FLAT budget and fill up to three species each, so a hard board is tight
  //   rather than empty. Branches beside the answer region can top that fill up, but only
  //   where in-region context already exists — never as a substitute for it, since a board
  //   filled purely from outside grows rich in the half of the picture that isn't the
  //   puzzle. Nothing ever pads a board from INSIDE its answer groups: that only adds
  //   worked examples, which would make the thinnest boards the easiest. A region with
  //   nothing beside its answers (the bivalves) stays sparse on purpose. The give-away
  //   guard was also blocking every candidate in same-word regions (an all-lizard board
  //   drew empty), so it now forgives a word ONLY where the prefill sits in the very clade
  //   whose answer carries it AND that clade's label already shows it ("Green iguana" under
  //   "Iguanas"). Both halves are load-bearing: without the label test, gibbons pre-filled
  //   in Nomascus and Hylobates leave Hoolock as the only gibbon genus still empty and place
  //   the tray's one gibbon by elimination. Over 182
  //   days: boards with context carry 5-8 prefilled species where they carried ~3, every
  //   board has at least one (26 Sundays had none), and hard days still leave most answer
  //   clades cold. A board is capped at 12 species total, because the radial view lays its
  //   tips around a fixed wedge and a 14-leaf board collided with itself.
  //   → re-pin un-played future dates.
  // v12 (2026-08-30): the day's broad class is no longer a hard lock. It was drawn once and
  //   every one of the 24 attempts had to stay inside it, so a thin class repeated itself on
  //   a weekly cadence: the bivalves field ONE container, so each attempt rebuilt the same
  //   four clam orders, the ladder had nothing fresh to rank and served that same board
  //   again — 08-30 and then 09-06, with Rat snakes and Lampropeltis running 09-07, 09-14
  //   and 09-21. A class that has nothing fresh left now hands over to the next class
  //   (BRANCHES_CLASS_ATTEMPTS, ordered per day) instead of settling. Element 0 of that
  //   order IS the old locked draw, so any day that can field a fresh board is unchanged,
  //   and with no history (the seed path) the survey never leaves the first class at all.
  //   Answer-clade repeats inside a fortnight over a year: 52 → 0. Class mix stays flat
  //   (mammals 17% at the top, molluscs 7%, spiders 4%). The per-group window also counts
  //   ANSWER clades only now — pricing the context clades too had saturated it — and no two
  //   clades on a board may share a LABEL. → re-pin un-played future dates.
  // v13 (2026-08-30): a board's identity for anti-repeat is its ANSWER CLADES, not its
  //   species. Keyed on species, two boards counted as different the moment one prefill
  //   differed, so the same clade set came back inside the 60-day window 20 times a year,
  //   some after five weeks — the same puzzle with different animals in it. Kinship has
  //   always keyed on its group set and scores zero; Branches now does too, 20 → 0. The
  //   species key caught nothing this one misses, since the species follow from the clades.
  //   setServedBranchesHistory therefore REQUIRES groupIds: without them a served day
  //   signs as the empty string and the board that was just played comes straight back.
  //   → re-pin un-played future dates.
  // v14 (2026-09-05): no Branches code change. The rich tree lost De Loys's ape, a named
  //   species with enough pageviews to be an eligible leaf, so any pinned board carrying it
  //   references an id the tree no longer has. None of the served rows used it, but the
  //   future ones were written against the old tree and can't be read back with the anon
  //   key. → re-pin un-played future dates.
  // v15 (2026-10-03): Kinship's made-up labels ("Phodopus & Mesocricetus", TaxonNode.synthetic)
  //   are no longer names here, so they stop being answer or context clades and real genera
  //   come back in their place. → re-pin un-played future dates.
  // v16 (2026-10-04): tray tiles need a real photograph, difficulty reads pairs through the
  //   look-alike table Kinship uses, and a prefill is barred when its Latin name carries a word
  //   distinctive to one answer (it is shown when the English name would tell). The day's class
  //   is drawn weighted by how many boards it can field, so thin classes (amphibians, molluscs)
  //   stop recycling their few boards. The shared rich tree grew and gained sourced clade names
  //   and English group names. → re-pin un-played future dates.
  // v17 (2026-10-04): no Branches code change; eleven species took corrected English names,
  //   which Branches' name checks read. → re-pin un-played future dates.
  // v18 (2026-10-05): no Branches code change; Maianthemum and Sansevieria left the nightshades
  //   and a few orders (shorebirds, pelicans and herons, crocodiles) regained their ranks,
  //   which Branches' difficulty reads. → re-pin un-played future dates.
  // v19 (2026-10-05): a fresh board more than a step off its band no longer wins inside the
  //   day's class; the next class is tried first (no more easy boards on hard days). A board
  //   sharing most of its answer groups with one from the last 60 days counts as a repeat, and
  //   a group stays away for 30 days instead of 14. → re-pin un-played future dates.
  // v20 (2026-10-05): a returning group shows species not seen in the last 75 days; family bags in
  //   the rich tree resolved. → re-pin un-played future dates.
  // v21 (2026-12-11): no code change; the rich tree is rebuilt (see Kinship v19). → re-pin.
  //   Same version for the added species (see Kinship v19).
  //   Same version again (nothing pinned at v21 yet): context clades labelled on a board in the
  //   last 30 days, in any role, go behind fresh ones (BRANCHES_LABEL_WINDOW).
  //   Same version: "tree frog" matches "treefrog" in the shared-word rules (see Kinship v19).
  version: 21,
  compute(tree, date) {
    const board = branchesBoardFor(tree, date);
    if (!board) return null;
    const { tier, rootId, leafIds, anchorIds, slotIds, groupIds, tray } = board;
    return freezeMeaning(tree, { tier, rootId, leafIds, anchorIds, slotIds, groupIds, tray });
  },
  encode: (p) => ({ enc: b64encode(JSON.stringify(p)) }),
  decode: (raw) => JSON.parse(b64decode(raw.enc)) as BranchesPuzzle,
};

const mosaicResolver: Resolver<"mosaic"> = {
  game: "mosaic",
  // v1: Mosaic's first pinned schedule. Everything before this was the beta, which SAMPLED an
  // animal when you opened the game rather than reading one from the day, so no date it ever
  // showed was a puzzle anybody else got and there is nothing here to stay compatible with.
  // v2 (2026-09-05): the schedule was re-rolled before anything was pinned, via
  //   MOSAIC_SCHEDULE_SALT — the generator had been run during development and its first
  //   fortnight read out loud, which is a spoiler rather than a bug, and the cheapest moment to
  //   fix it is while no date is frozen. No rule changed; every date moved. Bumped anyway so
  //   that IF a v1 row was written before this landed, the admin calendar flags it as stale
  //   rather than leaving a day silently on the old walk. Re-pin with --force if so.
  // v3 (2026-09-06): the fame floors went up, base 9000 -> 20000 and the opening days
  //   20000 -> 30000. Judged on the FAINTEST animal a floor admits rather than the median: at
  //   9000 the pool bottomed out at the Barn Funnel Weaver and the Eastern Boxelder Bug, which
  //   are not reconstructible from a scrambled photograph however narrow the candidate list
  //   gets. Every date moves, and 109 of the 365 days pinned at v2 held an answer now below the
  //   floor — an answer outside the pool is UNREACHABLE, not merely obscure, because the drill
  //   counts and the candidate list are both built from the pool. Re-pin with --force.
  // v4 (2026-10-02): extinct animals are no longer drawn (TaxonNode.extinct), after Haast's
  //   eagle was served as a museum skull. The draw changed, so every future date moves; the
  //   repin seeds the anti-repeat window from the served rows (setServedMosaicHistory) so the
  //   new schedule does not repeat what players just had. Re-pin with --force.
  // v5 (2026-10-05): the answer must have a real photograph (TaxonNode.photo), as Kinship and
  //   Branches tiles must. → re-pin un-played future dates.
  // v6 (2026-12-11): the anti-repeat window went from 45 to 180 days, enforced by taking recent
  //   answers out of the draw instead of re-rolling, and a repeat now records `photo` so it
  //   shows a different picture. → re-pin un-played future dates.
  // v7 (2026-12-11): no Mosaic code change; the base tree changed (see Lineage v6), which moves
  //   the drill levels and the pool. → re-pin un-played future dates. Same version for the
  //   added species (see Lineage v6), four of which enter the pool.
  version: 7,
  compute(tree, date, opts) {
    const scopeRootId = mosaicScopeId(tree);
    const day = mosaicDayFor(tree, date, scopeRootId, opts?.avoidOn);
    if (!day) return null;
    const base = { answerId: day.answerId, scopeRootId, tier: mosaicTierForDate(date) };
    return day.prior > 0 ? { ...base, photo: day.prior } : base;
  },
  encode: (p) => ({ enc: b64encode(JSON.stringify(p)) }),
  decode: (raw) => JSON.parse(b64decode(raw.enc)) as MosaicPuzzle,
};

const RESOLVERS: { [G in Game]: Resolver<G> } = {
  lineage: lineageResolver,
  kinship: kinshipResolver,
  branches: branchesResolver,
  mosaic: mosaicResolver,
};

export const puzzleVersion = (game: Game): number => RESOLVERS[game].version;

/** Every game, in display order. Mosaic goes last: it is the newest, and the avoider that keeps
 *  its answer off the other boards means it must be RESOLVED after them (see repinFuture). */
export const GAMES: Game[] = ["lineage", "kinship", "branches", "mosaic"];

/** The current generator version of every game — what a fresh pin would record. */
export const currentVersions = (): Record<Game, number> => ({
  lineage: puzzleVersion("lineage"),
  kinship: puzzleVersion("kinship"),
  branches: puzzleVersion("branches"),
  mosaic: puzzleVersion("mosaic"),
});

/** The synchronous generator result for a date — the fallback used for instant,
 *  offline render and for un-pinned/future dates. */
export function computePuzzle<G extends Game>(
  game: G,
  tree: Tree,
  date: string,
  opts?: ComputeOpts
): PuzzleByGame[G] | null {
  return RESOLVERS[game].compute(tree, date, opts);
}

const shiftDateKey = (dateKey: string, delta: number): string => {
  const d = new Date(`${dateKey}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
};

// ---- admin: pin index + bulk re-pin (client, via the pin_puzzle RPC) ----

/** One date's pin state: the version each game is pinned at (absent = not pinned). */
export interface PinnedDay {
  date: string;
  versions: Partial<Record<Game, number>>;
}

/** Every pinned row (admin-only; RLS lets admins read future rows), folded to one
 *  entry per date with each game's pinned version. Paginated so it isn't capped at
 *  PostgREST's default 1000-row page. Best-effort — returns [] on any failure. */
export async function fetchPinnedIndex(fromDate: string = DAILY_EPOCH): Promise<PinnedDay[]> {
  if (!supabase) return [];
  const byDate = new Map<string, PinnedDay>();
  const PAGE = 1000;
  try {
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await supabase
        .from("daily_puzzles")
        .select("game, puzzle_date, version")
        .gte("puzzle_date", fromDate)
        .order("puzzle_date")
        .range(offset, offset + PAGE - 1);
      if (error || !data) break;
      for (const r of data as { game: Game; puzzle_date: string; version: number }[]) {
        const d = byDate.get(r.puzzle_date) ?? { date: r.puzzle_date, versions: {} };
        d.versions[r.game] = r.version;
        byDate.set(r.puzzle_date, d);
      }
      if (data.length < PAGE) break;
    }
  } catch {
    return [];
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Every pinned Kinship and Branches payload, for Mosaic's avoider. Paginated like the index
 *  above; a read failure returns what it has, and the caller loses avoidance for the rest, which
 *  is the same outcome as those days not being pinned. */
async function fetchGuardRows(): Promise<PinnedRow[]> {
  if (!supabase) return [];
  const out: PinnedRow[] = [];
  const PAGE = 1000;
  try {
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await supabase
        .from("daily_puzzles")
        .select("game, puzzle_date, payload")
        .in("game", ["kinship", "branches"])
        .order("puzzle_date")
        .range(offset, offset + PAGE - 1);
      if (error || !data) break;
      out.push(...(data as PinnedRow[]));
      if (data.length < PAGE) break;
    }
  } catch {
    return out;
  }
  return out;
}

export interface RepinProgress {
  done: number;
  total: number;
  failed: number;
}

/** Admin-only: recompute every FUTURE daily for the chosen games with the CURRENT
 *  generators and overwrite its pin via the pin_puzzle() RPC. That RPC refuses any
 *  date ≤ today, and this also skips them client-side, so played/past puzzles (and
 *  their leaderboards) can never be touched — only the not-yet-seen horizon is
 *  refreshed after a generation-logic change. Idempotent per row, so a re-run just
 *  finishes an interrupted pass. Runs with bounded concurrency; reports progress. */
export async function repinFuture(
  tree: Tree,
  opts: {
    from?: string;
    days?: number;
    games?: Game[];
    concurrency?: number;
    onProgress?: (p: RepinProgress) => void;
    /** The rich tree (base + augment). Kinship/Branches boards are generated from
     *  it — pins MUST match what players see, and players play the rich tree. Lineage
     *  and Mosaic always use the base `tree` (their answer pools are the curated in-set). */
    richTree?: Tree;
  } = {}
): Promise<RepinProgress> {
  const empty = { done: 0, total: 0, failed: 0 };
  if (!supabase) return empty;
  const days = Math.max(1, opts.days ?? 730);
  const games = opts.games?.length ? opts.games : GAMES;
  const start = opts.from ?? DAILY_EPOCH;
  const cutoff = todayKey(); // never write today or earlier (mirrors the RPC guard)

  // Mosaic's answer must dodge whatever Kinship and Branches already have in play that day, and
  // the walk asks that question for every date from its anchor onward — including dates this run
  // is not writing. So the answer comes from the PINS, read once, rather than from regenerating
  // two boards per day in the browser. No pins, no avoidance: an unpinned day has no board to
  // clash with.
  let avoidOn: ComputeOpts["avoidOn"];
  if (games.includes("mosaic")) {
    const rows = await fetchGuardRows();
    const map = avoidMapFrom(rows);
    const none: ReadonlySet<string> = new Set();
    avoidOn = (d) => map.get(d) ?? none;
  }

  const jobs: { game: Game; date: string; payload: StoredPayload; version: number }[] = [];
  for (let i = 0; i < days; i++) {
    const date = shiftDateKey(start, i);
    if (date <= cutoff) continue; // future only — the past is frozen
    for (const game of games) {
      // Kinship/Branches generate from the rich tree (what players play); Lineage and Mosaic
      // from the curated base. Fall back to base if no rich tree was supplied.
      const t = game === "lineage" || game === "mosaic" ? tree : opts.richTree ?? tree;
      const p = computePuzzle(game, t, date, { avoidOn });
      if (!p) continue;
      jobs.push({ game, date, payload: encodePuzzle(game, p), version: puzzleVersion(game) });
    }
  }

  const total = jobs.length;
  let done = 0;
  let failed = 0;
  const tick = () => opts.onProgress?.({ done, total, failed });
  tick();

  let idx = 0;
  const worker = async () => {
    while (idx < jobs.length) {
      const job = jobs[idx++];
      try {
        const { error } = await supabase!.rpc("pin_puzzle", {
          p_game: job.game,
          p_date: job.date,
          p_payload: job.payload,
          p_version: job.version,
        });
        if (error) failed++;
      } catch {
        failed++;
      }
      done++;
      tick();
    }
  };
  const lanes = Math.max(1, Math.min(opts.concurrency ?? 6, jobs.length));
  await Promise.all(Array.from({ length: lanes }, worker));
  return { done, total, failed };
}

/** Encode a computed puzzle for storage (used by the prefill script + admin edits). */
export function encodePuzzle<G extends Game>(game: G, puzzle: PuzzleByGame[G]): StoredPayload {
  return RESOLVERS[game].encode(puzzle);
}

/** Decode a stored payload back into a puzzle. Exported for the prefill script, which reads
 *  already-served rows with the service key to seed the generators' anti-repeat history —
 *  see setServedGridHistory in core/grid. Returns null on anything unparseable, so one bad
 *  row degrades that day to "unknown" rather than failing the run. */
export function decodePuzzle<G extends Game>(game: G, raw: unknown): PuzzleByGame[G] | null {
  try {
    return RESOLVERS[game].decode(raw as StoredPayload) as PuzzleByGame[G];
  } catch {
    return null;
  }
}

/** One pinned row as it comes back from the table, before it is decoded. */
export interface PinnedRow {
  game: string;
  puzzle_date: string;
  payload: unknown;
}

/** date -> species another game has in play that day, for Mosaic's pin-time avoider.
 *
 *  Takes ROWS rather than fetching, because the two callers hold different clients: the in-app
 *  re-pin uses the player's session (an admin, who may read future rows) and `npm run pin` uses
 *  the service key. Both decode the same way, so the decoding lives here and the fetching does
 *  not — which also makes this the only part worth testing.
 *
 *  A date with no rows is absent, and the caller reads that as "nothing to avoid". That is the
 *  right reading: a day Kinship and Branches have not been pinned for has no board to clash
 *  with yet. It does mean the avoider is only as complete as the pins, so pin Mosaic LAST. */
export function avoidMapFrom(rows: Iterable<PinnedRow>): Map<string, ReadonlySet<string>> {
  const byDate = new Map<string, { kinship: KinshipPuzzle | null; branches: BranchesPuzzle | null }>();
  for (const r of rows) {
    if (r.game !== "kinship" && r.game !== "branches") continue;
    let day = byDate.get(r.puzzle_date);
    if (!day) { day = { kinship: null, branches: null }; byDate.set(r.puzzle_date, day); }
    if (r.game === "kinship") day.kinship = decodePuzzle("kinship", r.payload);
    else day.branches = decodePuzzle("branches", r.payload);
  }
  const out = new Map<string, ReadonlySet<string>>();
  for (const [date, day] of byDate) out.set(date, guardFrom(day.kinship, day.branches).species);
  return out;
}

/** The frozen puzzle for a date from Supabase, or null when there's no backend,
 *  no pinned row, or the day hasn't arrived (RLS hides future rows from players).
 *  Best-effort: never throws — a failed fetch just falls back to computePuzzle. */
export async function fetchPinnedPuzzle<G extends Game>(game: G, date: string): Promise<PuzzleByGame[G] | null> {
  if (!supabase) return null;
  try {
    const { data, error } = await supabase
      .from("daily_puzzles")
      .select("payload")
      .eq("game", game)
      .eq("puzzle_date", date)
      .maybeSingle();
    if (error || !data) return null;
    const payload = (data as { payload: StoredPayload }).payload;
    if (!payload?.enc) return null;
    return RESOLVERS[game].decode(payload);
  } catch {
    return null;
  }
}

// ---- synchronous cache for past-date lookups ----
// Sync callers (per-clade stats grouping, the admin leaderboard label) recompute
// a PAST date's answer from the generator, which would mislabel history after a
// content change. Priming this cache lets them read the FROZEN answer instead,
// while staying synchronous. Absent key = not primed (→ generator fallback);
// a null value = primed and confirmed to have no pin.
const pinCache = new Map<string, unknown>();
const cacheKey = (game: Game, date: string) => `${game}:${date}`;

/** The cached frozen puzzle for a date: the puzzle, `null` if primed with no pin,
 *  or `undefined` if not primed yet (caller should fall back to the generator). */
export function pinnedPuzzleCached<G extends Game>(game: G, date: string): PuzzleByGame[G] | null | undefined {
  const k = cacheKey(game, date);
  return pinCache.has(k) ? (pinCache.get(k) as PuzzleByGame[G] | null) : undefined;
}

/** Prefetch pinned puzzles for many (past) dates into the sync cache above.
 *  Returns true if it cached any NOT-yet-primed date, so a caller can bump a
 *  render key to re-run dependent lookups exactly once (re-calling with the same
 *  dates then returns false — no re-render loop). Best-effort; never throws. */
export async function primePinnedPuzzles<G extends Game>(game: G, dates: string[]): Promise<boolean> {
  if (!supabase) return false;
  const missing = dates.filter((d) => !pinCache.has(cacheKey(game, d)));
  if (missing.length === 0) return false;
  try {
    const { data, error } = await supabase
      .from("daily_puzzles")
      .select("puzzle_date, payload")
      .eq("game", game)
      .in("puzzle_date", missing);
    if (error) return false;
    const found = new Map<string, StoredPayload>();
    for (const row of (data ?? []) as { puzzle_date: string; payload: StoredPayload }[]) {
      found.set(row.puzzle_date, row.payload);
    }
    // Cache a value for EVERY missing date (null when unpinned) so we don't refetch.
    for (const d of missing) {
      const p = found.get(d);
      pinCache.set(cacheKey(game, d), p?.enc ? RESOLVERS[game].decode(p) : null);
    }
    return true;
  } catch {
    return false;
  }
}

/** Rebuild a full BranchesBoard from a frozen or computed BranchesPuzzle. Ids only, so
 *  it's a straight re-hydration; the UI derives the skeleton + labels from the
 *  current tree. */
export function branchesBoard(date: string, p: BranchesPuzzle): BranchesBoard {
  return { date, tier: p.tier, rootId: p.rootId, leafIds: p.leafIds, anchorIds: p.anchorIds, slotIds: p.slotIds, groupIds: p.groupIds, tray: p.tray };
}

/** Rebuild a full GridBoard (with display labels from the current tree) from a
 *  frozen or computed KinshipPuzzle, so the game can render it unchanged. */
export function kinshipBoard(tree: Tree, date: string, p: KinshipPuzzle): GridBoard {
  return {
    date,
    tier: p.tier,
    tiles: p.tiles,
    groups: p.groups.map((g) => {
      const node = tree.byId.get(g.cladeId);
      return {
        cladeId: g.cladeId,
        label: node?.common ?? node?.sciName ?? g.cladeId,
        sciLabel: node?.sciName ?? "",
        memberIds: g.memberIds,
        level: g.level,
      };
    }),
  };
}
