import { describe, it, expect } from "vitest";
import taxonomy from "../data/taxonomy.json";
import augment from "../data/taxonomyAugment.json";
import { richNodes, type AugmentDoc } from "../data/richTree";
import { buildTree } from "./index";
import { generateGridBoard } from "./grid";
import { guardFrom } from "../data/boardGuard";
import { mosaicPoints, MOSAIC_WIN_FLOOR } from "../data/score";
import { cladeGroup, groupOf } from "../data/clades";
import { CLADE_COMMON } from "../data/cladeNames";
import { MOSAIC_TOP_GROUPS, groupClades } from "../data/mosaicGroups";
import { CHARACTERS, characterRow, characterValue, missingCladeNames, NA } from "./mosaicChars";
import {
  mosaicAnswerFor, mosaicDayFor, mosaicPool, mosaicBrowseSet, scoreMosaicGuess, mosaicRung, mosaicAids, mosaicAidsFor,
  mosaicTierForDate, mosaicDegrees, mosaicScopeId, mosaicLineagePath, mosaicDrillOptions,
  mosaicSampleAnswer, mosaicTileOrder, mosaicMinViews, mosaicLadder, setServedMosaicHistory,
  MOSAIC_ANTI_REPEAT_WINDOW,
  MOSAIC_MIN_VIEWS, MOSAIC_MIN_VIEWS_FAMOUS, MOSAIC_GROUP_PENALTY, MOSAIC_GROUP_WINDOW,
  MOSAIC_BLUR_LADDER, MOSAIC_SHUFFLE_LADDER, MOSAIC_MAX_GUESSES, MOSAIC_DEFAULT_MECHANIC,
} from "./mosaic";

type Nodes = Parameters<typeof buildTree>[0];
const tree = buildTree((taxonomy as { nodes: Nodes }).nodes);
const idOf = (sci: string) => {
  for (const n of tree.byId.values()) if (n.sciName === sci) return n.id;
  throw new Error(`no node ${sci}`);
};

describe("mosaic characters", () => {
  // The guard that matters most. A rule naming a clade the tree lacks matches NOTHING and
  // fails silently, and the obvious names are exactly the ones missing: there is no
  // Pinnipedia, no Arachnida, no Crocodylia, no Charadriiformes in this tree.
  it("references only clades that exist", () => {
    expect(missingCladeNames(tree)).toEqual([]);
  });

  it("reads the convergent cases the way a player would", () => {
    const v = (sci: string, char: string) =>
      characterValue(tree, CHARACTERS.find((c) => c.id === char)!, idOf(sci));
    // A whale is a legless, aquatic, warm-blooded vertebrate with skin, not a fish.
    expect(v("Orcinus orca", "legs")).toBe("0");
    expect(v("Orcinus orca", "water")).toBe("yes");
    expect(v("Orcinus orca", "warm")).toBe("yes");
    expect(v("Orcinus orca", "covering")).toBe("skin");
    // A penguin is a bird that does not fly and does swim.
    expect(v("Aptenodytes forsteri", "flies")).toBe("no");
    expect(v("Aptenodytes forsteri", "water")).toBe("yes");
    expect(v("Aptenodytes forsteri", "covering")).toBe("feathers");
    // A bat is the mammal that does fly.
    expect(v("Pteropus vampyrus", "flies")).toBe("yes");
    // Snakes have no legs; crocodilians have four and are aquatic (they have no order node,
    // so they are covered family by family and were silently wrong before).
    expect(v("Python regius", "legs")).toBe("0");
    expect(v("Crocodylus niloticus", "legs")).toBe("4");
    expect(v("Crocodylus niloticus", "water")).toBe("yes");
  });

  it("marks a plant n/a rather than pretending it has zero legs", () => {
    const row = characterRow(tree, idOf("Helianthus annuus"));
    expect(row.legs).toBe(NA);
    expect(row.warm).toBe(NA);
    expect(row.kingdom).toBe("plant");
  });

  it("never leaves a species without a value for every character", () => {
    const species = [...tree.byId.values()].filter((n) => n.rank === "species");
    for (const c of CHARACTERS) {
      const blank = species.filter((s) => !characterValue(tree, c, s.id));
      expect(blank, `${c.id} blank for ${blank.length}`).toHaveLength(0);
    }
  });
});

