// MOSAIC — the fourth daily. Identify a species from a photograph that starts at a handful of
// pixels and gains resolution with every wrong guess, with a Mastermind-style character table
// beside it showing which traits your guess shares with the answer.
//
// Pure: tree in, board out. No React and no data layer, and it does not fetch the picture — but
// it does decide WHICH picture. Two draws live here: mosaicAnswerFor, the dated one the game
// runs on, pinned like the other three; and mosaicSampleAnswer, a random one the beta played on
// that now survives only in the admin test bench.
import type { TaxonNode, Tree } from "./types";
import { edgeDistance, leavesUnder, mrca } from "./tree";
import { CHARACTERS, characterValue, NA } from "./mosaicChars";

/** Rung widths in pixels. Full resolution is deliberately NOT a rung: it is the reward for
 *  finishing, so the last thing you play against is still a puzzle.
 *
 *  This starts where the picture first says something, and that correction came from playing
 *  rather than from measuring. The ladder was tuned on a contact sheet where every rung sat in
 *  a row BESIDE the full-resolution photo with the name a hover away — so 3px looked readable,
 *  because the eye had already been told what it was looking at. Cold, against several hundred
 *  animals, 3px and 5px are nothing at all and simply cost two guesses before the game starts.
 *
 *  Mosaic is a RECOGNITION game: the picture is the information channel and the guesses are
 *  attempts at it. That only works if the opening rung carries something, so it begins where a
 *  panda reads as a black-and-white blob and a zebra as a striped quadruped. Anything blinder
 *  turns it into deduction, which is Lineage's job. */
export const MOSAIC_BLUR_LADDER = [11, 15, 20, 27, 36, 48, 64] as const;

/** THE SHIPPING MECHANIC: tiles per side, hardest first. Blur and shuffle destroy opposite
 *  halves of the picture — blur keeps silhouette and loses texture, shuffle keeps every pixel
 *  of texture and loses shape. Playing both settled it: a blurred animal at the hard end is a
 *  coloured smudge with nothing to look at, while a scrambled one always has fur, scales, an
 *  eye, a stripe somewhere in the frame. There is something to reason about on the first rung,
 *  which is the difference between a puzzle and a wait.
 *
 *  Opened up from 20 to 24 a side on 2026-08-30, after the live beta: 400 tiles still left a
 *  cat's eye and whiskers sitting whole in the frame, so the opening rung was reading as a
 *  picture with gaps rather than as a scramble. 576 tiles cuts each one 17% narrower, which
 *  breaks up a face without touching the end of the ladder — the last rung stays 3 because the
 *  reveal is the reward and should not get stingier.
 *
 *  The whole ladder moves with the endpoint rather than only the first rung, since mosaicLadder
 *  resamples this curve for the longer days. */
export const MOSAIC_SHUFFLE_LADDER = [24, 17, 12, 8, 6, 4, 3] as const;

export type MosaicMechanic = "blur" | "shuffle";

/** Blur is kept behind the test bench, not deleted: it is the honest comparison for any future
 *  change to the reveal, and it costs one branch to keep. */
export const MOSAIC_DEFAULT_MECHANIC: MosaicMechanic = "shuffle";

/** The baseline guess count: one more than the rungs, so the final guess is made at the clearest
 *  rung rather than the reveal being wasted on a board nobody gets to answer.
 *
 *  It is a FLOOR, not a fixed rule. Harder days get more (see MosaicAids.guesses), because the
 *  weekend takes the narrowing and the lookup away without giving anything back, and eight
 *  guesses at a scrambled animal with no way to narrow is not a harder puzzle so much as a
 *  shorter one. */
export const MOSAIC_MAX_GUESSES = MOSAIC_BLUR_LADDER.length + 1;

/** Which closeness reading the guess table prints. Both are always computed (see mosaicScore),
 *  so this only decides what is shown.
 *
 *  "both" is not a fourth reading, it is the named rank with the number beside it. It exists
 *  because the two are not a ladder of the same quantity: the rank is coarse and directly
 *  ACTIONABLE (a "same order" reading is a scope you can click into with the drill), the number
 *  is precise and only useful by comparison across several guesses. Measured over 150 pairs the
 *  number carries far more information (4.25 bits against 0.59), which is exactly why it is not
 *  the beginner's reading: information you cannot act on is not help. */
export type MosaicProximityMode = "both" | "named" | "degrees";

/** What the player gets besides the picture, on a given day. */
export interface MosaicAids {
  /** Mon=1 … Sun=7. */
  tier: number;
  /** Look a species up to see the clades it sits in, and jump the filter to one of them. */
  lookup: boolean;
  /** Narrow the pool by clade. Carries the candidate NAME list with it, so losing this is
   *  much more than losing a filter: the weekend is recall, not recognition. */
  subset: boolean;
  proximity: MosaicProximityMode;
  /** How many guesses the day allows. It rises as the aids fall, and the reveal ladder stretches
   *  to fill it, so the extra guesses buy TIME with the picture rather than extra shots at the
   *  clearest rung. See mosaicRung. */
  guesses: number;
}

/** THE WEEK. Mosaic's difficulty is not the picture — every day runs the same ladder against
 *  the same pool — it is how much help you get turning a picture into a name.
 *
 *    Mon/Tue  drill + lookup, rank AND degrees   (Gentle)   8 guesses, 30000 view floor
 *    Wed      drill + lookup, rank              (Tricky)   8 guesses, 20000 view floor
 *    Thu/Fri  drill + lookup, degrees           (Harder)   9 guesses, 20000 view floor
 *    Sat/Sun  drill, degrees                    (Brutal)   9 guesses, 20000 view floor
 *
 *  THE RULE THIS TABLE OBEYS: one lever tightens per boundary, never two. Tuesday to Wednesday
 *  is the deliberate exception, because Wednesday's mechanics are otherwise identical to
 *  Monday's and something has to separate them; the fame floor is that something, and the
 *  degrees column goes at the same time. Wednesday to Thursday moves the closeness reading and
 *  nothing else. Friday to Saturday takes the lookup and nothing else.
 *
 *  WHY THE DRILL IS ON ALL WEEK, including the weekend. Losing it was never one lever among
 *  several: it takes the candidate NAME list with it, and a player who cannot turn "some kind of
 *  bird" into a name has not been given a harder puzzle, they have been given a different and
 *  worse one. The weekend is now the picture, the table, the drill and a number, which is
 *  plenty without being a wall.
 *
 *  WHY THE RANK COMES BEFORE THE NUMBER, when the number measurably carries more information:
 *  see MosaicProximityMode. Short version, the rank is a scope you can click.
 *
 *  The guess count is compensation for the lookup, and it is deliberately small. It buys TIME
 *  with the picture rather than extra shots at the clearest rung: the reveal is resampled onto
 *  more rungs (see mosaicLadder), so the picture comes back in finer steps. It stops at 9,
 *  where it used to reach 10, because 10 was paying for the lost candidate list and the
 *  weekend no longer loses it.
 *
 *  Those are the same four bands, on the same weekdays, as Lineage's resolution ramp — see
 *  DIFFICULTY in data/dailySchedule. Not a coincidence worth engineering around, but the
 *  labels line up, so the two games describe their Wednesday the same way.
 *
 *  Note what this ramp does NOT touch: the character table is on all week, for the same reason
 *  the drill now is. It is the game's mechanic, not an aid. */
