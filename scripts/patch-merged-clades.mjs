// Name the small clades that fall through every other net, by joining what is inside them:
// "Vicugna & Lama", "Curcuma & Ginger", "Onagreae & Epilobieae".
//
// A clade needs 4-25 common-named species to be a group. Plenty of real branches sit just
// under that and are invisible, and so is their parent, because OTL only labels a node when
// it happens to be a taxon in its own taxonomy. The parent of two 2-species genera holds
// four species and would make a perfectly good group; it just has no name to print on solve.
//
// This is NOT the general "name the anonymous clades" idea, which was measured repeatedly
// and failed: of 1,065 anonymous clades at usable size, 613 already have a usable group
// BELOW them, and naming those trades finer groups for coarser ones. This script takes only
// the ~140 where nothing below is usable, so the name adds a group and costs none.
//
// The labels are honest rather than invented — the clade really is "Vicugna and Lama" — and
// a label is revealed only once its group is SOLVED, so naming a member species in it
// ("Curcuma & Ginger") tells the player nothing while they are still sorting.
//
// Measured over two 365-day windows, on top of mixed-granularity containers and the 90-day
// set gate. It measured NEGATIVE before those two existed, which is why it lands only now:
//   distinct groups used              235 -> 259   (243 -> 255)
//   distinct four-group combinations  296 -> 308   (302 -> 304)
//   distinct species shown           1551 -> 1612  (1571 -> 1581)
//   boards with nothing confusable       5 -> 2       (3 -> 3)
//   board has a freebie group           68 -> 60     (67 -> 60)
// Near-repeat boards are the one wash: 55 -> 45 in one window, 51 -> 61 in the other.
//
// THE LABEL GOES IN sciName, NOT common. `common` marks a group as nicely-named and sorts it
// ahead of every Latin theme in orderedThemes, and that ranking advantage makes these small
// groups DISPLACE better ones instead of supplementing them: side by side, `common` gave up
// a third of the added groups and pushed distinct species BELOW doing nothing at all. Display is
// unaffected either way — GridGame prints the scientific subtitle only when it differs from
// the label, already the case for the ~50% of groups that are Latin-only.
//
// Labels are built from names BAKED into the tree, not from the CLADE_COMMON override layer
// that loadRichTree applies at runtime — that is TypeScript and this is a build script. So a
// clade whose English name lives only in that override contributes its Latin name instead
// ("Cranchiidae & Ommastrephidae" rather than "Cranchiidae & Flying squid"). One label of
// 140 today. Harmless, and the fix is to move that override into the baked data.
//
// Run AFTER finalize, like patch-wiki-titles and patch-clade-views. Idempotent.
//   node scripts/patch-merged-clades.mjs [--base] [--dry] [--refresh-only]
import fs from "node:fs";
import { loadRich, modeFromArgs } from "./rich-tree.mjs";

const dry = process.argv.includes("--dry");
// --refresh-only rebuilds existing labels (below) and names no new clade.
const refreshOnly = process.argv.includes("--refresh-only");
// Mirrors MIN/MAX_THEME_LEAVES and MIN_BOARD_FAME in core/grid.ts.
const MIN_LEAVES = 4, MAX_LEAVES = 25, MIN_FAME = 2000;
// Two or three parts reads as a category; more is a list.
const MIN_PARTS = 2, MAX_PARTS = 3;

const { all, save, mode } = loadRich({ mode: modeFromArgs() });
const byId = new Map(all.map((n) => [n.id, n]));
const kids = new Map();
for (const n of all) {
  if (n.parentId == null) continue;
  (kids.get(n.parentId) ?? kids.set(n.parentId, []).get(n.parentId)).push(n.id);
}
const isLeaf = (id) => !(kids.get(id)?.length);
const leafCache = new Map();
const leavesUnder = (id) => {
  const hit = leafCache.get(id);
  if (hit) return hit;
  const ch = kids.get(id);
  let out;
  if (!ch || !ch.length) out = [id];
  else { out = []; for (const c of ch) out.push(...leavesUnder(c)); }
  leafCache.set(id, out);
  return out;
};
const namedLeaves = (id) => leavesUnder(id).filter((l) => byId.get(l)?.common);
const views = (id) => byId.get(id)?.views ?? 0;
const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
const recog = (id) => median([...leavesUnder(id)].sort((a, b) => views(b) - views(a)).slice(0, 4).map(views));
const labelOf = (id) => { const n = byId.get(id); return n?.common ?? n?.sciName ?? null; };

// Exactly grid.ts's admission test: a node that could already serve as a group.
const isTheme = (id) => {
  const n = byId.get(id);
  if (!n || isLeaf(id) || (!n.sciName && !n.common)) return false;
  const k = namedLeaves(id).length;
  return k >= MIN_LEAVES && k <= MAX_LEAVES;
};
const hasThemeBelow = (id) => (kids.get(id) ?? []).some((c) => isTheme(c) || hasThemeBelow(c));

