// Mosaic's game state. Stats and the leaderboard are the shipping work still outstanding.
//
// THE BOARD IS THE DAY'S. It comes from the pin, read like every other game's (fetchPinnedPuzzle,
// with the local generator as the offline fallback): one animal, the same for everyone, at the
// weekday's difficulty, with no reroll and no difficulty of your own. The beta sampled an animal
// per visit instead, and that is gone from the game — it survives only in the test bench, which
// is admin-only and is where trying a tier or a different animal belongs.
//
// The photograph is still fetched live from Wikipedia, which is what made the sampled board
// possible in the first place and is why a pinned date does not freeze an image URL: the puzzle
// is the animal, and a frozen URL is a file that can be deleted.
//
// Everything the test bench needs comes in through `dev`, and is null for the real game.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tree } from "../core";
import { groupOf } from "../data/clades";
import { MOSAIC_TOP_GROUPS, groupClades, groupIdFor, topGroupById } from "../data/mosaicGroups";
import { mosaicPoints } from "../data/score";
import { fetchTodayMosaic } from "../data/games";
import { markCountedElsewhere } from "../data/playCount";
import { fetchBoardGuard, boardGuardCached, GUARD_UNKNOWN, type BoardGuard } from "../data/boardGuard";
import { todayKey } from "../core/daily";
import {
  mosaicSampleAnswer, mosaicAnswerFor, scoreMosaicGuess, mosaicRung, mosaicPool, mosaicScopeId,
  mosaicBrowseSet, mosaicDrillOptions, mosaicPopularity, byPopularity,
  mosaicCandidates, byFame, mosaicLineagePath, mosaicAids, mosaicTierForDate, mosaicMinViews,
  mosaicLadder, mosaicIsLive,
  MOSAIC_GROUP_WINDOW,
  type MosaicGuess, type MosaicMechanic, type MosaicAids,
} from "../core/mosaic";
import { fetchImageAlternates, fetchWikiImage, fetchWikiShot, type WikiShot } from "../data/wikipedia";
import { setMosaicPrefs, useMosaicPrefs } from "../data/mosaicPrefs";
import {
  loadMosaicProgress, saveMosaicProgress, clearMosaicProgress, usableProgress,
  MOSAIC_PROGRESS_V,
} from "../data/mosaicProgress";
import { fetchPinnedPuzzle, pinnedPuzzleCached, type MosaicPuzzle } from "../data/pinnedPuzzles";
import type { TaxonNode } from "../core";

export type MosaicStatus = "playing" | "won" | "lost";

/** What a finished Mosaic daily reports upward, for the stat, the streak and the leaderboard
 *  row. Mirrors BranchesComplete: the hook owns the round, App owns what is done with it. */
export interface MosaicComplete {
  won: boolean;
  /** Guesses spent. On a win, the one that named it. */
  guesses: number;
  /** The day's budget, so a past game keeps the budget it was played against. */
  maxGuesses: number;
  /** Ran out versus stopped. Both score zero; only the wording differs. */
  gaveUp: boolean;
  tier: number;
  date: string;
  /** The answer's clade group, for per-clade stats. */
  group: string | null;
}

export interface MosaicCredit {
  artist: string | null;
  licence: string | null;
  filePage: string | null;
}