describe("mosaic board", () => {
  it("draws a famous, common-named species", () => {
    const pool = mosaicPool(tree, tree.rootId);
    expect(pool.length).toBeGreaterThan(200);
    for (const id of pool.slice(0, 50)) {
      const n = tree.byId.get(id)!;
      expect(n.rank).toBe("species");
      expect(n.common).toBeTruthy();
    }
  });

  it("is a pure function of the date", () => {
    for (const d of ["2026-09-01", "2026-12-25", "2027-03-14"]) {
      expect(mosaicAnswerFor(tree, d)).toBe(mosaicAnswerFor(tree, d));
    }
  });

  it("does not repeat an answer inside the anti-repeat window", () => {
    const lastSeen = new Map<string, number>();
    const tooSoon: string[] = [];
    // Long enough that the famous end is used up: the old re-roll let repeats through there.
    for (let i = 0; i < MOSAIC_ANTI_REPEAT_WINDOW * 3; i++) {
      const d = new Date(Date.UTC(2026, 8, 1) + i * 86400000).toISOString().slice(0, 10);
      const a = mosaicAnswerFor(tree, d)!;
      const prev = lastSeen.get(a);
      if (prev !== undefined && i - prev < MOSAIC_ANTI_REPEAT_WINDOW) tooSoon.push(`${d} after ${i - prev} days`);
      lastSeen.set(a, i);
    }
    expect(tooSoon).toEqual([]);
  });

  // `prior` picks a repeat's photograph, so it has to count real showings: days from launch,
  // never the warm-up the walk runs from MOSAIC_ANCHOR.
  it("counts earlier showings of the answer from launch day", () => {
    const seen = new Map<string, number>();
    let repeats = 0;
    for (let i = 0; i < MOSAIC_ANTI_REPEAT_WINDOW * 3; i++) {
      const d = new Date(Date.UTC(2026, 8, 7) + i * 86400000).toISOString().slice(0, 10);
      const day = mosaicDayFor(tree, d)!;
      expect(day.answerId).toBe(mosaicAnswerFor(tree, d));
      expect(day.prior, d).toBe(seen.get(day.answerId) ?? 0);
      if (day.prior > 0) repeats++;
      seen.set(day.answerId, (seen.get(day.answerId) ?? 0) + 1);
    }
    expect(repeats).toBeGreaterThan(0);
  });

  // The dated draw used to hold ONE pool at the base floor, so raising Monday's floor moved
  // the settings picker and nothing else: the daily would have kept dealing base-floor animals
  // on the days that are supposed to be the famous ones.
  it("draws each day from its own band's pool", () => {
    for (let i = 0; i < 28; i++) {
      const d = new Date(Date.UTC(2026, 8, 7) + i * 86400000).toISOString().slice(0, 10);
      const views = tree.byId.get(mosaicAnswerFor(tree, d)!)!.views ?? 0;
      expect(views, `${d} (tier ${mosaicTierForDate(d)})`)
        .toBeGreaterThanOrEqual(mosaicMinViews(mosaicTierForDate(d)));
    }
  });

  // Same species, same date, whoever asks: the pinner walks from the anchor and so does the
  // client fallback, and a disagreement between them is a board that changes under the player.
  it("resolves a date the same way whatever order it is asked in", () => {
    const dates = ["2026-09-07", "2026-09-12", "2026-10-01", "2026-11-20"];
    const forward = dates.map((d) => mosaicAnswerFor(tree, d));
    const backward = [...dates].reverse().map((d) => mosaicAnswerFor(tree, d)).reverse();
    expect(backward).toEqual(forward);
    expect(forward.every(Boolean)).toBe(true);
  });

  it("keeps a species off the day another game is using it", () => {
    const date = "2026-09-07";
    const plain = mosaicAnswerFor(tree, date)!;
    const avoided = mosaicAnswerFor(tree, date, undefined, (d) =>
      d === date ? new Set([plain]) : new Set());
    expect(avoided).not.toBe(plain);
    expect(avoided).toBeTruthy();
  });

  it("scores an exact guess as correct and all-matching", () => {
    const answer = idOf("Panthera leo");
    const g = scoreMosaicGuess(tree, answer, answer)!;
    expect(g.correct).toBe(true);
    expect(g.cells.every((c) => c.match !== false)).toBe(true);
    // Not "same genus". A species' MRCA with itself is the species, which matches no rank rule,
    // so the walk climbs to the genus and reports the winning guess as a near miss.
    expect(g.proximity).toBe("found it");
    expect(g.degrees).toBe(100);
  });

  it("calls a snake and a monitor lizard ordermates, because they are", () => {
    // Surprising, and correct: Squamata is the order holding all lizards AND snakes, so their
    // MRCA walk lands on it. Worth pinning, since it reads like a bug to anyone who thinks of
    // the two as separate things.
    expect(scoreMosaicGuess(tree, idOf("Varanus komodoensis"), idOf("Natrix natrix"))!.proximity)
      .toBe("same order");
  });

  it("calls two hummingbirds family mates, not just ordermates", () => {
    // An `order` stamp once sat on a clade inside Trochilidae, so the walk met it first.
    expect(scoreMosaicGuess(tree, idOf("Chlorostilbon russatus"), idOf("Mellisuga helenae"))!.proximity)
      .toBe("same family");
  });

  it("does not call a perch and a pufferfish ordermates", () => {
    // Acanthomorphata, which holds dozens of fish orders, carried `order` from Open Tree.
    expect(scoreMosaicGuess(tree, idOf("Perca fluviatilis"), idOf("Takifugu rubripes"))!.proximity)
      .toBe("same class");
  });

  it("scores a near miss as mostly matching and a far miss as mostly not", () => {
    const answer = idOf("Panthera leo");
    const near = scoreMosaicGuess(tree, answer, idOf("Panthera tigris"))!;
    const far = scoreMosaicGuess(tree, answer, idOf("Helianthus annuus"))!;
    const hits = (g: typeof near) => g.cells.filter((c) => c.match === true).length;
    expect(near.correct).toBe(false);
    expect(hits(near)).toBe(near.cells.length);
    expect(hits(far)).toBeLessThan(hits(near));
  });

  it("never scores n/a as a match either way", () => {
    const answer = idOf("Panthera leo");
    const plant = scoreMosaicGuess(tree, answer, idOf("Helianthus annuus"))!;
    const legs = plant.cells.find((c) => c.characterId === "legs")!;
    expect(legs.value).toBe(NA);
    expect(legs.match).toBeNull();
  });

  it("advances one rung per wrong guess and stops at the clearest", () => {
    expect(mosaicRung(0)).toBe(0);
    expect(mosaicRung(3)).toBe(3);
    expect(mosaicRung(99)).toBe(MOSAIC_BLUR_LADDER.length - 1);
    // the last guess is made at the clearest rung, not after the reveal
    expect(MOSAIC_MAX_GUESSES).toBe(MOSAIC_BLUR_LADDER.length + 1);
  });

  it("hands back the tuned ladder verbatim at the baseline length", () => {
    expect(mosaicLadder("shuffle", MOSAIC_MAX_GUESSES)).toEqual([...MOSAIC_SHUFFLE_LADDER]);
    expect(mosaicLadder("blur", MOSAIC_MAX_GUESSES)).toEqual([...MOSAIC_BLUR_LADDER]);
  });

  it("resamples a longer day onto the same curve rather than repeating a rung", () => {
    for (const mech of ["shuffle", "blur"] as const) {
      const base = mosaicLadder(mech, MOSAIC_MAX_GUESSES);
      const down = base[0] > base[base.length - 1];
      for (const g of [8, 9, 10, 12]) {
        const lad = mosaicLadder(mech, g);
        // One rung per guess bar the last, which is spent at the clearest.
        expect(lad).toHaveLength(g - 1);
        // Same endpoints the tuning settled on, so a longer day is not a different game.
        expect(lad[0]).toBe(base[0]);
        expect(lad[lad.length - 1]).toBe(base[base.length - 1]);
        // Every step distinct and moving the same way: no rung shown twice in a row, which is
        // a guess that changes nothing on screen.
        expect(new Set(lad).size).toBe(lad.length);
        for (let i = 1; i < lad.length; i++) {
          expect(down ? lad[i] < lad[i - 1] : lad[i] > lad[i - 1]).toBe(true);
        }
      }
    }
  });

  it("advances one rung per miss and spends the last guess at the clearest", () => {
    for (const g of [8, 9, 10]) {
      for (let w = 0; w < g - 1; w++) expect(mosaicRung(w, "shuffle", g)).toBe(w);
      expect(mosaicRung(g - 1, "shuffle", g)).toBe(g - 2);
    }
  });

  it("shuffles by default", () => {
    expect(MOSAIC_DEFAULT_MECHANIC).toBe("shuffle");
  });
});