const AIDS_BY_TIER: ReadonlyArray<Omit<MosaicAids, "tier">> = [
  { lookup: true,  subset: true, proximity: "both",    guesses: 8 }, // Mon
  { lookup: true,  subset: true, proximity: "both",    guesses: 8 }, // Tue
  { lookup: true,  subset: true, proximity: "named",   guesses: 8 }, // Wed
  { lookup: true,  subset: true, proximity: "degrees", guesses: 9 }, // Thu
  { lookup: true,  subset: true, proximity: "degrees", guesses: 9 }, // Fri
  { lookup: false, subset: true, proximity: "degrees", guesses: 9 }, // Sat
  { lookup: false, subset: true, proximity: "degrees", guesses: 9 }, // Sun
];

/** Weekday difficulty tier for a date (Mon=1 … Sun=7) — matches dailySchedule and the other
 *  two games, so a "tier 5" board means the same weekday everywhere. */
export function mosaicTierForDate(dateKey: string): number {
  const day = new Date(`${dateKey}T00:00:00Z`).getUTCDay(); // Sun=0 … Sat=6
  return ((day + 6) % 7) + 1;
}

/** The aids for a tier 1…7, clamped. Split from the date so the test bench can force one. */
export function mosaicAids(tier: number): MosaicAids {
  const t = Math.min(7, Math.max(1, Math.round(tier) || 1));
  return { tier: t, ...AIDS_BY_TIER[t - 1] };
}

/** The aids for a date. */
export function mosaicAidsFor(dateKey: string): MosaicAids {
  return mosaicAids(mosaicTierForDate(dateKey));
}

/** Mosaic is an ANIMAL game. Rye, durum wheat and a nematode all cleared the fame floor in the
 *  first staged week, and none is a puzzle: a pixelated grass is indistinguishable from any
 *  other pixelated grass, and nobody pictures a nematode. Fame selects for article popularity,
 *  which for a crop has nothing to do with whether its photograph is recognisable. Restricting
 *  the pool is the honest fix. Guesses are held to the same scope (MosaicGame): a plant guess
 *  could only tell you what you already know, that the answer is not a plant. */
export const MOSAIC_SCOPE_SCI = "Metazoa";

/** The animal root, or the whole tree if this snapshot has no Metazoa node. */
export function mosaicScopeId(tree: Tree): string {
  for (const n of tree.byId.values()) if (n.sciName === MOSAIC_SCOPE_SCI) return n.id;
  return tree.rootId;
}

/** Below this many Wikipedia pageviews a species is not a fair answer. The floor from Wednesday
 *  on; Monday and Tuesday sit higher (see MOSAIC_MIN_VIEWS_FAMOUS).
 *
 *  IT WENT 20000 -> 9000 -> 20000, and the round trip is the useful part. The argument for
 *  dropping it was real: once the drill is narrow the candidate NAMES are on screen, so an
 *  unfamiliar animal is recognisable even when it is not recallable, and 9000 nearly doubled
 *  the pool to 942 while pulling the median day off the headline species.
 *
 *  What that missed is that recognising a name is not the whole job — you still have to get
 *  there from a scrambled photograph. Judge a floor by the FAINTEST animal it admits, not the
 *  median. At 9000 that is the Barn Funnel Weaver, the Eastern Boxelder Bug, the Red garra and
 *  the Asian Snakehead: animals most players could not pick out of a line-up. At 20000 it is
 *  the Arctic tern, the Asian hornet and Cuvier's beaked whale — still a stretch, still
 *  nameable.
 *
 *  The pool is comfortably larger than MOSAIC_ANTI_REPEAT_WINDOW at one board a day. */
export const MOSAIC_MIN_VIEWS = 20000;

/** …and the higher floor the opening days draw against: 308 animals, median 49000 views
 *  against the base pool's 472 and 37000.
 *
 *  This is Monday and Tuesday's ONLY difference from Wednesday, so it has to be a real step,
 *  and it is the whole reason Wednesday exists as its own band. At this floor the faintest
 *  animals a Monday can deal are the snowy owl and the North American beaver. */
export const MOSAIC_MIN_VIEWS_FAMOUS = 30000;

/** The obscurity floor for a tier.
 *
 *  READ THIS BEFORE CHANGING IT. This used to be `aids.subset ? base : higher`, on the reasoning
 *  that an unfamiliar animal is fair when you can RECOGNISE its name in a candidate list and
 *  unfair when you have to recall it cold. That reasoning was sound and its wiring was a trap:
 *  the moment the drill went on all week the condition became constant, every day silently
 *  collapsed to the base floor, and the weekend would have got MORE obscure by accident while
 *  looking like nothing had changed. The floor is now stated per band, where it can be read. */
export function mosaicMinViews(tier: number): number {
  return tier <= 2 ? MOSAIC_MIN_VIEWS_FAMOUS : MOSAIC_MIN_VIEWS;
}

export interface MosaicCell {
  characterId: string;
  /** The guess's own value for this character. */
  value: string;
  /** Whether it matches the answer. `null` when either side is n/a — a plant has no leg
   *  count, and scoring that as agreement or disagreement would both be lies. */
  match: boolean | null;
}

export interface MosaicGuess {
  node: TaxonNode;
  correct: boolean;
  cells: MosaicCell[];
  /** How far it landed, as a named rank. Shown on the two "named" days. */
  proximity: MosaicProximity;
  /** How far it landed, as Lineage's temperature 0…100. Shown on every other day. */
  degrees: number;
}

export interface MosaicBoard {
  date: string;
  answerId: string;
  /** Pool the guess bar offers and the answer was drawn from. */
  scopeRootId: string;
}

/** xmur3, as everywhere else in the codebase — a board must be a pure function of its date. */
function xmur3(str: string): number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}

/** Species eligible to BE the answer: famous enough to be identifiable from a photo. Sorted so
 *  the pick is stable regardless of tree iteration order. */
export function mosaicPool(
  tree: Tree,
  scopeRootId: string,
  minViews: number = MOSAIC_MIN_VIEWS
): string[] {
  return leavesUnder(tree, scopeRootId)
    .filter((id) => {
      const n = tree.byId.get(id);
      return n?.rank === "species" && n.common && (n.views ?? 0) >= minViews;
    })
    .sort();
}