// Every label this script ever wrote is marked `synthetic`, so the games other than Kinship can
// treat the node as the anonymous clade it really is. A rerun skips nodes it already named (they
// are no longer anonymous), so the mark is backfilled here rather than only set on apply. A
// scientific name never contains " & ", so that test cannot catch a real taxon.
for (const n of all) if (n.sciName?.includes(" & ")) n.synthetic = true;

// The parts a label is built from: each child's label, looking through unlabelled children.
const partsOf = (id) => {
  const parts = [];
  const walk = (x) => {
    for (const c of kids.get(x) ?? []) {
      const l = labelOf(c);
      if (l) parts.push(l);
      else walk(c);
    }
  };
  walk(id);
  return [...new Set(parts)];
};
// A part that is itself a joined label counts as the names it joins: "Crotophagidae &
// Roadrunners & Dromococcyx & Tapera" is a list of four, however it was put together.
const pieces = (parts) => new Set(parts.flatMap((x) => x.split(" & "))).size;

// REFRESH. A label lists the parts its node held when it was named. When the tree below changes
// (the rich tree's own clades, a new augment species), so can the parts: "Erythrura & Amandava"
// came to hold Estrilda. Such a label is rebuilt from the current children when they still make
// a 2-3 part label. Otherwise it is dropped, since it no longer names what is under it: a board
// that already showed it keeps it, because pins record their group names (FrozenMeaning in
// src/data/pinnedPuzzles.ts). A base label dropped in rich mode stays in the base tree.
let refreshed = 0;
const stale = [];
for (const n of all) {
  if (!n.synthetic || !n.sciName?.includes(" & ")) continue;
  const now = partsOf(n.id);
  const was = new Set(n.sciName.split(" & "));
  const same = now.join(" & ") === n.sciName || (now.length === was.size && now.every((x) => was.has(x)));
  if (same && pieces(now) <= MAX_PARTS) continue;
  if (now.length >= MIN_PARTS && pieces(now) <= MAX_PARTS && !now.some((x) => x === n.sciName)) { n.sciName = now.join(" & "); refreshed++; }
  else { stale.push(`${n.sciName} [${n.id}]: now ${now.length} parts, ${pieces(now)} names`); n.sciName = ""; delete n.synthetic; }
}
console.log(`joined labels rebuilt from their current parts: ${refreshed}; dropped, their parts no longer make a label: ${stale.length}`);
for (const x of stale) console.log(`  dropped: ${x}`);

let anon = 0, tooDim = 0, unsafe = 0, unlabelable = 0, nested = 0;
const candidates = [];
for (const n of all) {
  if (isLeaf(n.id) || n.sciName || n.common) continue;
  const k = namedLeaves(n.id).length;
  if (k < MIN_LEAVES || k > MAX_LEAVES) continue;
  anon++;
  if (recog(n.id) < MIN_FAME) { tooDim++; continue; }
  // The whole point: only where naming this node cannot cost a finer group.
  if (hasThemeBelow(n.id)) { unsafe++; continue; }
  const clean = partsOf(n.id);
  if (clean.length < MIN_PARTS || pieces(clean) > MAX_PARTS) { unlabelable++; continue; }
  candidates.push({ id: n.id, label: clean.join(" & "), k });
}

// Only ONE node per nested chain may be named, or the outer swallows the inner. Prefer the
// DEEPEST: finer groups measured better for variety than broader ones, repeatedly.
const depth = (id) => { let d = 0; for (let x = id; x; x = byId.get(x)?.parentId) d++; return d; };
const claimed = new Set();
const applied = [];
for (const c of refreshOnly ? [] : [...candidates].sort((a, b) => depth(b.id) - depth(a.id))) {
  const ls = leavesUnder(c.id);
  if (ls.some((l) => claimed.has(l))) { nested++; continue; }
  for (const l of ls) claimed.add(l);
  byId.get(c.id).sciName = c.label;
  byId.get(c.id).synthetic = true;
  applied.push(c);
}

console.log(`anonymous clades at ${MIN_LEAVES}-${MAX_LEAVES} named species: ${anon}`);
console.log(`  below the fame floor:               ${tooDim}`);
console.log(`  something below is already a group: ${unsafe}`);
console.log(`  no clean ${MIN_PARTS}-${MAX_PARTS} part label:          ${unlabelable}`);
console.log(`  nested inside another candidate:    ${nested}`);
console.log(`  NAMED:                              ${applied.length}`);
console.log(`\n${applied.slice(0, 20).map((c) => `  ${c.label} (${c.k} spp)`).join("\n")}`);

if (dry) console.log("\n--dry: nothing written");
else {
  save();
  console.log(`\npatched ${mode === "base" ? "src/data/taxonomy.json" : "src/data/taxonomyAugment.json"}`);
  fs.writeFileSync("node_modules/.cache/merged-clade-labels.json", JSON.stringify(Object.fromEntries(applied.map((c) => [c.id, c.label]))));
}