describe("mosaic week", () => {
  // 2026-08-17 is a Monday.
  const MON = "2026-08-17";
  const day = (n: number) => new Date(Date.UTC(2026, 7, 17) + n * 86400000).toISOString().slice(0, 10);

  it("numbers the weekdays the way the other games do", () => {
    expect(mosaicTierForDate(MON)).toBe(1);
    expect(mosaicTierForDate(day(5))).toBe(6); // Saturday
    expect(mosaicTierForDate(day(6))).toBe(7); // Sunday
  });

  // How much the closeness column hands you in plain language, most first. Not an information
  // ordering: the number carries far more of that than the rank does. It is a HELP ordering,
  // and the rank comes first because it is a scope the drill can act on. See MosaicProximityMode.
  const PROX_HELP: Record<string, number> = { both: 0, named: 1, degrees: 2 };

  it("takes an aid away, never gives one back, across the week", () => {
    const week = [0, 1, 2, 3, 4, 5, 6].map((n) => mosaicAidsFor(day(n)));
    // Monotonic: once a lever is off it stays off for the rest of the week.
    for (let i = 1; i < week.length; i++) {
      expect(Number(week[i].lookup)).toBeLessThanOrEqual(Number(week[i - 1].lookup));
      expect(PROX_HELP[week[i].proximity]).toBeGreaterThanOrEqual(PROX_HELP[week[i - 1].proximity]);
    }
    // The drill never goes. It carries the candidate NAME list, and a day without that is not a
    // harder Mosaic, it is a worse one. Asserted rather than left to the monotonicity above,
    // which a constant-false week would also satisfy.
    for (const a of week) expect(a.subset).toBe(true);

    expect(week[0]).toMatchObject({ lookup: true, proximity: "both" });    // Mon
    expect(week[2]).toMatchObject({ lookup: true, proximity: "named" });   // Wed
    expect(week[3]).toMatchObject({ lookup: true, proximity: "degrees" }); // Thu
    expect(week[6]).toMatchObject({ lookup: false, proximity: "degrees" }); // Sun
  });

  // One lever per boundary, so a band differs from the one before it in exactly one way, and a
  // reader of the table can always say which. Wednesday is the declared exception: its mechanics
  // are Monday's, so the fame floor has to carry that step and moves alongside the column.
  it("changes one lever per band boundary, Wednesday excepted", () => {
    const week = [1, 2, 3, 4, 5, 6, 7].map(mosaicAids);
    const levers = (a: typeof week[number], b: typeof week[number]) =>
      Number(a.lookup !== b.lookup) +
      Number(a.proximity !== b.proximity) +
      Number(a.subset !== b.subset) +
      Number(mosaicMinViews(a.tier) !== mosaicMinViews(b.tier));

    expect(levers(week[0], week[1])).toBe(0); // Mon = Tue
    expect(levers(week[1], week[2])).toBe(2); // Tue -> Wed: floor AND column, on purpose
    expect(levers(week[2], week[3])).toBe(1); // Wed -> Thu: the column
    expect(levers(week[3], week[4])).toBe(0); // Thu = Fri
    expect(levers(week[4], week[5])).toBe(1); // Fri -> Sat: the lookup
    expect(levers(week[5], week[6])).toBe(0); // Sat = Sun
  });

  it("gives more guesses as it takes the aids away, and never fewer", () => {
    const week = [1, 2, 3, 4, 5, 6, 7].map(mosaicAids);
    for (let i = 1; i < week.length; i++) {
      expect(week[i].guesses).toBeGreaterThanOrEqual(week[i - 1].guesses);
    }
    // The baseline is the aided end of the week; the days that give something up get more.
    expect(week[0].guesses).toBe(MOSAIC_MAX_GUESSES);
    expect(week[6].guesses).toBeGreaterThan(week[0].guesses);
    // The extra guess is compensation for the LOOKUP now, not for a lost candidate list, so it
    // arrives with the first band that has less than a full toolkit and does not climb again.
    expect(week[3].guesses).toBe(week[6].guesses);
    // Every day still ends on a guess the player can actually make at the clearest rung.
    for (const a of week) expect(a.guesses).toBeGreaterThan(MOSAIC_SHUFFLE_LADDER.length - 1);
  });

  it("keeps the floor at a tenth however long the day is", () => {
    // A longer day must not become a cheaper one: the last guess is worth the same share of the
    // day's ceiling whether there are eight of them or ten.
    for (const t of [1, 6]) {
      const a = mosaicAids(t);
      const first = mosaicPoints(t, true, 1, a.guesses);
      const last = mosaicPoints(t, true, a.guesses, a.guesses);
      expect(last / first).toBeCloseTo(MOSAIC_WIN_FLOOR, 1);
    }
  });

  it("clamps a forced tier rather than handing back an undefined set of aids", () => {
    for (const t of [-3, 0, 1, 7, 12, 4.4]) {
      const a = mosaicAids(t);
      expect(a.tier).toBeGreaterThanOrEqual(1);
      expect(a.tier).toBeLessThanOrEqual(7);
      expect(typeof a.lookup).toBe("boolean");
    }
  });
});