/** Every species the drill, the lookup and the candidate list may show. NOT the answer pool.
 *
 *  These are two different questions and conflating them was a bug players could see. The
 *  ANSWER pool is fame-filtered, because an animal nobody can name is not a puzzle. What you may
 *  GUESS was never filtered that way: every animal in the tree is typeable, and a guess that
 *  cannot win is still a probe worth spending.
 *
 *  The drill counted the answer pool, so it published the fame floor. Narrowing to a clade
 *  listed only its famous members under the heading "it could be", while the guess bar offered
 *  the rest of the clade in the same breath — and the absence of a species from that list WAS
 *  the statement that it is not famous enough to be dealt. Counting every species says nothing
 *  about which of them the game would draw from.
 *
 *  No `common` requirement either, for the same reason: a Latin-only species is guessable by its
 *  scientific name, so it belongs in a list of what sits here. */
export function mosaicBrowseSet(tree: Tree, scopeRootId: string): string[] {
  return leavesUnder(tree, scopeRootId)
    .filter((id) => tree.byId.get(id)?.rank === "species")
    .sort();
}

/** One weighted draw. Weighted toward the better-known end of the pool, like Lineage, so the
 *  median day is a species people have actually heard of. A zero weight is never drawn, which
 *  is how the dated walk keeps recent answers out. */
function drawFrom(pool: string[], weights: number[], total: number, seed: string): string {
  const u = (xmur3(seed) / 4294967296) * total;
  let acc = 0;
  let last = pool.length - 1;
  for (let i = 0; i < pool.length; i++) {
    if (weights[i] <= 0) continue;
    acc += weights[i];
    last = i;
    if (u < acc) return pool[i];
  }
  // Floating-point drift past the last bucket: the last species that had weight.
  return pool[last];
}

/** How much one recent appearance costs a group in the next draw, and how far back "recent"
 *  reaches. Measured over 40,000 boards, against no cooldown at all:
 *
 *      penalty  window   back-to-back   longest run   five in a row   birds
 *      none              20.0%          8             1 in 288        28.5%
 *      0.5      2        11.1%          5             1 in 6667       25.8%
 *      0.25     3         6.3%          3             none            22.8%
 *      0.1      4         3.6%          3             none            19.6%
 *      0 (ban)  2         0.0%          1             none            22.4%
 *
 *  0.25 over 3 is the pick. It ends the runs without flattening the pool into a rota: an
 *  outright ban means a player never once sees two mammals together, which reads as a rule
 *  rather than as chance. No group starves, because none is above 30% to begin with. */
export const MOSAIC_GROUP_PENALTY = 0.25;
export const MOSAIC_GROUP_WINDOW = 3;

/** One answer drawn at play time instead of from the date. THE BETA'S DRAW.
 *
 *  Mosaic is meant to become a daily like the other three, pinned and the same for everyone;
 *  mosaicAnswerFor below is that draw and is what it will ship on. Until then the beta samples,
 *  because a dated board needs its images built and staged ahead of time and a sampled one can
 *  just ask Wikipedia for whichever species it drew. Nothing here is a decision against the
 *  daily: when the pin arrives this becomes the "play another" button and the schedule takes
 *  over the opening board.
 *
 *  Weighted exactly like the dated draw (views^0.3), so the median board is the same kind of
 *  animal either way and the beta's difficulty carries over.
 *
 *  `exclude` keeps the draw off species that would give something away or bore: today's Kinship
 *  and Branches tiles, and anything already dealt this sitting. They are given zero weight
 *  rather than filtered out, so pool and weights stay index-aligned.
 *
 *  `cooldown` is what stops five birds in a row. Birds are 30% of the pool and mammals another
 *  25%, so an unaided draw repeats the previous board's group 20% of the time and runs of eight
 *  turn up inside 40,000 boards. See MOSAIC_GROUP_PENALTY. */
export function mosaicSampleAnswer(
  tree: Tree,
  opts: {
    scopeRootId?: string;
    minViews?: number;
    exclude?: ReadonlySet<string>;
    cooldown?: {
      /** A species to the group it counts as. Passed in rather than imported: the groups live
       *  in the data layer, which imports core, and core must not import back. */
      of: (speciesId: string) => string;
      /** Groups of the last few boards, in any order. */
      recent: readonly string[];
      penalty?: number;
    };
    /** Injectable for the tests; the game uses Math.random. */
    rand?: () => number;
  } = {}
): string | null {
  const scope = opts.scopeRootId ?? mosaicScopeId(tree);
  const pool = mosaicPool(tree, scope, opts.minViews);
  const cool = opts.cooldown;
  const penalty = cool?.penalty ?? MOSAIC_GROUP_PENALTY;
  const hits = new Map<string, number>();
  for (const g of cool?.recent ?? []) hits.set(g, (hits.get(g) ?? 0) + 1);
  let total = 0;
  let last = -1;
  const weights = pool.map((id, i) => {
    if (opts.exclude?.has(id)) return 0;
    let w = Math.pow(tree.byId.get(id)?.views ?? 1, 0.3);
    // Damped, not banned. A hard "never the same group twice" is itself a pattern a player can
    // read, and two mammals in a row is a fine thing to happen occasionally; it is the run of
    // five that is the complaint.
    if (cool) w *= Math.pow(penalty, hits.get(cool.of(id)) ?? 0);
    total += w;
    last = i;
    return w;
  });
  if (total <= 0) return null;
  const u = (opts.rand ?? Math.random)() * total;
  let acc = 0;
  for (let i = 0; i < pool.length; i++) {
    acc += weights[i];
    if (weights[i] > 0 && u < acc) return pool[i];
  }
  // Only reachable on floating-point drift past the last bucket. Fall back to the last species
  // that actually had weight, never to pool[length-1], which may be one of the excluded.
  return last >= 0 ? pool[last] : null;
}

/** No species may come round again within this many days. The pool is a few hundred animals
 *  and the draw is weighted hard toward the famous end, so without this the same headline
 *  species really does land twice in a week — a test caught the horse on two consecutive days.
 *
 *  Was 45 until v6. That was honoured and still read as a repeat: the famous end came back
 *  within a few months, which players remember. Half a year costs the median day a little fame
 *  and leaves the smaller Monday/Tuesday pool far from used up. Repeats past the window are
 *  unavoidable with a pool this size; those get a different photograph (mosaicDayFor). */
export const MOSAIC_ANTI_REPEAT_WINDOW = 180;
/** The first day Mosaic exists. Before it the game is not offered, cannot be dealt and cannot
 *  be recorded — the tab is not in the nav and the card is not on the home page.
 *
 *  WHY A CONSTANT RATHER THAN JUST NOT DEPLOYING YET. The puzzle date flips at 09:00
 *  Europe/Brussels, not midnight (see todayKey), so a build shipped at 23:00 or at 07:00 is
 *  still serving the PREVIOUS day. Deploying "the night before" therefore puts Mosaic live on a
 *  date it was never pinned for, and worse, on a date the other three have already been played:
 *  the combined board divides by 3 plus whether Mosaic ran that day, so the first overnight
 *  player to finish a Mosaic board flips that day's divisor to 4 for EVERYONE, cutting the
 *  combined score of people who never had a Mosaic board to play.
 *
 *  A launch date decouples shipping the code from starting the game. Deploy whenever; the game
 *  opens at the rollover on this date and not a moment sooner.
 *
 *  It is also the honest record of why no pin exists before it. Safe to leave here forever. */
