// Write the hand-reviewed additions (scripts/added-species.json) into the tree files, before
// build-rich-tree.mjs places them. `tree: "base"` species go into taxonomy.json (every game),
// `tree: "rich"` ones into taxonomyAugment.json (Kinship and Branches).
//
// WHERE THEY GO. Only provisionally here: under the nearest node of the synthetic tree that the
// files already hold, so the bird and kingdom tests of the next step read them right. A species
// Open Tree cannot place (no `ott`) goes beside a congener. build-rich-tree.mjs then places every
// species from the synthetic tree, and gives the base the groups a new base species needs.
//
// NAMES. The species' common name follows build-names.mjs: the Wikipedia article title when it
// differs from the Latin name and is not itself a binomial, else the first clean Wikidata P1843
// name stored in the list. Clements names for birds are applied at load time (corrections.ts).
//
// Idempotent: a species already in either file is left alone.
//   node scripts/add-species.mjs
//   reads: scripts/added-species.json, node_modules/.cache/{sel-topology,sel-pool}.json
//   writes: src/data/taxonomy.json, src/data/taxonomyAugment.json
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { cleanCommon } from "./clean-common.mjs";
import { latinBinomialTest } from "./latin-name.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => JSON.parse(readFileSync(resolve(ROOT, p), "utf8"));
const added = read("scripts/added-species.json").species;
const baseDoc = read("src/data/taxonomy.json");
const augDoc = read("src/data/taxonomyAugment.json");
const topo = read("node_modules/.cache/sel-topology.json");
const pool = read("node_modules/.cache/sel-pool.json");
const isLatinName = latinBinomialTest([...(Array.isArray(pool) ? pool : Object.values(pool)), ...added.map((s) => ({ sci: s.sci, genus: s.sci.split(" ")[0] }))]);

// Synthetic-tree parent of every node id, from the newick (labels as in build-rich-tree.mjs).
const idOf = (raw) => { const t = (raw ?? "").trim(); if (/^mrca/i.test(t)) return t; const m = t.match(/ott(\d+)$/); return m ? `ott${m[1]}` : null; };
const parentOf = new Map();
{
  const s = topo.newick.trim().replace(/;\s*$/, ""); let i = 0; const stack = [[]];
  const readLabel = () => { let out = ""; if (s[i] === "'") { i++; while (i < s.length) { if (s[i] === "'") { if (s[i + 1] === "'") { out += "'"; i += 2; continue; } i++; break; } out += s[i++]; } } else { while (i < s.length && !"(),".includes(s[i])) out += s[i++]; } return out; };
  // Iterative parse: each closed group's label is the parent of the ids collected inside it.
  while (i < s.length) {
    const c = s[i];
    if (c === "(") { stack.push([]); i++; }
    else if (c === ",") i++;
    else if (c === ")") { i++; const kids = stack.pop(); const id = idOf(readLabel()); for (const k of kids) if (id) parentOf.set(k, id); stack[stack.length - 1].push(id ?? `anon${i}`); for (const k of kids) if (!id) parentOf.set(k, `anon${i}`); }
    else { const id = idOf(readLabel()); stack[stack.length - 1].push(id ?? `anon${i}`); }
  }
}
// Unlabelled newick nodes were given placeholder ids; walking up skips past them.
const holder = (ott, has) => { for (let c = parentOf.get(`ott${ott}`); c; c = parentOf.get(c)) if (has(c)) return c; return "life"; };

const baseIds = new Set(baseDoc.nodes.map((n) => n.id));
const allIds = new Set([...baseIds, ...augDoc.nodes.map((n) => n.id)]);
const allSci = new Set([...baseDoc.nodes, ...augDoc.nodes].filter((n) => n.rank === "species").map((n) => n.sciName));

const commonOf = (s) => {
  const t = s.article;
  if (t && t.toLowerCase() !== s.sci.toLowerCase() && !isLatinName(t)) return t;
  // One P1843 value can hold several names ("amphioxus, lancelet").
  return (s.names ?? []).flatMap((x) => x.split(/,\s*/)).map(cleanCommon).find((c) => c && c.toLowerCase() !== s.sci.toLowerCase() && !isLatinName(c)) ?? null;
};

let nBase = 0, nRich = 0, skipped = 0;
const pending = [];
for (const s of added) {
  const id = s.tree === "base" ? s.gbif : `aug${s.gbif}`;
  if (allIds.has(id) || allSci.has(s.sci)) { skipped++; continue; }
  const has = s.tree === "base" ? (x) => baseIds.has(x) : (x) => allIds.has(x);
  const node = { id, sciName: s.sci, rank: "species", parentId: s.ott != null ? holder(s.ott, has) : null, views: s.views };
  const common = commonOf(s);
  if (common) node.common = common;
  pending.push({ s, node });
}
// No Open Tree place: beside a congener (in the same file, or already added).
const all = () => [...baseDoc.nodes, ...augDoc.nodes, ...pending.map((p) => p.node)];
for (const { s, node } of pending) {
  if (node.parentId) continue;
  const mate = all().find((n) => n.rank === "species" && n.id !== node.id && n.parentId && n.sciName.split(" ")[0] === s.sci.split(" ")[0]);
  if (!mate) throw new Error(`${s.sci}: no Open Tree id and no congener to stand beside`);
  node.parentId = mate.parentId;
}
for (const { s, node } of pending) {
  if (s.tree === "base") { baseDoc.nodes.push(node); nBase++; } else { augDoc.nodes.push(node); nRich++; }
}
if (pending.length) {
  writeFileSync(resolve(ROOT, "src/data/taxonomy.json"), JSON.stringify(baseDoc));
  writeFileSync(resolve(ROOT, "src/data/taxonomyAugment.json"), JSON.stringify(augDoc));
}
console.log(`✓ added species: ${nBase} to the base, ${nRich} to the rich tree, ${skipped} already present`);