// Mosaic is played on the SAME tree as Kinship and Branches, and its two aids answer their
// questions exactly: the lookup is species -> its clades (Kinship's whole question) and the
// drill is clade -> its species (Branches'). Unguarded, 49% of Kinship's groups had their answer
// clade printed in the chain of every member: type the sixteen tiles, read off the four groups.
// Nothing but this test would notice that coming back.
describe("mosaic does not answer Kinship", () => {
  // Mosaic's aids run on the BASE tree; Kinship deals from the rich one. That mismatch is the
  // real configuration, so the test keeps it rather than tidying both onto one tree.
  const pool = new Set(mosaicPool(tree, mosaicScopeId(tree)));
  // What the two AIDS count: every animal in the tree, not the fame-filtered answer set.
  // Guarding that set here would test panels the player no longer sees.
  const browse = new Set(mosaicBrowseSet(tree, mosaicScopeId(tree)));
  const richTree = buildTree(richNodes((taxonomy as { nodes: Nodes }).nodes, augment as AugmentDoc<Nodes[number]>));
  const boards = (() => {
    const out: { cladeId: string; memberIds: string[] }[][] = [];
    // The generator directly, not gridBoardFor: the scheduled version replays the anti-repeat
    // history from its anchor, which costs seconds per call and grows with the calendar.
    for (let i = 0; i < 12; i++) {
      const d = new Date(Date.UTC(2026, 7, 20) + i * 86400000).toISOString().slice(0, 10);
      for (let tier = 1; tier <= 7; tier += 3) {
        const b = generateGridBoard(richTree, d, tier);
        if (b) out.push(b.groups);
      }
    }
    return out;
  })();

  /** Groups whose clade the lookup names for every one of their members. */
  const viaLookup = (hidden: ReadonlySet<string>) =>
    boards.flat().filter((g) =>
      g.memberIds.every((m) =>
        mosaicLineagePath(tree, m, browse, undefined, hidden).some((l) => l.id === g.cladeId))).length;

  /** Groups the drill will name, anywhere below the game's root. */
  const viaDrill = (hidden: ReadonlySet<string>) => {
    const named = new Set<string>();
    const stack = [mosaicScopeId(tree)];
    for (let guard = 0; stack.length && guard < 20000; guard++) {
      const c = stack.pop()!;
      for (const o of mosaicDrillOptions(tree, c, browse, hidden)) {
        if (named.has(o.id)) continue;
        named.add(o.id);
        stack.push(o.id);
      }
    }
    return boards.flat().filter((g) => named.has(g.cladeId)).length;
  };

  it("guards both panels once today's boards are known", () => {
    expect(boards.flat().length).toBeGreaterThan(100); // the sweep actually ran
    for (const groups of boards) {
      const hidden = guardFrom({ groups: groups.map((g) => ({ cladeId: g.cladeId })), tiles: [] }, null).hidden;
      // Nothing from THIS board survives in either panel.
      const exposed = groups.filter((g) =>
        g.memberIds.every((m) =>
          mosaicLineagePath(tree, m, browse, undefined, hidden).some((l) => l.id === g.cladeId)));
      expect(exposed.map((g) => g.cladeId)).toEqual([]);
    }
  }, 30000);

  // The guard has to be doing work, not passing because the lookup is empty. Unguarded, real
  // groups leak through both panels; that is the state this test exists to keep us out of.
  it("would leak without the guard, which is why it exists", () => {
    const none = new Set<string>();
    expect(viaLookup(none) + viaDrill(none)).toBeGreaterThan(0);
  }, 30000);

  // Part two of the same guard, at the other end: the day's answer is never itself a tile on
  // another game's board. Measured over 60 days the natural draw never collides, so this is
  // insurance — but insurance that has to demonstrably work, hence a forced collision here.
  it("re-rolls an answer that lands on another game's board", () => {
    const d = "2026-09-10";
    const natural = mosaicAnswerFor(tree, d)!;
    expect(natural).toBeTruthy();
    const avoided = mosaicAnswerFor(tree, d, undefined, (day) =>
      day === d ? new Set([natural]) : new Set());
    expect(avoided).toBeTruthy();
    expect(avoided).not.toBe(natural);
    // Still a real, drawable answer rather than a fallback.
    expect(pool.has(avoided!)).toBe(true);
  });

  it("leaves the natural schedule alone on every other day", () => {
    // An avoider that never fires must reproduce the unguarded walk exactly, or pinning with it
    // enabled would silently reshuffle the calendar.
    const empty = () => new Set<string>();
    for (const d of ["2026-09-01", "2026-09-15", "2026-10-02"]) {
      expect(mosaicAnswerFor(tree, d, undefined, empty)).toBe(mosaicAnswerFor(tree, d));
    }
  });

  it("never draws an extinct animal, but keeps it in the pool and the guess list", () => {
    const scope = mosaicScopeId(tree);
    const haast = idOf("Harpagornis moorei");
    expect(tree.byId.get(haast)!.extinct).toBe(true);
    for (let i = 0; i < 365; i++) {
      const t = new Date("2026-10-03T00:00:00Z");
      t.setUTCDate(t.getUTCDate() + i);
      const id = mosaicAnswerFor(tree, t.toISOString().slice(0, 10))!;
      expect(tree.byId.get(id)!.extinct).toBeFalsy();
    }
    // A board pinned before the filter must still restore, and the animal stays guessable.
    expect(mosaicPool(tree, scope)).toContain(haast);
    expect(mosaicBrowseSet(tree, scope)).toContain(haast);
  });

  it("replays served answers instead of regenerating them", () => {
    const d = "2026-09-20";
    const natural = mosaicAnswerFor(tree, d)!;
    const served = [...pool].find((id) => id !== natural)!;
    try {
      setServedMosaicHistory(new Map([[d, served]]));
      expect(mosaicAnswerFor(tree, d)).toBe(served);
      // ...and the window counts it, so it cannot come straight back.
      for (let i = 1; i <= MOSAIC_ANTI_REPEAT_WINDOW; i++) {
        const t = new Date(`${d}T00:00:00Z`);
        t.setUTCDate(t.getUTCDate() + i);
        expect(mosaicAnswerFor(tree, t.toISOString().slice(0, 10))).not.toBe(served);
      }
    } finally {
      setServedMosaicHistory(null);
    }
    expect(mosaicAnswerFor(tree, d)).toBe(natural);
  });

  it("leaves the lookup something to scope by", () => {
    const sample = [...browse].filter((_, i) => i % 7 === 0);
    const chains = sample.map((s) => mosaicLineagePath(tree, s, browse).length);
    const mean = chains.reduce((a, b) => a + b, 0) / chains.length;
    expect(mean).toBeGreaterThan(2);
    // A species the lookup can say nothing about is a dead panel, so it stays rare.
    expect(chains.filter((c) => c === 0).length / chains.length).toBeLessThan(0.02);
  });
});