export const MOSAIC_LAUNCH = "2026-09-07";

/** Is Mosaic open on this puzzle date? Compares date STRINGS, which is sound for YYYY-MM-DD and
 *  keeps the whole question on the 09:00 rollover the rest of the game already runs on. */
export const mosaicIsLive = (dateKey: string): boolean => dateKey >= MOSAIC_LAUNCH;

/** Fixed point the anti-repeat walk starts from, so every date resolves identically whichever
 *  one you ask for. Before it, days are drawn with no history. */
export const MOSAIC_ANCHOR = "2026-08-01";

/** Salt mixed into every date's seed, so the whole schedule can be re-rolled at will.
 *
 *  WHY THIS EXISTS. The schedule is a pure function of (tree, date, scope), which is what makes
 *  a pin reproducible and is also the problem: anyone who runs the generator has read the next
 *  two years. During development that is exactly what happens, and it happened here — the first
 *  fortnight was printed to check the ramp, which spoiled it for the person the game is for.
 *
 *  Changing this string moves EVERY unpinned date and no pinned one, so it is safe to change
 *  right up until the first pin and never afterwards. If a schedule matters to you and you would
 *  rather nobody else had seen it, set it to something of your own and re-pin BEFORE launch: the
 *  value never has to be shared, and nothing else in the code needs to know what it is.
 *
 *  After the first pin, treat it as frozen. Changing it then leaves pinned days on the old walk
 *  and unpinned days on the new one, and the anti-repeat window straddles the seam. */
export const MOSAIC_SCHEDULE_SALT = "s1";

const shiftDay = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

/** date -> answer, per (tree, scope). The walk is forward-only and each day is O(pool). */
let answerCache = new WeakMap<Tree, Map<string, Map<string, string>>>();
/** The same, per avoider (see mosaicDayFor). */
let avoidCache = new WeakMap<object, WeakMap<Tree, Map<string, Map<string, string>>>>();

/** One weighted draw's worth of pool, built once per (tree, scope, floor).
 *
 *  There is more than one floor in a week now (see mosaicMinViews), so the walk cannot hold a
 *  single pool the way it used to. Building it per day would rebuild the same two pools forty
 *  times over on the way to a date, hence the cache. */
interface MosaicDraw {
  pool: string[];
  weights: number[];
  total: number;
}
const drawCache = new WeakMap<Tree, Map<string, MosaicDraw>>();

function mosaicDraw(tree: Tree, scope: string, minViews: number): MosaicDraw {
  let byKey = drawCache.get(tree);
  if (!byKey) { byKey = new Map(); drawCache.set(tree, byKey); }
  const key = `${scope}\u0000${minViews}`;
  let d = byKey.get(key);
  if (!d) {
    // Extinct animals are never DRAWN: the picture is a skull, a mounted skin or a painting
    // (Haast's eagle was a museum skull). Nor is a species with no real photograph (TaxonNode
    // .photo): the whole game is one picture, and 2026-10-05 drew an answer whose only image was
    // a small non-Commons scan. Filtered here rather than in mosaicPool, so the pool the client
    // checks a saved board against still holds every answer ever pinned.
    const pool = mosaicPool(tree, scope, minViews).filter((id) => {
      const n = tree.byId.get(id);
      return !n?.extinct && n?.photo;
    });
    // Flatter than a square root. sqrt still drew the same handful of headliners over and over,
    // which is a second way of making the game easy; this keeps a lean toward the known without
    // letting the top of the pool dominate.
    const weights = pool.map((id) => Math.pow(tree.byId.get(id)?.views ?? 1, 0.3));
    let total = 0;
    for (const w of weights) total += w;
    d = { pool, weights, total };
    byKey.set(key, d);
  }
  return d;
}

/** The pool a given DATE draws from: its band's fame floor, from mosaicMinViews. Monday and
 *  Tuesday deal from the famous 308; the rest of the week from 472. */
const drawOn = (tree: Tree, scope: string, dateKey: string): MosaicDraw =>
  mosaicDraw(tree, scope, mosaicMinViews(mosaicTierForDate(dateKey)));

/** What was really served, date -> answer id, replayed by the walk instead of regenerated.
 *
 *  Without it the walk REGENERATES the past with the current generator, so after any rule change
 *  (a pool change, a floor change) the anti-repeat window protects answers nobody saw while the
 *  ones players just had count as unseen. Same fix as setServedGridHistory in ./grid, and the
 *  same consequence: with a seed installed, a repin is reproducible only against the database. */
let servedMosaic: Map<string, string> | null = null;
/** Install (or clear, with null) the served answers. Drops the walk's memo, which holds picks
 *  made under the previous seed. */
export function setServedMosaicHistory(served: Map<string, string> | null): void {
  servedMosaic = served && served.size ? served : null;
  answerCache = new WeakMap();
  avoidCache = new WeakMap();
}

/** The day's answer, avoiding anything served in the previous MOSAIC_ANTI_REPEAT_WINDOW days.
 *  Served days come from setServedMosaicHistory when it is installed; the rest regenerate. */
export function mosaicAnswerFor(
  tree: Tree,
  dateKey: string,
  scopeRootId?: string,
  avoidOn?: (dateKey: string) => ReadonlySet<string>
): string | null {
  return mosaicDayFor(tree, dateKey, scopeRootId, avoidOn)?.answerId ?? null;
}

/** The day's answer, and how many times it was dealt on earlier days.
 *
 *  `prior` is what picks the photograph: a repeat past the window is unavoidable with a pool of
 *  a few hundred, and the same picture again is the part players notice. It counts only days
 *  from MOSAIC_LAUNCH, because the walk starts at MOSAIC_ANCHOR and the days between were never
 *  shown to anyone. */