export interface UseMosaicGame {
  date: string;
  answerId: string | null;
  guesses: MosaicGuess[];
  status: MosaicStatus;
  /** Rung currently on screen; the reveal shows the full photo instead. */
  rung: number;
  /** How this rung is described: "11px" or "64 tiles". */
  rungLabel: string;
  /** The ladder value at this rung: tiles per side for shuffle, blur width for blur. */
  step: number;
  mechanic: MosaicMechanic;
  setMechanic: (m: MosaicMechanic) => void;
  /** SETUP: look at any rung without spending guesses. null = follow the game. */
  rungOverride: number | null;
  setRungOverride: (r: number | null) => void;
  rungCount: number;
  /** Candidate answers inside the current filter, once it is narrow enough to list. */
  candidates: TaxonNode[];
  /** What today gives you besides the picture. Drives which panels exist at all. */
  aids: MosaicAids;
  /** False until today's other boards have been read. The lookup and drill stay hidden while
   *  it is false: unprotected aids would hand Kinship and Branches their answers. */
  guardReady: boolean;
  /** What the round has scored, once it is over. */
  points: number;
  /** What naming it on the NEXT guess would still be worth, while playing. */
  pointsIfNext: number;
  /** Jump the filter straight to a clade chain (from the species lookup). */
  setPath: (ids: string[]) => void;
  /** Named clades a species belongs to, broad to narrow, for the lookup panel. `rank` is the
   *  real taxonomic rank where there is one, and "clade" for the unranked branch points. */
  lineageOf: (speciesId: string) => Array<{ id: string; label: string; count: number; rank: string }>;
  guessesLeft: number;
  /** The picture, at a width worth downloading. Empty until a board has been dealt. */
  imageUrl: string;
  /** The original file, for the reveal and as the fallback if the sized one will not load. */
  imageFull: string;
  /** True while a species is being drawn and its photograph looked up. */
  loading: boolean;
  /** Try the board again after the picture failed to load, and deal a fresh animal in the
   *  bench. Not a reroll: on a real board the answer is the day's and does not move, so this
   *  only re-runs the photograph fetch that failed. */
  newBoard: () => void;
  credit: MosaicCredit | null;
  /** Drill-down path from the game's root, deepest last. The guess bar is restricted to the
   *  deepest entry; the whole path is the breadcrumb. */
  path: Array<{ id: string; label: string; count: number; rank: string }>;
  /** Named clades one level below the current position, with candidate counts and the rank that
   *  says what kind of group each is. */
  options: Array<{ id: string; label: string; count: number; rank: string }>;
  /** Candidate answers still inside the current filter. */
  remaining: number;
  drillInto: (id: string) => void;
  /** Back out to `depth` entries of the path (0 = all animals). */
  drillTo: (depth: number) => void;
  /** The clade the guess bar is held to, or null. Null while standing on a first-screen
   *  group, which is several clades and not one node — see the comment where it is returned. */
  focusCladeId: string | null;
  guess: (id: string) => void;
  giveUp: () => void;
  /** Reveal the answer as a win. Test bench only. */
  solve: () => void;
  /** True when no animal with a usable photograph could be dealt. Wikipedia being unreachable,
   *  in practice: the pool is large and the retry runs several times. */
  missing: boolean;
  /** This day was finished on another device, so the result was read back from the server
   *  rather than played here. The guess table is empty: the row is a summary, not a replay. */
  playedElsewhere: boolean;
  /** True before MOSAIC_LAUNCH. The game exists in the build but has not opened yet, so there
   *  is no board and nothing is recordable. Lets the code ship ahead of the start. */
  notYet: boolean;
  onImageError: () => void;
}

/** Test-bench overrides. Null for the real game, and the site never populates it. */
export interface MosaicDev {
  /** Force a difficulty tier 1…7. 0 = today's weekday. */
  tier: number;
  /** Bumped to deal a fresh board, by the bench's "New board" button. */
  nonce: number;
}

/** A dealt board: the animal and the picture of it, always set together. Half of this is
 *  useless — an answer whose photograph turned out to be a range map is not a board — so they
 *  are one piece of state and the game renders nothing until both are in hand. */
interface DealtBoard {
  answerId: string;
  shot: WikiShot;
  /** The puzzle date this board was dealt or restored for. See dayBoard. */
  date: string;
}

/** The in-memory round, kept only while it belongs to `date`.
 *
 *  REGRESSION, 2026-12-29. A player left a finished Mosaic open on a laptop over the rollover.
 *  `date` is read fresh on every render, but the board and guesses are state and stay the old
 *  day's until the new board is dealt, so the first render after waking saw yesterday's win
 *  under today's date and reported it, and the server filed it as today's result for a board
 *  the player had never seen. The other three games already tie their state to its day
 *  (hydrationToken in useGridGame/useBranchesGame, hydratedFor in useGame). */
export function dayBoard<T extends { date: string }>(x: T | null, date: string): T | null {
  return x && x.date === date ? x : null;
}

/** Where the round stands. Nothing counts until today's board is in hand: with no board, or a
 *  board from another day, the round is still "playing", so nothing is reported or saved. */
export function mosaicStatus(s: {
  hasBoard: boolean;
  benchSolved: boolean;
  /** The day's result read back from the server, already filtered to today. */
  elsewhere: { won: boolean } | null;
  anyCorrect: boolean;
  gaveUp: boolean;
  guessCount: number;
  maxGuesses: number;
}): MosaicStatus {
  if (!s.hasBoard) return "playing";
  if (s.benchSolved || s.elsewhere?.won === true || s.anyCorrect) return "won";
  return s.elsewhere || s.gaveUp || s.guessCount >= s.maxGuesses ? "lost" : "playing";
}