describe("mosaic degrees", () => {
  const scope = mosaicScopeId(tree);
  const deg = (a: string, g: string) => mosaicDegrees(tree, idOf(a), idOf(g), scope);

  it("reads 100 on the answer and falls away with distance", () => {
    expect(deg("Panthera leo", "Panthera leo")).toBe(100);
    const sister = deg("Panthera leo", "Panthera tigris");
    const order = deg("Panthera leo", "Canis lupus");
    const far = deg("Panthera leo", "Aptenodytes forsteri");
    expect(sister).toBeGreaterThan(order);
    expect(order).toBeGreaterThan(far);
    expect(far).toBeGreaterThanOrEqual(0);
  });

  // The subset filter must not move the reading. Rescaling to the player's current narrowing
  // would answer "is the answer even in here", which they never asked and did not earn, and it
  // would rewrite every earlier row each time they moved the filter.
  it("defaults to the game's scope, which a narrower root would visibly change", () => {
    const answer = idOf("Panthera leo");
    const guess = idOf("Canis lupus");
    const mammals = [...tree.byId.values()].find((n) => n.sciName === "Mammalia")!;
    const atScope = mosaicDegrees(tree, answer, guess, scope);
    // Same two animals, read against a tighter root: a different number, which is exactly why
    // the root has to be fixed.
    expect(mosaicDegrees(tree, answer, guess, mammals.id)).not.toBe(atScope);
    // …and the default, with no root passed, is the game's own.
    expect(mosaicDegrees(tree, answer, guess)).toBe(atScope);
    expect(scoreMosaicGuess(tree, answer, guess)!.degrees).toBe(atScope);
  });

  it("scores every guess with both readings, so the day decides which is shown", () => {
    const g = scoreMosaicGuess(tree, idOf("Panthera leo"), idOf("Panthera tigris"), scope)!;
    expect(g.proximity).toBe("same genus");
    expect(g.degrees).toBeGreaterThan(0);
  });
});