export function mosaicDayFor(
  tree: Tree,
  dateKey: string,
  scopeRootId?: string,
  /** Species that must not be drawn on a given date, because they are on that day's Kinship or
   *  Branches board. Supplied at PIN TIME, where the other two games are already pinned and
   *  their boards are readable; the client never needs it, because it reads the frozen answer.
   *
   *  It must be a pure function of the date or the walk stops being reproducible. Measured over
   *  60 days it never actually fires — Kinship deals mostly from the augment, and only 27% of
   *  its tiles are even in Mosaic's pool — so this is a guard against the rare day, not a
   *  reshaping of the schedule. */
  avoidOn?: (dateKey: string) => ReadonlySet<string>
): { answerId: string; prior: number } | null {
  const scope = scopeRootId ?? mosaicScopeId(tree);
  if (!mosaicDraw(tree, scope, MOSAIC_MIN_VIEWS).pool.length) return null;

  const seed = (d: string) => `grebe:mosaic:${MOSAIC_SCHEDULE_SALT}:${d}:${scope}`;
  if (dateKey < MOSAIC_ANCHOR) {
    const { pool, weights, total } = drawOn(tree, scope, dateKey);
    return { answerId: drawFrom(pool, weights, total, seed(dateKey)), prior: 0 };
  }
  // Recent answers and today's other boards are taken OUT of the draw, not re-rolled against.
  // Re-rolling gave up after a fixed number of tries, which a long window outlasts: the famous
  // end is mostly used up, so every retry lands on it again and a repeat slips through.
  const drawDay = (d: string, blocked: ReadonlySet<string>) => {
    const { pool, weights, total } = drawOn(tree, scope, d);
    if (blocked.size) {
      let open = 0;
      const w = weights.map((x, i) => { const v = blocked.has(pool[i]) ? 0 : x; open += v; return v; });
      // Everything blocked only if the window outgrows the pool. A repeat beats no board.
      if (open > 0) return drawFrom(pool, w, open, seed(d));
    }
    return drawFrom(pool, weights, total, seed(d));
  };

  // The memo is per (tree, scope) and holds picks made under ONE set of rules. Each avoider
  // changes those rules, so each gets its own map, keyed on the function itself: one changed day
  // moves every later draw now that recent answers leave the pool, so two avoiders sharing a map
  // read each other's schedules. Callers make one avoider per run, which keeps the memo useful.
  let byScope: Map<string, Map<string, string>> | undefined;
  if (avoidOn) {
    let byTree = avoidCache.get(avoidOn);
    if (!byTree) { byTree = new WeakMap(); avoidCache.set(avoidOn, byTree); }
    byScope = byTree.get(tree);
    if (!byScope) { byScope = new Map(); byTree.set(tree, byScope); }
  } else {
    byScope = answerCache.get(tree);
    if (!byScope) { byScope = new Map(); answerCache.set(tree, byScope); }
  }
  let days = byScope.get(scope);
  if (!days) { days = new Map(); byScope.set(scope, days); }

  const recent: string[] = [];
  const shown = new Map<string, number>();
  for (let d = MOSAIC_ANCHOR; ; d = shiftDay(d, 1)) {
    let pick = days.get(d) ?? servedMosaic?.get(d);
    if (pick === undefined) {
      const blocked = new Set(recent);
      for (const id of avoidOn?.(d) ?? []) blocked.add(id);
      pick = drawDay(d, blocked);
      days.set(d, pick);
    }
    if (d === dateKey) return { answerId: pick, prior: shown.get(pick) ?? 0 };
    if (d >= MOSAIC_LAUNCH) shown.set(pick, (shown.get(pick) ?? 0) + 1);
    recent.push(pick);
    if (recent.length > MOSAIC_ANTI_REPEAT_WINDOW) recent.shift();
  }
}

/** Score one guess against the answer. Both proximity readings are always computed; which one
 *  reaches the player is the day's business, not this function's. */
export function scoreMosaicGuess(
  tree: Tree,
  answerId: string,
  guessId: string,
  scopeRootId?: string
): MosaicGuess | null {
  const node = tree.byId.get(guessId);
  if (!node) return null;
  const scope = scopeRootId ?? mosaicScopeId(tree);
  const cells: MosaicCell[] = CHARACTERS.map((c) => {
    const mine = characterValue(tree, c, guessId);
    const theirs = characterValue(tree, c, answerId);
    return {
      characterId: c.id,
      value: mine,
      match: mine === NA || theirs === NA ? null : mine === theirs,
    };
  });
  return {
    node,
    correct: guessId === answerId,
    cells,
    proximity: mosaicProximity(tree, answerId, guessId),
    degrees: mosaicDegrees(tree, answerId, guessId, scope),
  };
}

/** Lineage's warmth, 0…100, for a guess against the answer.
 *
 *  Rescaled to the GAME'S scope (all animals) and never to the player's current subset. Doing
 *  it against the subset would make the number answer a question the player did not ask —
 *  "is the answer even in here" — every time they narrowed, which is a leak, and it would move
 *  every earlier row on the board each time they moved the filter. Against a fixed root the
 *  reading means one thing all day: 100 is the answer, 0 shares nothing but "an animal". */
export function mosaicDegrees(
  tree: Tree,
  answerId: string,
  guessId: string,
  scopeRootId?: string
): number {
  const scope = scopeRootId ?? mosaicScopeId(tree);
  const shared = mrca(tree, guessId, answerId);
  if (!shared) return 0;
  const answerPath = edgeDistance(tree, scope, answerId);
  if (answerPath === 0) return 100;
  return Math.max(0, Math.min(100, Math.round((edgeDistance(tree, scope, shared) / answerPath) * 100)));
}

/** The day's ladder: one rung per guess bar the last, since the final guess is made at the
 *  clearest rung rather than the reveal being wasted on a board nobody gets to answer.
 *
 *  Both hand-tuned ladders are geometric. Shuffle runs 20, 15, 11, 8, 6, 4, 3, which is a
 *  constant ratio of about 0.73; blur runs 11 up to 64 at about 1.34. So a longer day does not
 *  need repeated rungs, it needs more POINTS ON THE SAME CURVE, and the curve can simply be
 *  resampled between the endpoints the tuning settled on.
 *
 *  At the baseline length this returns the tuned array verbatim rather than a reconstruction of
 *  it. The formula reproduces those numbers exactly, but rounding is rounding, and the ladder
 *  the game shipped on should not depend on that staying true. */
export function mosaicLadder(
  mechanic: MosaicMechanic = MOSAIC_DEFAULT_MECHANIC,
  maxGuesses: number = MOSAIC_MAX_GUESSES
): number[] {
  const base = mechanic === "shuffle" ? MOSAIC_SHUFFLE_LADDER : MOSAIC_BLUR_LADDER;
  const from = base[0];
  const to = base[base.length - 1];
  const want = Math.max(2, Math.round(maxGuesses) - 1);
  if (want === base.length) return [...base];
  // A rung is an integer, so there are only |from - to| + 1 of them to be had. Past that a day
  // simply gets fewer rungs than guesses and spends the extra at the clearest, which is what the
  // ladder did everywhere before it could vary. Not reachable from the shipped tiers.
  const n = Math.min(want, Math.abs(from - to) + 1);
  const down = to < from;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = Math.round(from * Math.pow(to / from, i / (n - 1)));
    // Rounding can land two neighbours on the same integer, and a rung shown twice running is a
    // guess that changes nothing on screen. So each value is held strictly past the last, and
    // also held far enough from the end that the remaining rungs still have room to land exactly
    // on `to` — without that second bound, forcing distinctness early overshoots the endpoint.
    const room = down ? to + (n - 1 - i) : to - (n - 1 - i);
    const ceil = i === 0 ? from : down ? out[i - 1] - 1 : out[i - 1] + 1;
    out.push(down ? Math.min(Math.max(v, room), ceil) : Math.max(Math.min(v, room), ceil));
  }
  return out;
}

/** Which rung is on screen after `wrong` wrong guesses, clamped to the last one. The clamp is
 *  what puts the final guess at the clearest rung. */
export function mosaicRung(
  wrong: number,
  mechanic: MosaicMechanic = MOSAIC_DEFAULT_MECHANIC,
  maxGuesses: number = MOSAIC_MAX_GUESSES
): number {
  return Math.min(Math.max(wrong, 0), mosaicLadder(mechanic, maxGuesses).length - 1);
}