/** How many species to try before giving up on dealing a board. Each attempt costs one summary
 *  request, and a miss means the animal has no usable photograph, which is uncommon: the pool is
 *  filtered on Wikipedia pageviews, so every member has a real article. Six is generous for a
 *  bad-luck run and short enough that a genuine outage reports itself quickly. */
const DEAL_ATTEMPTS = 6;

/** Width to ask Wikimedia for. Wide enough that the reveal is a photograph rather than a
 *  thumbnail, narrow enough that a board is not a multi-megabyte download for a picture the
 *  player first meets as four hundred scrambled squares. */
const MOSAIC_IMAGE_WIDTH = 1024;

export function useMosaicGame(
  tree: Tree | null,
  opts: {
    date?: string;
    dev?: MosaicDev | null;
    onComplete?: (r: MosaicComplete) => void;
    /** Signed-in player's id, or null. Restores an already-played day from the server, which is
     *  what stops a second device dealing the same daily over again. */
    userId?: string | null;
  } = {}
): UseMosaicGame {
  const { date: dateOverride, dev = null, onComplete, userId = null } = opts;
  // Held in a ref so a caller passing a fresh closure each render cannot re-fire the finish.
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  // The date picks the animal, the aids, and which of the other games' boards to hide. The
  // override stays because the bench and the admin previews ask for a specific weekday.
  const date = dateOverride ?? todayKey();
  // Before the launch date there is no game: no board, no record, no leaderboard row. Checked
  // on the PUZZLE date rather than the wall clock, so it flips at the 09:00 rollover with
  // everything else rather than at midnight.
  const notYet = !mosaicIsLive(date);
  // The bench SAMPLES: it exists to try tiers and animals, which a scheduled board cannot do.
  // Everywhere else — which is to say, the game — takes the day's board.
  const daily = dev === null;
  const [missing, setMissing] = useState(false);
  const [guesses, setGuesses] = useState<MosaicGuess[]>([]);
  const [gaveUp, setGaveUp] = useState(false);
  const [benchSolved, setBenchSolved] = useState(false);
  // A finished day read back from the server. Summary only: which species were guessed is not
  // stored, so this locks the RESULT rather than replaying the board.
  const [elsewhereState, setElsewhere] = useState<{ won: boolean; guesses: number; date: string } | null>(null);
  const elsewhere = dayBoard(elsewhereState, date);
  const [pathIds, setPathIds] = useState<string[]>([]);
  const [rungOverride, setRungOverride] = useState<number | null>(null);
  // The reveal mechanic, the region scheme and the forced tier are the PLAYER's settings
  // now, not this hook's state, so they survive a reload and a board change.
  const prefs = useMosaicPrefs();
  const { mechanic } = prefs;
  const [dealt, setBoard] = useState<DealtBoard | null>(null);
  // Everything below reads `board`, never `dealt`, so a board from another day is invisible.
  const board = dayBoard(dealt, date);
  // Bumped to deal again: by the player's own button, and by the bench's. Kept separate from
  // dev.nonce so the site has a way to ask for a new board without a dev setting.
  const [deal, setDeal] = useState(0);
  // Everything dealt this sitting, so "another animal" does not hand back the one just played.
  // A ref, not state: it must not itself trigger a re-deal. The same goes for the groups of the
  // last few boards, which damp the next draw so a sitting is not five birds.
  const seen = useRef<Set<string>>(new Set(loadMosaicProgress()?.seen ?? []));
  const recentGroups = useRef<string[]>(loadMosaicProgress()?.recentGroups ?? []);

  // The clades in play in today's Kinship and Branches boards, which Mosaic must not name.
  // Starts from the pin cache when App has already primed it, otherwise fetched here. Until it
  // resolves the aids stay shut: the failure mode to avoid is showing them unprotected.
  const [guard, setGuard] = useState<BoardGuard | undefined>(() => boardGuardCached(date));
  useEffect(() => {
    const cached = boardGuardCached(date);
    if (cached) { setGuard(cached); return; }
    setGuard(undefined);
    let live = true;
    void fetchBoardGuard(date).then((g) => { if (live) setGuard(g); });
    return () => { live = false; };
  }, [date]);
  const hidden = guard?.hidden ?? GUARD_UNKNOWN.hidden;
  const guardReady = guard?.known === true;

  // What today hands you besides the picture. The bench forces it; everywhere else it is the
  // weekday, which is the whole of Mosaic's difficulty ramp.
  // Precedence: the bench's forced tier, then the player's, then the weekday. Two overrides
  // rather than one because the bench has to be able to sit on top of whatever a tester left
  // in their own settings.
  // The weekday and nothing else. A difficulty a player picks for themselves is not a difficulty
  // anyone can be ranked against, so the only override left is the bench's.
  const forcedTier = (dev && dev.tier) || 0;
  const aids = useMemo(
    () => mosaicAids(forcedTier || mosaicTierForDate(date)),
    [forcedTier, date]
  );

  const rootId = useMemo(() => (tree ? mosaicScopeId(tree) : null), [tree]);

  // THE DAY'S ANSWER, for daily play. Read from the pin like every other game, because the pin
  // is the only thing that survives a taxonomy edit or a generator change: the local generator
  // would happily resolve the same date to a different animal after either, and it is here only
  // as the offline fallback and the pre-pin preview.
  //
  // `undefined` means "still asking", which the deal effect waits on. Distinguishing that from
  // "asked, and there is no pin" is what stops the game dealing the fallback animal for a beat
  // and then swapping it for the pinned one.
  const [pinned, setPinned] = useState<MosaicPuzzle | null | undefined>(() =>
    daily ? pinnedPuzzleCached("mosaic", date) : null
  );
  useEffect(() => {
    if (!daily) { setPinned(null); return; }
    const cached = pinnedPuzzleCached("mosaic", date);
    if (cached !== undefined) { setPinned(cached); return; }
    setPinned(undefined);
    let live = true;
    void fetchPinnedPuzzle("mosaic", date).then((p) => { if (live) setPinned(p); });
    return () => { live = false; };
  }, [daily, date]);

  /** The animal the day is, pin first and the generator behind it. Null while still asking. */
  const dailyAnswerId = useMemo(() => {
    if (!daily || !tree || pinned === undefined) return null;
    return pinned?.answerId ?? mosaicAnswerFor(tree, date);
  }, [daily, tree, pinned, date]);

  // How obscure the answer may be. It follows the candidate LIST rather than the difficulty:
  // 9000 pageviews is fair when twelve names are on screen and unfair when nothing is.
  const minViews = mosaicMinViews(aids.tier);

  // Same floor as the draw. What the day's animal could be, and the ONLY thing this is for:
  // restoring a saved board, which has to check the answer against the pool it was dealt from.
  // Nothing a player looks at counts it — see `browse`.
  const pool = useMemo(
    () => (tree && rootId ? new Set(mosaicPool(tree, rootId, minViews)) : new Set<string>()),
    [tree, rootId, minViews]
  );

  // What the drill, the lookup and the candidate list count and show: every animal in the tree,
  // which is exactly what the guess bar offers. Deliberately NOT the answer pool — counting the
  // pool made every panel a readout of the fame floor. See mosaicBrowseSet.
  const browse = useMemo(
    () => (tree && rootId ? new Set(mosaicBrowseSet(tree, rootId)) : new Set<string>()),
    [tree, rootId]
  );

  // Species to the group the stats bars already speak (Birds, Mammals, Insects…). Walked once
  // per tree and cached: the cooldown asks for it across the whole pool on every draw, and
  // groupOf is an ancestor test against each of the eight groups in turn.
  const groupCache = useRef(new Map<string, string>());
  useEffect(() => { groupCache.current = new Map(); }, [tree]);
  const groupFor = useCallback((id: string) => {
    if (!tree) return "";
    let g = groupCache.current.get(id);
    if (g === undefined) { g = groupOf(tree, id); groupCache.current.set(id, g); }
    return g;
  }, [tree]);

  // Put a board on screen: settle on the animal, then ask Wikipedia for its picture. Both or
  // neither, because an animal whose article leads with a range map is not a puzzle.
  //
  // It waits for the cross-game guard either way. The daily does not need it to CHOOSE — the pin
  // already dodged today's other boards, at pin time, where the other games' rows can be read in
  // bulk — but the aids stay shut until the guard resolves regardless, so waiting costs nothing.
  // The bench, which samples, does need it: an unpinned draw could otherwise land on a species
  // Kinship is using an hour later.
  useEffect(() => {
    if (notYet) return;
    if (!tree || !rootId || guard === undefined) return;
    // Daily play also waits on the pin. Dealing the fallback animal first and swapping it for
    // the pinned one a moment later is a board that changes under the player.
    if (daily && (pinned === undefined || !dailyAnswerId)) return;
    let live = true;
    setMissing(false);
    // The board a reload interrupted, if it is still playable. Tried before dealing rather than
    // after, so a resumed game never flickers through a different animal on its way back.
    const saved = usableProgress(loadMosaicProgress(), {
      tier: aids.tier,
      canBeAnswer: (id) => pool.has(id),
      knows: (id) => tree.byId.has(id),
      date,
      // A stored board that is not the day's answer was dealt before a re-pin moved the date.
      // Either way it is not today's puzzle.
      expectedAnswerId: dailyAnswerId ?? undefined,
    });
    // The bench never restores. It exists to deal something new, and it does not save either,
    // so the only board it could restore is the player's real one.
    if (saved && daily) {
      seen.current = new Set(saved.seen);
      recentGroups.current = [...saved.recentGroups];
      setBoard({ answerId: saved.answerId, shot: saved.shot, date });
      // Re-scored here rather than stored: the cells are derived, and a stale copy of them would
      // outlive the rules that produced it.
      setGuesses(
        saved.guessIds
          .map((id) => scoreMosaicGuess(tree, saved.answerId, id, rootId))
          .filter((x): x is MosaicGuess => x !== null)
      );
      setGaveUp(saved.gaveUp);
      setPathIds(saved.pathIds);
      setBenchSolved(false);
      return;
    }
    // A fresh deal is a fresh game. Reset here rather than in an effect keyed on the answer:
    // that one would fire on a RESTORE too and wipe the guesses it had just put back.
    setBoard(null);
    setGuesses([]);
    setGaveUp(false);
    setBenchSolved(false);
    setPathIds([]);
    // DAILY: the animal is already decided, so there is nothing to draw and nothing to reroll.
    // Only the photograph is fetched, and a failure REPORTS itself rather than quietly dealing
    // something else, because dealing something else would hand a different puzzle to everyone
    // who reloaded. The sampled beta could retry with another animal; a daily cannot.
    //
    // Measured before relying on it: every one of the next 120 dailies resolves a usable
    // photograph. What looked at first like a 58% failure rate was Wikipedia throttling the
    // check itself — asked one at a time, "Stoat", "American bison" and "Red-winged blackbird"
    // all return images. So the failure this branch handles is a rate limit or an outage, which
    // is transient and is what the retry button is for, not a species with no picture.
    if (daily) {
      const node = dailyAnswerId ? tree.byId.get(dailyAnswerId) : null;
      if (!node) { setMissing(true); return; }
      const showing = pinned?.photo ?? 0;
      void (async () => {
        // A repeat answer gets a different photograph: the n-th in the alternates list, which
        // leads with the usual picture and skips iNaturalist's copy of it when that IS the usual
        // picture. Wraps if a species has fewer photos than showings. The alternates chunk is
        // downloaded only on these days.
        let image = showing > 0 ? null : await fetchWikiImage(node);
        if (showing > 0) {
          const all = await fetchImageAlternates(node);
          image = all.length ? all[showing % all.length] : null;
        }
        if (!live) return;
        if (!image?.full) { setMissing(true); return; }
        const shot = await fetchWikiShot(image, MOSAIC_IMAGE_WIDTH);
        if (!live) return;
        setBoard({ answerId: node.id, shot, date });
      })();
      return () => { live = false; };
    }

    void (async () => {
      const draw = (exclude: ReadonlySet<string>) => mosaicSampleAnswer(tree, {
        scopeRootId: rootId,
        minViews,
        exclude,
        cooldown: { of: groupFor, recent: recentGroups.current },
      });
      let exclude = new Set([...guard.species, ...seen.current]);
      for (let i = 0; i < DEAL_ATTEMPTS; i++) {
        let id = draw(exclude);
        if (!id && seen.current.size) {
          // Every animal in the pool has been dealt this sitting. Start the sitting over rather
          // than reporting an outage: nine hundred boards deep, a repeat is the right answer.
          seen.current.clear();
          exclude = new Set(guard.species);
          id = draw(exclude);
        }
        const node = id ? tree.byId.get(id) : null;
        if (!id || !node) break;
        exclude.add(id);
        const image = await fetchWikiImage(node);
        if (!live) return;
        if (image?.full) {
          const shot = await fetchWikiShot(image, MOSAIC_IMAGE_WIDTH);
          if (!live) return;
          seen.current.add(id);
          recentGroups.current = [...recentGroups.current, groupFor(id)].slice(-MOSAIC_GROUP_WINDOW);
          setBoard({ answerId: id, shot, date });
          return;
        }
      }
      if (live) setMissing(true);
    })();
    return () => { live = false; };
    // NOT keyed on the bench's photoSource. A resumed board restores its stored shot, so
    // re-running this would swap the source for a fresh deal and silently keep the old
    // picture for a board in progress. Deal a new board (🎲) to see the other source.
  }, [tree, rootId, guard, deal, dev?.nonce, aids.tier, pool, daily, date, dailyAnswerId, pinned?.photo, notYet]);


  const answerId = board?.answerId ?? null;

  // The drill-down, over the browse set. It counts GUESSABLE species, so the number agrees with
  // the one the guess bar puts in its placeholder for the same clade — two panels an inch apart
  // that used to disagree, because one counted what could be dealt and the other what could be
  // typed.
  // How many guessable species sit under a clade — or, for a first-screen group, under all of
  // its clades at once. The group case is why this takes a list.
  const countIn = useCallback((ids: string[]) => {
    if (!tree) return 0;
    let n = 0;
    const stack = [...ids];
    while (stack.length) {
      const c = stack.pop()!;
      if (browse.has(c)) n++;
      for (const k of tree.childrenOf.get(c) ?? []) stack.push(k);
    }
    return n;
  }, [tree, browse]);

  /** The clades a drill id stands for: one for an ordinary node, several for a group. */
  const cladesAt = useCallback((id: string): Array<{ id: string; label: string }> => {
    if (!tree) return [];
    const group = topGroupById(id);
    if (group) return groupClades(tree, group);
    const n = tree.byId.get(id);
    return n ? [{ id, label: n.common ?? n.sciName }] : [];
  }, [tree]);

  const path = useMemo(() => {
    if (!tree) return [];
    return pathIds.map((id) => {
      const group = topGroupById(id);
      if (group) {
        const ids = groupClades(tree, group).map((c) => c.id);
        // A group is a shortcut, not a taxon. Saying "unranked" of it would be answering a
        // question nobody asked; "group" says what it is.
        return { id, label: group.label, count: countIn(ids), rank: "group" };
      }
      const n = tree.byId.get(id);
      return {
        id,
        label: n?.common ?? n?.sciName ?? id,
        count: countIn([id]),
        rank: n?.sepRank ?? n?.rank ?? "",
      };
    });
  }, [tree, pathIds, countIn]);
  const hereId = pathIds.length ? pathIds[pathIds.length - 1] : rootId;
  // Where the guess bar is held to: the deepest drill step, once there is one. May be a
  // first-screen group rather than a clade node, which is why the interface also exposes the
  // clade ids it stands for.
  const focusId = aids.subset && guardReady && pathIds.length ? pathIds[pathIds.length - 1] : null;
  const options = useMemo(() => {
    if (!tree || !hereId || !aids.subset || !guardReady) return [];
    // THE FIRST SCREEN is a stated list, not a walk — see MOSAIC_TOP_GROUPS for why the walk
    // cannot produce one on this tree. A one-clade group is its clade, so tapping Mammals
    // narrows to Mammalia exactly as before; Fish and Other animals are several clades and
    // narrow to the group, which offers them as the next step.
    if (!pathIds.length) {
      return MOSAIC_TOP_GROUPS
        .map((g) => {
          const clades = groupClades(tree, g);
          if (clades.length === 1) {
            const n = tree.byId.get(clades[0].id);
            return {
              id: clades[0].id,
              label: g.label,
              count: countIn([clades[0].id]),
              rank: n?.sepRank ?? n?.rank ?? "",
              pop: mosaicPopularity(tree, [clades[0].id], browse),
            };
          }
          return {
            id: groupIdFor(g.key),
            label: g.label,
            count: countIn(clades.map((c) => c.id)),
            rank: "group",
            pop: mosaicPopularity(tree, clades.map((c) => c.id), browse),
          };
        })
        .filter((o) => o.count > 0)
        .sort(byPopularity)
        .map(({ pop: _pop, ...o }) => o);
    }
    // INSIDE A GROUP: its clades, and from here down it is the ordinary walk again.
    const group = topGroupById(hereId);
    if (group) {
      return groupClades(tree, group)
        .map((c) => {
          const n = tree.byId.get(c.id);
          return { id: c.id, label: c.label, count: countIn([c.id]), rank: n?.sepRank ?? n?.rank ?? "", pop: mosaicPopularity(tree, [c.id], browse) };
        })
        .filter((o) => o.count > 0)
        .sort(byPopularity)
        .map(({ pop: _pop, ...o }) => o);
    }
    return mosaicDrillOptions(tree, hereId, browse, hidden);
  }, [tree, hereId, browse, pathIds.length, aids.subset, guardReady, hidden, countIn]);
  const remaining = path.length ? path[path.length - 1].count : browse.size;
  // Listed once the filter is narrow enough to SCAN. Raised from 30 after drilling into
  // Perching birds (87 candidates) offered 57 genus chips holding two to four species each —
  // Corvus 4, Emberiza 3, Troglodytinae 3 — which is not a choice anyone can make, and no name
  // list either because 87 was over the old threshold. Scrolling 87 names beats picking
  // between 57 genera you have never heard of.
  const CANDIDATE_LIST_MAX = 120;
  const candidates = useMemo(
    // Gated on `subset` explicitly, not just on the threshold. Unnarrowed the whole animal tree
    // could never reach the threshold anyway, but that is an accident of two numbers rather
    // than a rule, and the weekend's whole difficulty is that this list does not exist.
    () => {
      if (!tree || !hereId || !aids.subset || !guardReady) return [];
      if (remaining <= 0 || remaining > CANDIDATE_LIST_MAX) return [];
      // A group has several roots, so its list is the union — re-sorted as one list, because
      // two sorted halves read as a shuffle.
      return cladesAt(hereId).flatMap((c) => mosaicCandidates(tree, c.id, browse)).sort(byFame);
    },
    [tree, hereId, browse, remaining, aids.subset, guardReady, cladesAt]
  );

  const status: MosaicStatus = mosaicStatus({
    hasBoard: board !== null,
    benchSolved,
    elsewhere,
    anyCorrect: guesses.some((g) => g.correct),
    gaveUp,
    guessCount: guesses.length,
    maxGuesses: aids.guesses,
  });
  const wrong = guesses.filter((g) => !g.correct).length;
  const rung = rungOverride ?? mosaicRung(wrong, mechanic, aids.guesses);
  // The day's own ladder: as many rungs as it has guesses, resampled onto the same curve.
  const ladder = useMemo(() => mosaicLadder(mechanic, aids.guesses), [mechanic, aids.guesses]);
  const over = status !== "playing";

  // SIGNED-IN PLAYERS: restore an already-played day from the server.
  //
  // Without this a daily is only finished on the device that finished it. Open Grebe on a phone
  // after playing on a laptop and localStorage is empty, so Mosaic deals the day's board again
  // and it is playable a second time — which the other three have never allowed. The submit is
  // idempotent (one row per player per day), so the second attempt could never be recorded, but
  // that is not the point: the board should not be offered.
  //
  // Runs only while the local state says "playing". A finished board in localStorage is the
  // richer record — it has the actual guesses — so same-device replay keeps it.
  const restored = useRef<string | null>(null);
  useEffect(() => {
    if (notYet || dev || !daily || !userId || !board) return;
    const key = `${userId}:${date}`;
    if (restored.current === key) return;
    if (status !== "playing") { restored.current = key; return; }
    let live = true;
    void fetchTodayMosaic(date).then((row) => {
      if (!live || !row) return;
      restored.current = key;
      // Counted on the device that played it. Claim the day locally WITHOUT counting, or the
      // save below hands this board to catchUpCounts on the next mount as a fresh play.
      markCountedElsewhere("mosaic", date);
      setElsewhere({ won: row.won, guesses: row.guesses, date });
    });
    return () => { live = false; };
  }, [notYet, dev, daily, userId, board, date, status]);

  // Write the board back on every change, finished ones included: a reload after a win should
  // show what you did rather than silently swapping the animal. Only "Play another" clears it.
  //
  // The bench is exempt. Its boards are forced tiers and autosolves, and letting them overwrite
  // a real game in progress would lose it.
  useEffect(() => {
    if (!board || dev || notYet) return;
    saveMosaicProgress({
      v: MOSAIC_PROGRESS_V,
      date,
      answerId: board.answerId,
      shot: board.shot,
      guessIds: guesses.map((x) => x.node.id),
      gaveUp,
      pathIds,
      tier: aids.tier,
      seen: [...seen.current],
      recentGroups: recentGroups.current,
    });
  }, [board, guesses, gaveUp, pathIds, aids.tier, dev, date]);

  // Report the finish upward, ONCE. App turns it into the local stat, the anonymous count and
  // the leaderboard row, the same way it does for the other three.
  //
  // Fired from an effect rather than from guess()/giveUp() because a round can also end by
  // being restored from storage already finished, and a ref rather than state because firing it
  // must not itself cause a render. The bench is exempt: its rounds are forced tiers and
  // autosolves, and recording them would file a real result for a board nobody played.
  const firedFor = useRef<string | null>(null);
  useEffect(() => {
    if (notYet || !daily || dev || status === "playing" || !board) return;
    if (firedFor.current === date) return;
    firedFor.current = date;
    onCompleteRef.current?.({
      won: status === "won",
      guesses: guesses.length,
      maxGuesses: aids.guesses,
      gaveUp,
      tier: aids.tier,
      date,
      group: groupFor(board.answerId) || null,
    });
  }, [notYet, daily, dev, status, board, date, guesses.length, aids.guesses, aids.tier, gaveUp, groupFor]);

  // Attribution came with the picture, so there is nothing to fetch. Held back until the round
  // is over all the same: the photographer's name is not a clue, but a name under a scrambled
  // picture is one more thing to read for a hint than to look at.
  const credit = over ? board?.shot.credit ?? null : null;

  const guess = useCallback((id: string) => {
    if (!tree || !answerId || status !== "playing") return;
    setGuesses((prev) => {
      if (prev.some((g) => g.node.id === id)) return prev; // already tried
      const scored = scoreMosaicGuess(tree, answerId, id, rootId ?? undefined);
      return scored ? [...prev, scored] : prev;
    });
  }, [tree, answerId, status, rootId]);

  return {
    date,
    answerId,
    guesses,
    status,
    rung,
    rungLabel: mechanic === "shuffle" ? `${ladder[rung] ** 2} tiles` : `${ladder[rung]}px`,
    mechanic,
    setMechanic: (m: MosaicMechanic) => { setMosaicPrefs({ mechanic: m }); setRungOverride(null); },
    rungOverride,
    setRungOverride,
    rungCount: ladder.length,
    // The ladder VALUE at this rung: tiles per side, or the blur width. The picture takes
    // this rather than a rung index, so it needs to know nothing about how long the day is.
    step: ladder[rung],
    candidates,
    aids,
    guardReady,
    // Scored on the guess that WON, so a win on the fourth pays the fourth's value. While
    // playing, the number shown is what the next guess would still be worth, which is the one
    // a player can actually act on.
    points: status === "won"
      ? mosaicPoints(aids.tier, true, elsewhere?.guesses ?? guesses.length, aids.guesses)
      : 0,
    pointsIfNext: mosaicPoints(aids.tier, true, Math.min(guesses.length + 1, aids.guesses), aids.guesses),
    setPath: (ids: string[]) => setPathIds(ids),
    lineageOf: (speciesId: string) => (tree ? mosaicLineagePath(tree, speciesId, browse, undefined, hidden) : []),
    guessesLeft: Math.max(0, aids.guesses - guesses.length),
    // ONE file for the whole round, scrambled in the browser at whichever rung is earned. The
    // staged ladder fetched a different file per rung, which kept the clear ones out of the
    // cache until they were won; sampling live gives that up, and it is the same trade as the
    // URL naming the species. Requested at a width worth downloading rather than at the
    // original, which for a featured animal photo is regularly several megabytes.
    imageUrl: board?.shot.src ?? "",
    imageFull: board?.shot.full ?? "",
    loading: !board && !missing,
    newBoard: () => { clearMosaicProgress(); setDeal((d) => d + 1); },
    credit,
    path,
    options,
    remaining,
    drillInto: (id: string) => setPathIds((p) => [...p, id]),
    drillTo: (depth: number) => setPathIds((p) => p.slice(0, depth)),
    // A first-screen GROUP is several clades at once, and the guess bar can only be held to
    // one. Rather than widen a component Lineage shares, standing on Fish or Other animals
    // simply does not restrict the bar — the chips and the name list still narrow, and one
    // step further in (Ray-finned fish, Molluscs, anything that is a real clade) scopes it
    // again. The drill is an aid, not a cage, so the looser rule costs nothing.
    focusCladeId: focusId && !topGroupById(focusId) ? focusId : null,
    guess,
    giveUp: () => setGaveUp(true),
    solve: () => setBenchSolved(true),
    missing,
    notYet,
    playedElsewhere: elsewhere !== null,
    // A stored picture can 404 later: Wikimedia files get renamed and deleted. Drop the
    // board rather than stranding the player on one that can never render.
    onImageError: () => { clearMosaicProgress(); setMissing(true); },
  };
}