describe("mosaic sampling (the beta's draw)", () => {
  const scope = mosaicScopeId(tree);
  const pool = new Set(mosaicPool(tree, scope));

  it("only ever draws from the answer pool", () => {
    // 200 draws across a fixed sweep of the unit interval, so this covers the whole weighted
    // range rather than wherever Math.random happens to land today.
    for (let i = 0; i < 200; i++) {
      const id = mosaicSampleAnswer(tree, { scopeRootId: scope, rand: () => i / 200 });
      expect(pool.has(id!)).toBe(true);
    }
  });

  it("never draws an excluded species", () => {
    // The real exclusion is today's Kinship and Branches tiles. Exclude all but one animal and
    // the draw has exactly one legal answer left, wherever in the range it lands.
    const all = [...pool];
    const keep = all[Math.floor(all.length / 2)];
    const exclude = new Set(all.filter((id) => id !== keep));
    for (let i = 0; i < 50; i++) {
      expect(mosaicSampleAnswer(tree, { scopeRootId: scope, exclude, rand: () => i / 50 })).toBe(keep);
    }
  });

  it("reports no answer rather than an excluded one when the pool is exhausted", () => {
    expect(mosaicSampleAnswer(tree, { scopeRootId: scope, exclude: pool })).toBeNull();
  });

  it("leans toward the better-known end, like the dated draw", () => {
    // Not a distribution test, a direction test: the sampled median should sit well above the
    // pool's, or the beta is dealing animals nobody can name and the difficulty does not carry
    // over when this becomes a daily.
    const views = (id: string) => tree.byId.get(id)?.views ?? 0;
    const drawn: number[] = [];
    for (let i = 0; i < 400; i++) {
      drawn.push(views(mosaicSampleAnswer(tree, { scopeRootId: scope, rand: () => (i + 0.5) / 400 })!));
    }
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    expect(median(drawn)).toBeGreaterThan(median([...pool].map(views)));
  });
});

describe("mosaic tile order", () => {
  it("is a permutation of every tile, at every rung", () => {
    for (let rung = 0; rung < MOSAIC_SHUFFLE_LADDER.length; rung++) {
      const n = MOSAIC_SHUFFLE_LADDER[rung];
      const order = mosaicTileOrder(`seed:${rung}`, n);
      expect(order).toHaveLength(n * n);
      // Every source cell used exactly once: no tile is dropped and none is shown twice, which
      // would quietly delete part of the animal.
      expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length: n * n }, (_, i) => i));
    }
  });

  it("is stable for a seed, so a re-render does not rescramble the picture", () => {
    expect(mosaicTileOrder("x:0", 8)).toEqual(mosaicTileOrder("x:0", 8));
  });

  it("actually shuffles", () => {
    const n = 8;
    const order = mosaicTileOrder("x:0", n);
    const fixed = order.filter((from, i) => from === i).length;
    // A shuffle of 64 leaves one tile home on average; anything near all of them means the
    // permutation is not being applied.
    expect(fixed).toBeLessThan(n);
  });
});

describe("mosaic variety", () => {
  const scope = mosaicScopeId(tree);
  // The buckets the stats bars already speak, so a run reads the way a player would describe it.
  const label = (id: string) => cladeGroup(groupOf(tree, id)).label;

  // A whole sitting, drawn the way the game draws one: the last few groups damp the next.
  const sitting = (n: number, cooldown: boolean) => {
    const out: string[] = [];
    const recent: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = mosaicSampleAnswer(tree, {
        scopeRootId: scope,
        cooldown: cooldown ? { of: label, recent: [...recent] } : undefined,
      })!;
      out.push(label(id));
      recent.push(label(id));
      if (recent.length > MOSAIC_GROUP_WINDOW) recent.shift();
    }
    return out;
  };
  const longestRun = (gs: string[]) => {
    let best = 1, cur = 1;
    for (let i = 1; i < gs.length; i++) { cur = gs[i] === gs[i - 1] ? cur + 1 : 1; best = Math.max(best, cur); }
    return best;
  };

  it("stops the long runs of one group", () => {
    // The complaint this exists for: five birds in a row. Unaided the same pool runs to eight.
    expect(longestRun(sitting(600, true))).toBeLessThan(5);
  });

  it("damps rather than bans, so two in a row can still happen", () => {
    const gs = sitting(600, true);
    expect(longestRun(gs)).toBeGreaterThan(1);
    // And the pool does not turn into a rota: every group is still reachable.
    expect(new Set(gs).size).toBeGreaterThan(4);
  });

  it("costs a group weight for each recent appearance, in order", () => {
    // Not a distribution test. Pin the mechanism: more recent birds means less bird.
    const share = (recent: string[]) => {
      let birds = 0;
      for (let i = 0; i < 300; i++) {
        const id = mosaicSampleAnswer(tree, { scopeRootId: scope, cooldown: { of: label, recent } })!;
        if (label(id) === "Birds") birds++;
      }
      return birds;
    };
    expect(share(["Birds", "Birds"])).toBeLessThan(share([]));
    expect(MOSAIC_GROUP_PENALTY).toBeLessThan(1);
  });
});