/** Where each tile of a shuffled rung takes its pixels from: cell `i` on screen shows cell
 *  `order[i]` of the photograph, both counted left to right and top to bottom.
 *
 *  Seeded rather than random, because the shuffle has to survive a re-render. React redraws the
 *  stage on every guess, every filter change and every window resize, and a fresh permutation
 *  each time would rescramble a picture the player was in the middle of reading — the one thing
 *  that must not happen between two guesses at the same rung.
 *
 *  Each rung is shuffled independently. Carrying the permutation down the ladder would make the
 *  reveal a slow unshuffle, which sounds kinder and plays worse: the tiles that happened to
 *  start near home would sit there being right for six guesses. */
export function mosaicTileOrder(seed: string, tilesPerSide: number): number[] {
  const order = Array.from({ length: tilesPerSide * tilesPerSide }, (_, i) => i);
  // mulberry32 off the same xmur3 the rest of the codebase seeds with.
  let s = xmur3(seed);
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** How far a guess landed from the answer, WITHOUT naming the shared group.
 *
 *  Deliberately coarse. Lineage's mechanic is the named most-recent common ancestor plus a
 *  temperature, and that IS its game; handing the same thing over would make this one a reskin.
 *  A rank alone says how far ("same order") without saying which order, so it confirms a
 *  direction the picture suggested rather than replacing the picture. Optional for exactly that
 *  reason: with it on, a player can tree-search and ignore the photograph, which is the failure
 *  mode to watch for. */
export type MosaicProximity =
  | "found it" | "same genus" | "same family" | "same order" | "same class" | "distant";

const PROXIMITY_BY_RANK: Record<string, MosaicProximity> = {
  subgenus: "same genus", "species group": "same genus", "species subgroup": "same genus", genus: "same genus",
  subtribe: "same family", tribe: "same family", subfamily: "same family", family: "same family",
  superfamily: "same order", infraorder: "same order", parvorder: "same order", suborder: "same order", order: "same order",
  infraclass: "same class", subclass: "same class", class: "same class",
  // Nothing broader gets a "same" label. superclass was mapped to "same class" and reported a
  // fennec fox and an AXOLOTL as classmates: their MRCA is unranked, the walk climbed to
  // Tetrapoda, and superclass read as class. Above class, the honest answer is "distant".
};

export function mosaicProximity(tree: Tree, answerId: string, guessId: string): MosaicProximity {
  // The answer itself, before anything is measured. Its MRCA with itself is the species, which
  // no rank rule matches, so the walk used to climb to the genus and report the winning guess as
  // merely being in the right one.
  if (guessId === answerId) return "found it";
  const m = mrca(tree, answerId, guessId);
  if (!m) return "distant";
  for (let c: string | null | undefined = m; c; c = tree.byId.get(c)?.parentId) {
    const n = tree.byId.get(c);
    const hit = PROXIMITY_BY_RANK[n?.sepRank ?? n?.rank ?? ""];
    if (hit) return hit;
  }
  return "distant";
}

/** Clades Mosaic must not name today, because another game's answer is one of them.
 *
 *  THE PROBLEM. Mosaic is played on the same tree as Kinship and Branches, and its two aids
 *  answer their questions exactly: the lookup is species -> its clades, which is Kinship's whole
 *  question, and the drill is clade -> its species, which is Branches'. Measured over real
 *  boards, 49% of Kinship's groups had their answer clade printed in the chain of every one of
 *  their members. Type the sixteen tiles, read off the four groups.
 *
 *  WHAT WAS TRIED FIRST, and why it was wrong. A size floor: refuse to name any clade holding
 *  fewer than ~20 candidates, on the theory that Kinship groups a family of four while Mosaic
 *  only scopes into branches worth searching. It measured well on the lookup and was incoherent
 *  underneath. It applied to the lookup and not the drill, so a group was hidden if you typed a
 *  member's name and reachable if you clicked down to it. And it hid clades by SIZE when the
 *  thing that matters is whether a clade is IN PLAY today, so it routinely hid the answer's own
 *  narrow clade — the single most useful scope on the board — while protecting nothing the drill
 *  did not hand over anyway.
 *
 *  WHAT THIS DOES INSTEAD. Hide the clades actually in play in today's other two boards, in both
 *  panels, and nothing else. A hidden clade is treated as UNNAMED, which is a behaviour the tree
 *  walk already has for junction nodes: the drill descends through it to the next named level, so
 *  its species stay reachable and only the name that would give a group away is withheld.
 *
 *  It is friction, not secrecy. taxonomy.json ships to the browser, so the whole tree is already
 *  on every player's machine; what this removes is the polished UI for reading it. */
export type HiddenClades = ReadonlySet<string>;

const NONE: HiddenClades = new Set<string>();

/** Every named clade between the root and a species, broad to narrow. This is what lets you
 *  look a species up and jump the filter straight to the level you meant — "show me where a
 *  fennec fox sits, then scope me to foxes".
 *
 *  `count` is INTERNAL: it decides which levels are worth keeping (a level earns its place by
 *  narrowing) and is not for display. Showing it here was the census leak in its most
 *  convenient form — name any species and read a count off every clade above it. See
 *  mosaicDrillOptions. */
export function mosaicLineagePath(
  tree: Tree,
  speciesId: string,
  pool: Set<string>,
  scopeRootId?: string,
  hidden: HiddenClades = NONE
): Array<{ id: string; label: string; count: number; rank: string }> {
  const scope = scopeRootId ?? mosaicScopeId(tree);
  const chain: string[] = [];
  for (let c: string | null | undefined = tree.byId.get(speciesId)?.parentId; c; c = tree.byId.get(c)?.parentId) {
    if (c === scope) break; // the game's own root is where the filter already starts
    chain.push(c);
  }
  chain.reverse();
  const countUnder = (id: string) => {
    let n = 0;
    const stack = [id];
    while (stack.length) {
      const c = stack.pop()!;
      if (pool.has(c)) n++;
      for (const k of tree.childrenOf.get(c) ?? []) stack.push(k);
    }
    return n;
  };
  // Straight off the tree this reads "Metazoa 942 > Bilateria 936 > Vertebrata 756 >
  // Gnathostomata 755 > Euteleostomi 729 > Tetrapoda 622 > Amniota 600 > Mammal 236 > Theria
  // 234 > Eutherians 223 > Boreoeutheria 212 > Laurasiatheria 155 > Carnivora 74 …": sixteen
  // steps, most of them narrowing by a percent or two, and named for clades nobody scopes by.
  // A level earns its place by NARROWING, and an opaque scientific name has to narrow harder
  // than a common one to be worth showing. Result: Mammal > Carnivora > Canoidea > Vulpes.
  const NARROWS = 0.75;      // must cut at least a quarter of what the next-kept level held
  const NARROWS_SCIENTIFIC = 0.5; // …or half, if the only name it has is a scientific one
  const MAX_STEPS = 6;       // counted from the SPECIES outward, so the narrow, useful end is
                             // never the part that gets cut. At 4 a fox lost "Mammals".

  // Walked from the SPECIES OUTWARD, not from the root inward. Going inward kept whichever of
  // two similar levels came first, and for a songbird that meant keeping "Reptiles 364" and
  // dropping "Birds 279" (279/364 = 0.77, just inside the gate) — technically true, useless as
  // a button, and faintly absurd. Outward keeps the SPECIFIC one and discards the broader
  // near-duplicate.
  // sepRank BEFORE rank, the same order mosaicProximity reads them in. The family names
  // injected into unnamed clades deliberately leave `rank` as "clade" and record the real one in
  // `sepRank`, so reading `rank` alone would report Corvidae and Nymphalidae as unranked.
  const rankOf = (n: TaxonNode) => n.sepRank ?? n.rank ?? "";
  const kept: Array<{ id: string; label: string; count: number; common: boolean; rank: string }> = [];
  let next = 0; // count of the last level kept, i.e. the one below this
  for (let i = chain.length - 1; i >= 0; i--) {
    const n = tree.byId.get(chain[i]);
    if (!n || !(n.common || n.sciName) || n.synthetic) continue;
    // In play in another game today: skip it exactly as an unnamed junction is skipped, so the
    // chain closes over it rather than showing a gap where a group used to be.
    if (hidden.has(chain[i])) continue;
    const count = countUnder(chain[i]);
    if (count < 1) continue;
    const gate = n.common ? NARROWS : NARROWS_SCIENTIFIC;
    if (next > 0 && next / count > gate) {
      // Too close to what we already have — but if THIS one has a common name and the one we
      // kept does not, take it instead. Walking outward reached Neognathae (275) one step
      // before Birds (279) and, both being near-duplicates, showed a songbird the clade nobody
      // has heard of rather than the one everybody has.
      const last = kept[kept.length - 1];
      if (n.common && last && !last.common) {
        kept[kept.length - 1] = { id: chain[i], label: n.common, count, common: true, rank: rankOf(n) };
        next = count;
      }
      continue;
    }
    kept.push({ id: chain[i], label: n.common ?? n.sciName, count, common: Boolean(n.common), rank: rankOf(n) });
    next = count;
    if (kept.length >= MAX_STEPS) break;
  }
  return kept.reverse().map(({ id, label, count, rank }) => ({ id, label, count, rank }));
}

/** Candidate answers under a clade, for the endgame list. Recall is the wrong ask when the
 *  answer is a kinkajou: nobody names an animal they have never heard of, however clear the
 *  photo gets. Once the drill is narrow enough, showing the candidates turns it into
 *  recognition — "which of these twelve is what I am looking at" — which is winnable, and
 *  teaches you the animal instead of just failing you. */
export function mosaicCandidates(tree: Tree, cladeId: string, pool: Set<string>): TaxonNode[] {
  const out: TaxonNode[] = [];
  const stack = [cladeId];
  while (stack.length) {
    const c = stack.pop()!;
    if (pool.has(c)) { const n = tree.byId.get(c); if (n) out.push(n); }
    for (const k of tree.childrenOf.get(c) ?? []) stack.push(k);
  }
  return out.sort(byFame);
}

/** Best known first, ties broken by name. The list is there to be RECOGNISED, not searched:
 *  you are holding a photograph and looking for the name that matches it, so the animals most
 *  people could name belong at the top. Alphabetical put Araguaian river dolphin above the
 *  bottlenose, which is the right order only if you already know the answer and are looking it
 *  up.
 *
 *  A soft steer toward the likelier answers, and knowingly so: the daily draw is itself
 *  weighted toward the better-known end. Nothing like the signal the list used to give, which
 *  was to leave the unfamous out altogether. */
export function byFame(a: TaxonNode, b: TaxonNode): number {
  return (b.views ?? 0) - (a.views ?? 0)
    || (a.common ?? a.sciName).localeCompare(b.common ?? b.sciName);
}

/** How well known a menu row is: the most pageviews of any Mosaic species under it. Rows are
 *  sorted by this so the groups a player recognises come first; a big family nobody has heard of
 *  used to head the list because size was the order. The best-known MEMBER rather than a total,
 *  so a group is not promoted for being large. */
export function mosaicPopularity(tree: Tree, cladeIds: string[], pool: Set<string>): number {
  let best = 0;
  const stack = [...cladeIds];
  while (stack.length) {
    const c = stack.pop()!;
    if (pool.has(c)) best = Math.max(best, tree.byId.get(c)?.views ?? 0);
    for (const k of tree.childrenOf.get(c) ?? []) stack.push(k);
  }
  return best;
}

/** The order every Mosaic menu uses: best known first, then by name. */
export function byPopularity(a: { pop: number; label: string }, b: { pop: number; label: string }): number {
  return b.pop - a.pop || a.label.localeCompare(b.label);
}

/** One step of the drill-down filter: the named clades directly below `cladeId`, with how many
 *  candidate ANSWERS sit under each.
 *
 *  The count is no longer shown on the rows, and no longer orders them either (mosaicPopularity
 *  does). It used to be, on the argument
 *  that watching "Animals 487 -> Mammals 180 -> Carnivorans 44 -> Cats 12" is what gives a
 *  drill its sense of progress. It does, but a per-clade count is also a published census of
 *  the species set, and a list ranked by it tells the player which branch of the taxonomy is
 *  fattest — a fact about this database, not about the animal. The progress is carried by
 *  `remaining` in the breadcrumb instead: one number, about the player's position, saying
 *  nothing about how the set is built.
 *
 *  "Directly below" means the SHALLOWEST NAMED descendants: the tree keeps unnamed junction
 *  nodes that a player cannot reason about, so the walk descends through them and stops at the
 *  first thing with a name. */
/** Ranks the drill stops at even without a common name (see rawBelow). */
const DRILL_LEVEL_RANKS = new Set([
  "order", "suborder", "infraorder", "parvorder", "superfamily",
  "family", "subfamily", "tribe", "subtribe", "genus",
]);

export function mosaicDrillOptions(
  tree: Tree,
  cladeId: string,
  pool: Set<string>,
  hidden: HiddenClades = NONE
): Array<{ id: string; label: string; count: number; rank: string }> {
  // Same sepRank-before-rank reading as mosaicLineagePath: an injected family name keeps
  // `rank: "clade"` and records the real rank in `sepRank`.
  const rankOf = (n: TaxonNode) => n.sepRank ?? n.rank ?? "";
  const countUnder = (id: string): number => {
    let n = 0;
    const stack = [id];
    while (stack.length) {
      const c = stack.pop()!;
      if (pool.has(c)) n++;
      for (const k of tree.childrenOf.get(c) ?? []) stack.push(k);
    }
    return n;
  };
  /** The clades immediately below `id` that a PLAYER can reason about.
   *
   *  Stopping at any named node offered "Laurasiatheria", "Euarchontoglires", "Deuterostomia".
   *  Those are real clades and useless as buttons. So the walk prefers a COMMON name and
   *  descends through bare scientific ones, falling back to the scientific name only when
   *  there is nothing common-named below it — better a "Cercopithecidae" button than a dead
   *  end. */
  const rawBelow = (id: string) => {
    // `common` is internal: it is how the walk knows whether descending past a Latin-only
    // clade actually reached a name a player can read. Stripped before returning.
    const out: Array<{ id: string; label: string; count: number; rank: string; common: boolean }> = [];
    // Returns how many POOL SPECIES this subtree's options account for, and it is the COUNT
    // that matters. Asking merely whether a subtree produced any option is what hid the fin
    // whale: Balaenopteridae holds two anonymous clades, one of them containing the fin whale
    // beside Megaptera, and Megaptera has a common name — so the branch looked handled and the
    // fin whale had no chip anywhere in the game. Balaenoptera, the genus that would have held
    // it, is not a node in this tree.
    //
    // WHOLENESS BEATS DEPTH. When a level's children cannot between them account for everything
    // beneath it, the partial answer is thrown away and the level itself is offered instead. A
    // family that splits cleanly gives its parts; one that does not gives itself, rather than a
    // list of the parts that happened to have names next to the strays that did not. That is
    // what makes Baleen whales read as four groups instead of two genera and three loose whales.
    const visit = (c: string): number => {
      const n = tree.byId.get(c);
      if (!n || n.rank === "species") return 0;
      const count = countUnder(c);
      if (count === 0) return 0;
      // A clade in play in another game today is treated as UNNAMED: descend through it to
      // whatever it holds. Its species stay reachable, only the name is withheld — so the name
      // fallbacks below are skipped for it, but the species one is NOT, or veiling a genus whose
      // children are all species would delete them from the panel.
      // A Kinship-only label (TaxonNode.synthetic) gets the same treatment: it lists its own
      // contents, so it says less than the chips it would stand in for.
      const veiled = hidden.has(c) || n.synthetic === true;
      if (n.common && !veiled) { out.push({ id: c, label: n.common, count, rank: rankOf(n), common: true }); return count; }
      // A RANKED Latin clade is a level, not a junction to see through. Descending past
      // Apoidea and Vespoidea laid thirty-one bee and wasp families, tribes and genera side by
      // side, and Mammals listed quolls and dunnarts beside Eutherians; the lookup showed those
      // ranks all along. Only unranked clades (Laurasiatheria) and ranks above order
      // (Neognathae) are still walked through.
      if (n.sciName && !veiled && DRILL_LEVEL_RANKS.has(rankOf(n))) {
        out.push({ id: c, label: n.sciName, count, rank: rankOf(n), common: false });
        return count;
      }

      const mark = out.length;
      let covered = 0;
      for (const k of tree.childrenOf.get(c) ?? []) covered += visit(k);

      // DESCENDING HAS TO EARN ITS ROWS. The walk goes past a Latin-only clade to look for
      // names a player can reason about: "Laurasiatheria" is a real clade and a useless
      // button, and Bats and Carnivorans are underneath it, which is the whole point. But
      // when the descent turns up nothing common-named it has bought nothing and cost rows.
      // Longirostres came out as Crocodylus, Gavialis, Mecistops and Tomistoma — four Latin
      // chips in place of one that means "the crocodiles and gharials" — because a Latin
      // name was treated as a LAST RESORT rather than as a choice. So a Latin level is kept
      // whole whenever nothing below it can be said in English.
      const nameable = Boolean(n.sciName) && !veiled;
      if (covered >= count) {
        if (!nameable || out.slice(mark).some((o) => o.common)) return covered;
        out.length = mark;
        out.push({ id: c, label: n.sciName, count, rank: rankOf(n), common: false });
        return count;
      }

      // The children left something out. Prefer this level whole, under its own scientific
      // name.
      if (n.sciName && !veiled) {
        out.length = mark;
        out.push({ id: c, label: n.sciName, count, rank: rankOf(n), common: false });
        return count;
      }
      // Nothing here can name itself, so report the partial coverage upward and let an ancestor
      // that CAN offer itself whole. Handing back the strays as loose species here would be the
      // wrong answer twice over: it hides the family that should have been offered, and it
      // reports full coverage so no ancestor ever gets the chance.
      return covered;
    };

    let covered = 0;
    for (const k of tree.childrenOf.get(id) ?? []) covered += visit(k);
    // LAST RESORT, and only here. If the whole subtree cannot name the branch a species sits on
    // — Panthera splits into an anonymous clade holding lion, leopard and jaguar, with the tiger
    // beside it, and neither side has a name — then the species are offered as themselves. A
    // species no chip accounts for is one the panel has quietly ruled out, which is how the fin
    // whale came to be unguessable by narrowing.
    if (covered < countUnder(id)) {
      const reached = new Set<string>();
      for (const o of out) {
        const stack = [o.id];
        while (stack.length) {
          const c = stack.pop()!;
          if (pool.has(c)) reached.add(c);
          for (const k of tree.childrenOf.get(c) ?? []) stack.push(k);
        }
      }
      const stack = [id];
      while (stack.length) {
        const c = stack.pop()!;
        const n = tree.byId.get(c);
        if (pool.has(c) && !reached.has(c)) {
          out.push({ id: c, label: n?.common ?? n?.sciName ?? c, count: 1, rank: "species", common: Boolean(n?.common) });
        }
        for (const k of tree.childrenOf.get(c) ?? []) stack.push(k);
      }
    }
    return out;
  };

  // COLLAPSE PASS-THROUGH LEVELS. Straight off the tree this produced
  // "Bilateria 469 -> Deuterostomia 399 -> Chordates 399 -> Craniata 399": four taps, no
  // narrowing, and three names no player reasons with. Whenever one child holds almost
  // everything, that level is not a choice — so descend through it and CARRY the small
  // siblings along, which is what keeps Cnidaria (3) reachable instead of stranding it
  // behind a branch nobody would ever tap.
  const DOMINANT = 0.9;
  const carried: ReturnType<typeof rawBelow> = [];
  let options = rawBelow(cladeId);
  for (let guard = 0; guard < 24; guard++) {
    if (options.length === 0) break;
    const total = options.reduce((a, o) => a + o.count, 0);
    const big = options.reduce((a, o) => (o.count > a.count ? o : a));
    if (options.length > 1 && big.count / total < DOMINANT) break;
    const below = rawBelow(big.id);
    if (!below.length) break; // nothing finer — offer this level as it stands
    for (const o of options) if (o.id !== big.id) carried.push(o);
    options = below;
  }
  return [...options, ...carried]
    .map((o) => ({ ...o, pop: mosaicPopularity(tree, [o.id], pool) }))
    .sort(byPopularity)
    .map(({ id, label, count, rank }) => ({ id, label, count, rank }));
}

/** The answer's own row, for the solved/failed state. */
export function mosaicAnswerRow(tree: Tree, answerId: string): MosaicCell[] {
  return CHARACTERS.map((c) => ({
    characterId: c.id,
    value: characterValue(tree, c, answerId),
    match: true,
  }));
}