describe("mosaic obscurity floor", () => {
  const scope = mosaicScopeId(tree);

  it("is stated per band and does not track any other lever", () => {
    // Monday and Tuesday draw from the famous end. It is their only difference from Wednesday.
    for (const t of [1, 2]) expect(mosaicMinViews(t)).toBe(MOSAIC_MIN_VIEWS_FAMOUS);
    // Wednesday on, including the weekend, which keeps the candidate list that makes an
    // unfamiliar animal recognisable.
    for (const t of [3, 4, 5, 6, 7]) expect(mosaicMinViews(t)).toBe(MOSAIC_MIN_VIEWS);
    expect(MOSAIC_MIN_VIEWS_FAMOUS).toBeGreaterThan(MOSAIC_MIN_VIEWS);
  });

  // The regression guard for the trap this replaced: the floor used to read `aids.subset`, so
  // putting the drill on all week would have collapsed every day onto the base floor in silence
  // and made the weekend MORE obscure than the opening. Tie it to nothing but the tier.
  it("does not move when the aids do", () => {
    expect(mosaicAids(1).subset).toBe(mosaicAids(7).subset);
    expect(mosaicMinViews(1)).not.toBe(mosaicMinViews(7));
  });

  it("leaves the opening days a pool worth drawing from", () => {
    const famous = mosaicPool(tree, scope, MOSAIC_MIN_VIEWS_FAMOUS);
    const base = mosaicPool(tree, scope, MOSAIC_MIN_VIEWS);
    expect(famous.length).toBeGreaterThan(300);
    expect(famous.length).toBeLessThan(base.length);
    // A subset, not a different pool: raising the floor only removes.
    expect(famous.every((id) => base.includes(id))).toBe(true);
  });

  it("never deals below the day's floor", () => {
    for (let i = 0; i < 200; i++) {
      const id = mosaicSampleAnswer(tree, { scopeRootId: scope, minViews: MOSAIC_MIN_VIEWS_FAMOUS })!;
      expect(tree.byId.get(id)!.views ?? 0).toBeGreaterThanOrEqual(MOSAIC_MIN_VIEWS_FAMOUS);
    }
  });
});

// The drill is the only way to narrow, so an answer no chip can reach is an answer the panel
// quietly rules out. This is the guard against that, and it caught a real gap: "Chordates" was
// the first named node down four separate paths, so it appeared as one 756-species chip that
// duplicated Birds, Mammals, Fish and Amphibians while hiding turtles, sharks, crocodilians,
// the tuatara and the sea lamprey behind it.
describe("the first screen reaches every animal", () => {
  // The tree the GAME runs on, not the raw file. loadTaxonomy applies CLADE_COMMON as a
  // correction layer, and it decides which clades have a name to be offered under: without it
  // Chondrichthyes is anonymous and the sharks scatter, which is a different tree from the one
  // a player ever sees. The rest of this file uses the raw tree deliberately, so this is local.
  const tree = buildTree(
    (taxonomy as { nodes: Nodes }).nodes.map((n) =>
      n.rank !== "species" && CLADE_COMMON[n.sciName] ? { ...n, common: CLADE_COMMON[n.sciName] } : n
    )
  );
  const scope = mosaicScopeId(tree);
  const browse = new Set(mosaicBrowseSet(tree, scope));

  // THE GUARD ON THE OPENING MENU. It used to be derived — the shared stats buckets plus
  // whatever the tree walk turned up — and that only held together while the drill counted the
  // fame-filtered answer pool, which kept the invertebrates out of the panel by accident. Once
  // the panel counted every species the walk had nothing to collapse them into and the first
  // screen filled with single obscure genera, because this tree's top is a chain of unnamed
  // junctions. MOSAIC_TOP_GROUPS states the menu instead; this is what stops a taxonomy change
  // quietly stranding a branch behind no chip at all.
  it("puts every animal under one of the first-screen groups", () => {
    const reached = new Set<string>();
    for (const g of MOSAIC_TOP_GROUPS) {
      for (const c of groupClades(tree, g)) {
        const stack = [c.id];
        while (stack.length) {
          const k = stack.pop()!;
          if (browse.has(k)) reached.add(k);
          for (const x of tree.childrenOf.get(k) ?? []) stack.push(x);
        }
      }
    }
    const missed = [...browse].filter((id) => !reached.has(id));
    expect(missed.map((id) => tree.byId.get(id)?.common ?? tree.byId.get(id)?.sciName)).toEqual([]);
  });

  it("names every clade it lists", () => {
    // A group whose clades are all absent from the tree would render as an empty chip, and a
    // typo in the table is exactly how that happens.
    for (const g of MOSAIC_TOP_GROUPS) {
      expect(groupClades(tree, g).length).toBeGreaterThan(0);
    }
  });

  it("stays a short menu", () => {
    // The whole point of stating it. Seven chips fit on a phone without scrolling; a list that
    // has grown past a dozen has stopped being a menu and is hiding branches again.
    expect(MOSAIC_TOP_GROUPS.length).toBeLessThanOrEqual(12);
  });
});

describe("every drill step accounts for everything under it", () => {
  const tree = buildTree(
    (taxonomy as { nodes: Nodes }).nodes.map((n) =>
      n.rank !== "species" && CLADE_COMMON[n.sciName] ? { ...n, common: CLADE_COMMON[n.sciName] } : n
    )
  );
  const scope = mosaicScopeId(tree);
  // Every species the panel offers, which is every animal — the drill stopped counting the
  // answer pool when that turned out to publish the fame floor.
  const pool = new Set(mosaicBrowseSet(tree, scope));
  const under = (id: string) => {
    const out = new Set<string>();
    const stack = [id];
    while (stack.length) {
      const c = stack.pop()!;
      if (pool.has(c)) out.add(c);
      for (const k of tree.childrenOf.get(c) ?? []) stack.push(k);
    }
    return out;
  };

  it("offers a chip for every possible answer beneath it, at every level", () => {
    const gaps: string[] = [];
    const seen = new Set<string>();
    const walk = (id: string, depth: number) => {
      if (seen.has(id) || depth > 14) return;
      seen.add(id);
      const opts = mosaicDrillOptions(tree, id, pool);
      if (!opts.length) return; // the end of a branch: the name list takes over
      const covered = new Set<string>();
      for (const o of opts) for (const s of under(o.id)) covered.add(s);
      const here = under(id);
      if (covered.size < here.size) {
        const missed = [...here].filter((x) => !covered.has(x));
        gaps.push(`${tree.byId.get(id)?.common ?? tree.byId.get(id)?.sciName}: ${missed.map((m) => tree.byId.get(m)?.common).join(", ")}`);
      }
      for (const o of opts) walk(o.id, depth + 1);
    };
    walk(scope, 0);
    expect(gaps).toEqual([]);
  });

  it("reaches the fin whale through its family, which had no chip at all", () => {
    const sciId = (sci: string) => [...tree.byId.values()].find((n) => n.sciName === sci)!.id;
    // Baleen whales offers GROUPS, not a mix of two genera and three loose whales.
    const baleen = mosaicDrillOptions(tree, sciId("Mysticeti"), pool);
    expect(baleen.map((o) => o.id)).toContain(sciId("Balaenopteridae")); // by id: its label is English now
    expect(baleen.every((o) => o.rank !== "species")).toBe(true);
    // …and the family is where the fin whale finally appears, as a species, so the panel can
    // offer it as a guess rather than as another level to descend into.
    const rorquals = mosaicDrillOptions(tree, sciId("Balaenopteridae"), pool);
    expect(rorquals.find((o) => o.id === sciId("Balaenoptera physalus"))?.rank).toBe("species");
  });

  // The walk descends past a Latin-only clade to look for names a player can read, and that is
  // right where it finds some. Where it finds none it used to descend anyway and spend four
  // rows saying what one row said: Longirostres, the crocodiles and gharials, arrived as
  // Crocodylus, Gavialis, Mecistops and Tomistoma.
  it("keeps a Latin group whole when nothing below it has a common name", () => {
    const sciId = (sci: string) => [...tree.byId.values()].find((n) => n.sciName === sci)!.id;
    const reptiles = mosaicDrillOptions(tree, sciId("Sauropsida"), pool).map((o) => o.label);
    // Crocodylia is a named node (Open Tree, exact membership), so the crocodilians come as one
    // chip, under its CLADE_COMMON name, rather than as the four loose genera this test was
    // written against.
    expect(reptiles).toContain("Crocodiles");
    for (const genus of ["Crocodylus", "Gavialis", "Mecistops", "Tomistoma"]) {
      expect(reptiles).not.toContain(genus);
    }
    expect(reptiles).toContain("Birds");
  });

  // A ranked Latin clade used to be seen through like any junction, so Bees, wasps & ants laid
  // its families, tribes and genera side by side and Mammals listed marsupial genera beside
  // Eutherians.
  it("stops at ranked Latin levels instead of seeing through them", () => {
    const sciId = (sci: string) => [...tree.byId.values()].find((n) => n.sciName === sci)!.id;
    const wasps = mosaicDrillOptions(tree, sciId("Hymenoptera"), pool).map((o) => o.id);
    expect(wasps).toContain(sciId("Aculeata"));
    expect(wasps).not.toContain(sciId("Apoidea"));
    const stinging = mosaicDrillOptions(tree, sciId("Aculeata"), pool).map((o) => o.id);
    expect(stinging).toContain(sciId("Apoidea"));
    expect(stinging).not.toContain(sciId("Apis"));
    const mammals = mosaicDrillOptions(tree, sciId("Mammalia"), pool);
    expect(mammals.every((o) => !["genus", "family"].includes(o.rank))).toBe(true);
  });

  // The junction splits synthesise labels that list their own contents. As the name of a group
  // you have already picked they are fine; as a CHOICE they say less than the chips they would
  // replace, so the rule above deliberately does not use them.
  it("does not offer a synthesised A & B label in place of its parts", () => {
    const sciId = (sci: string) => [...tree.byId.values()].find((n) => n.sciName === sci)!.id;
    const options = mosaicDrillOptions(tree, sciId("Artamidae"), pool);
    expect(options.some((o) => / & /.test(o.label))).toBe(false);
    // By id: some of these genera carry an English name now (Strepera reads "Currawongs").
    expect(options.map((o) => o.id)).toEqual(expect.arrayContaining(["Cracticus", "Gymnorhina", "Melloria", "Strepera"].map(sciId)));
  });
});
