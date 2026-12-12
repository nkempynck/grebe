// Build the RICH tree (Kinship, Branches) as one tree: Open Tree's synthetic tree over every base
// and augment species, flattened with the same rules as the base (assemble-taxonomy.mjs).
//
// WHY. The augment used to be grafted onto the base: each new genus hung from its first ancestor
// in the base tree, and every synthetic-tree node in between was lost. With one bowerbird in the
// base, five bowerbird genera hung beside it from a 647-species songbird clade, so a spotted
// bowerbird read as no closer to a satin bowerbird than to a wren. Built from the same newick as
// the base, the rich tree keeps those nodes, and the base is exactly its subset: the base parent
// of every base node is its nearest rich ancestor that is also a base node (richTree.test.ts).
//
// THE FILES. taxonomyAugment.json holds the nodes only the rich tree has, plus `reparent`: base
// node id -> its parent in the rich tree, for the base nodes a rich-only node now sits above.
// scripts/rich-tree.mjs and src/data/richTree.ts assemble it. taxonomy.json (the base) changes
// only where birds are regrouped to follow Clements (below), and where species from
// scripts/added-species.json join it: it takes the new parents and any new group it needs, so
// the base stays the rich tree's subset. For an added base species that group is every rich node
// between it and its nearest base ancestor that is named or would hold two base nodes.
//
// IDS ARE KEPT. Pinned boards name augment clades by id, so an augment genus or family that is
// still a clade takes over its node (auggen_Chlamydera, not the synthetic ott107080), and one that
// is not, or is empty, stays as an empty node where its species are, so a served label resolves.
//
// WEAK PLACEMENTS. Open Tree attaches a species with no phylogenetic data from its taxonomy, often
// far up: Baer's pochard at the duck superfamily, away from the other Aythya. An AUGMENT species
// that sits above a clade holding most of its genus, and nothing else, goes into that clade. Birds
// use their eBird/Clements genus, then family (clements-ranks.json); other groups their own genus.
// A species Open Tree places elsewhere on phylogenetic grounds (umbrella thorn, now Vachellia, apart
// from the other "Acacia") is not on that path and stays where Open Tree puts it.
//
// BIRDS FOLLOW CLEMENTS. For birds the eBird/Clements genus, then family, is a group whatever Open
// Tree says, base species included: Open Tree puts the sacred ibis with the roseate spoonbill and
// leaves the greater adjutant loose in the storks. The group's largest part that holds nothing
// else stays where Open Tree has it and takes in the rest; when that part is one species, a new
// node in its place holds them all, and the Clements naming step names it. Other species inside
// the old outline stay where they were, now beside the group. A bird with no Clements entry is
// neutral: it neither splits a group nor joins one.
//
// Species not in the newick keep the genus clade of their relatives, else their old position.
// An added species with no OTT id (a synonym in Open Tree) is placed with its genus.
//   node scripts/build-rich-tree.mjs [--dry]
//   reads: node_modules/.cache/sel-topology.json, src/data/{taxonomy,taxonomyAugment}.json,
//          scripts/{ott-lineages,clements-ranks,added-species}.json
//   writes: src/data/taxonomyAugment.json, and src/data/taxonomy.json when the base changes
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { RANK_ORDER } from "./rich-tree.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => JSON.parse(readFileSync(resolve(ROOT, p), "utf8"));
const topo = read("node_modules/.cache/sel-topology.json");
const baseDoc = read("src/data/taxonomy.json");
const augDoc = read("src/data/taxonomyAugment.json");
const L = read("scripts/ott-lineages.json");
const clements = read("scripts/clements-ranks.json");
const dry = process.argv.includes("--dry");

// ---- newick -> nodes, exactly assemble-taxonomy's rules ----
function parseNewick(s) {
  s = s.trim().replace(/;\s*$/, ""); let i = 0;
  const readLabel = () => { let out = ""; if (s[i] === "'") { i++; while (i < s.length) { if (s[i] === "'") { if (s[i + 1] === "'") { out += "'"; i += 2; continue; } i++; break; } out += s[i++]; } } else { while (i < s.length && !"(),".includes(s[i])) out += s[i++]; } return out.trim(); };
  const node = () => { const n = { children: [] }; if (s[i] === "(") { i++; do { n.children.push(node()); } while (s[i] === "," && ++i); i++; } n.label = readLabel(); return n; };
  return node();
}
function parseLabel(raw) {
  const t = (raw ?? "").trim();
  if (/^mrca/i.test(t)) return { name: null, id: t };
  const m = t.match(/^(.*?)[ _]?ott(\d+)$/);
  if (m) { const name = m[1].replace(/_/g, " ").replace(/\(.*?\)/g, "").trim(); if (!name || /^mrca/i.test(name)) return { name: null, id: `ott${m[2]}` }; return { name, id: `ott${m[2]}` }; }
  const name = t.replace(/_/g, " ").trim();
  return { name: name || null, id: null };
}
function flatten(root, tipIdByOtt) {
  const nodes = new Map([["life", { id: "life", parentId: null }]]);
  const live = new Map();
  const hasLeaf = (n) => { if (live.has(n)) return live.get(n); let r; if (!n.children.length) { const id = parseLabel(n.label).id; r = !!id && tipIdByOtt.has(Number(id.replace(/\D/g, ""))); } else r = n.children.some(hasLeaf); live.set(n, r); return r; };
  const emit = (n, parentId) => {
    const { name, id } = parseLabel(n.label);
    if (!n.children.length) { const sid = tipIdByOtt.get(Number((id ?? "").replace(/\D/g, ""))); if (sid && !nodes.has(sid)) nodes.set(sid, { id: sid, parentId, species: true }); return; }
    const k = n.children.filter(hasLeaf);
    if (name) { const nid = id ?? `clade-${name}`; if (!nodes.has(nid)) nodes.set(nid, { id: nid, parentId, name }); for (const c of k) emit(c, nid); }
    else if (k.length >= 2) { const nid = id ?? n.label; if (!nodes.has(nid)) nodes.set(nid, { id: nid, parentId }); for (const c of k) emit(c, nid); }
    else for (const c of k) emit(c, parentId);
  };
  emit(root, "life");
  for (let p = true; p;) { p = false; const par = new Set([...nodes.values()].map((n) => n.parentId).filter(Boolean)); for (const [id, n] of nodes) if (n.parentId !== null && !n.species && !par.has(id)) { nodes.delete(id); p = true; } }
  return nodes;
}

// ---- the old rich tree: where species and legacy clades were ----
// Nodes a previous run made to regroup birds are not in the newick: they are made again below.
const GATHER = "clements-";
let base = baseDoc.nodes.filter((n) => !n.id.startsWith(GATHER));
let baseById = new Map(base.map((n) => [n.id, n]));
const oldAug = augDoc.nodes;
const oldReparent = augDoc.reparent ?? {};
// The whole base file, regrouping nodes included: the old tree is only read, for where things were.
const oldNodes = [...baseDoc.nodes.map((n) => (oldReparent[n.id] ? { ...n, parentId: oldReparent[n.id] } : n)), ...oldAug];
const old = new Map(oldNodes.map((n) => [n.id, n]));
const oldKids = new Map();
for (const n of oldNodes) if (n.parentId) (oldKids.get(n.parentId) ?? oldKids.set(n.parentId, []).get(n.parentId)).push(n.id);
const oldSpeciesUnder = (id) => (old.get(id)?.rank === "species" ? [id] : (oldKids.get(id) ?? []).flatMap(oldSpeciesUnder));
const oldAncestors = (id) => { const o = []; for (let c = old.get(id)?.parentId; c; c = old.get(c)?.parentId) o.push(c); return o; };

// ---- 1. topology ----
// Hand-reviewed additions (scripts/added-species.json, written in by add-species.mjs). An added
// base species Open Tree cannot place is placed with its genus, as an augment species is.
const added = read("scripts/added-species.json").species;
const unplacedAdded = new Set(added.filter((s) => s.tree === "base" && s.ott == null).map((s) => s.gbif));
const tips = new Map();
for (const s of base.filter((n) => n.rank === "species")) {
  if (unplacedAdded.has(s.id)) continue;
  const o = topo.ottByName[s.sciName];
  if (o == null || tips.has(o)) throw new Error(`base species ${s.sciName} not placeable in the newick; the base and the newick disagree`);
  tips.set(o, s.id);
}
for (const s of oldAug.filter((n) => n.rank === "species")) {
  const o = topo.ottByName[s.sciName];
  if (o != null && !tips.has(o)) tips.set(o, s.id);
}
const R = flatten(parseNewick(topo.newick), tips);
// No Open Tree id, an id another species took, or an id the newick does not hold.
const fallback = [...oldAug.filter((n) => n.rank === "species" && !R.has(n.id)), ...base.filter((n) => unplacedAdded.has(n.id))];
for (const b of base) if (!R.has(b.id) && !unplacedAdded.has(b.id)) throw new Error(`base node ${b.id} (${b.sciName}) missing from the rich topology`);

// mutable indexes over R
let kids, leafCache;
const reindex = () => { kids = new Map(); for (const n of R.values()) if (n.parentId) (kids.get(n.parentId) ?? kids.set(n.parentId, []).get(n.parentId)).push(n.id); leafCache = new Map(); };
const leaves = (id) => { if (leafCache.has(id)) return leafCache.get(id); const n = R.get(id); const out = n.species ? [id] : (kids.get(id) ?? []).flatMap(leaves); leafCache.set(id, out); return out; };
const ancestors = (id) => { const o = []; for (let c = R.get(id)?.parentId; c; c = R.get(c)?.parentId) o.push(c); return o; };
const mrca = (ids) => { const chains = ids.map((i) => [i, ...ancestors(i)]); return chains[0].find((a) => chains.every((c) => c.includes(a))); };
reindex();

// ---- 2. species not in the newick: with their genus, else where they were ----
const KINGDOMS = new Set(["Metazoa", "Chloroplastida", "Fungi"]);
const kingdomOf = (id, get) => { for (let c = id; c; c = get(c)?.parentId) { const s = get(c)?.sciName; if (KINGDOMS.has(s)) return s; } return ""; };
const isBirdOld = (id) => { for (let c = id; c; c = old.get(c)?.parentId) if (old.get(c)?.sciName === "Aves" && old.get(c)?.rank !== "species") return true; return false; };
const sciOf = (id) => old.get(id)?.sciName ?? "";
const clementsOf = (sci) => { const idx = clements.species[sci]; return idx ? { family: clements.taxa[idx[1]][1], genus: clements.taxa[idx[2]][1] } : null; };
const genusKey = (id) => {
  const sci = sciOf(id); const k = kingdomOf(id, (x) => old.get(x));
  return `${k}|${(isBirdOld(id) && clementsOf(sci)?.genus) || sci.split(" ")[0]}`;
};
// The smallest node holding only species of this group that holds most of it, or null.
const coreOf = (ids) => {
  const set = new Set(ids); let best = null, bestN = 0;
  for (const s of ids) for (const a of ancestors(s)) {
    const l = leaves(a);
    if (!l.every((x) => set.has(x))) break;
    if (l.length > bestN) { best = a; bestN = l.length; }
  }
  return bestN >= 2 && bestN * 2 > ids.length ? best : null;
};
let placedFallback = 0, placedOld = 0;
// Mates are the species Open Tree places, never another fallback, so file order cannot matter.
const placed = [...R.values()].filter((n) => n.species).map((n) => n.id);
for (const s of fallback) {
  const key = genusKey(s.id);
  const mates = placed.filter((id) => genusKey(id) === key);
  let home = mates.length >= 2 ? coreOf(mates) : mates.length === 1 ? R.get(mates[0]).parentId : null;
  if (home) placedFallback++;
  else { home = [s.parentId, ...oldAncestors(s.id)].find((a) => R.has(a)); placedOld++; }
  R.set(s.id, { id: s.id, parentId: home, species: true });
}
reindex();

// ---- 3. weak placements ----
const isAugSpecies = (id) => !baseById.has(id) && R.get(id)?.species;
function repair(keyOf, label) {
  const groups = new Map();
  for (const n of R.values()) if (n.species) { const k = keyOf(n.id); if (k) (groups.get(k) ?? groups.set(k, []).get(k)).push(n.id); }
  let moved = 0;
  for (const ids of groups.values()) {
    if (ids.length < 3) continue;
    const core = coreOf(ids);
    if (!core) continue;
    const set = new Set(ids);
    for (const s of ids) {
      const inCore = new Set(leaves(core));
      if (inCore.has(s) || !isAugSpecies(s)) continue;
      // The outlier's own subtree: Open Tree hangs the golden bowerbird in its one-species genus
      // node, and that node from the songbird clade. Climb while the parent holds only members
      // of this group outside the core.
      let x = s;
      for (let p = R.get(x).parentId; p && leaves(p).every((l) => set.has(l) && !inCore.has(l)); p = R.get(p).parentId) x = p;
      if (!ancestors(core).includes(R.get(x).parentId)) continue; // placed elsewhere on phylogenetic grounds
      if (!leaves(x).every(isAugSpecies)) continue; // base species stay where the base has them
      R.get(x).parentId = core; moved += leaves(x).length;
      reindex();
    }
  }
  console.log(`  weak placements moved into their ${label}: ${moved}`);
  return moved;
}
repair(genusKey, "genus clade");
repair((id) => (isBirdOld(id) && clementsOf(sciOf(id))?.family ? `family|${clementsOf(sciOf(id)).family}` : null), "Clements family clade (birds)");

// ---- 3b. birds follow Clements (see the header) ----
const gathered = new Set();
function gather(level) {
  const groups = new Map();
  for (const n of R.values()) {
    if (!n.species || !isBirdOld(n.id)) continue;
    const k = clementsOf(sciOf(n.id))?.[level];
    if (k) (groups.get(k) ?? groups.set(k, []).get(k)).push(n.id);
  }
  const neutral = (id) => isBirdOld(id) && !clementsOf(sciOf(id));
  let moved = 0, made = 0, split = 0;
  for (const [name, ids] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (ids.length < 2) continue;
    const set = new Set(ids);
    const ok = (l) => set.has(l) || neutral(l);
    const m = mrca(ids);
    if (leaves(m).every(ok)) continue;
    split++;
    // Each member's largest subtree below the MRCA that holds only this group.
    const tops = new Set();
    for (const s of ids) {
      let x = s;
      for (let p = R.get(x).parentId; p && p !== m && leaves(p).every(ok); p = R.get(p).parentId) x = p;
      tops.add(x);
    }
    const parts = [...tops].sort((a, b) => leaves(b).length - leaves(a).length || (a < b ? -1 : 1));
    let core = parts[0];
    if (R.get(core).species) {
      const id = `${GATHER}${level}-${name}`;
      R.set(id, { id, parentId: R.get(core).parentId });
      R.get(core).parentId = id; core = id; gathered.add(id); made++;
    }
    for (const x of parts.slice(1)) { R.get(x).parentId = core; moved += leaves(x).filter((l) => set.has(l)).length; }
    reindex();
  }
  console.log(`  birds regrouped to their Clements ${level}: ${split} groups, ${moved} species moved, ${made} new nodes`);
}
gather("genus");
gather("family");

// Collapse rich-only unnamed nodes left with one child; drop childless rich-only clades.
for (let changed = true; changed;) {
  changed = false; reindex();
  for (const n of [...R.values()]) {
    if (n.species || baseById.has(n.id) || n.name || n.id === "life") continue;
    const k = kids.get(n.id) ?? [];
    if (k.length === 0) { R.delete(n.id); changed = true; }
    else if (k.length === 1) { R.get(k[0]).parentId = n.parentId; R.delete(n.id); changed = true; }
  }
}
reindex();

// ---- 4. legacy augment clade ids ----
const claimed = new Set();
const legacy = oldAug.filter((n) => n.rank !== "species");
let renamed = 0, keptEmpty = 0, same = 0, sameName = 0;
const empties = [];
for (const Lg of legacy.sort((a, b) => oldSpeciesUnder(a.id).length - oldSpeciesUnder(b.id).length)) {
  if (R.has(Lg.id)) { same++; continue; } // the synthetic tree has this very node
  const S = oldSpeciesUnder(Lg.id).filter((s) => R.has(s));
  if (S.length) {
    let m = mrca(S);
    // A genus of one: its species is the MRCA. Take the parent only if it holds nothing else,
    // otherwise put the genus back as the single-child node it was.
    if (R.get(m).species) {
      const p = R.get(m).parentId;
      if (leaves(p).length === 1 && !baseById.has(p) && !claimed.has(p)) m = p;
      else {
        R.set(Lg.id, { id: Lg.id, parentId: p, legacy: true }); R.get(m).parentId = Lg.id;
        claimed.add(Lg.id); renamed++; reindex();
        continue;
      }
    }
    const exact = leaves(m).length === S.length;
    // Within the single-child chain holding exactly S, a node Open Tree already gives this
    // name (Chlamydera above the unnamed node of its two species) is the one to take over, or
    // the name would appear twice.
    for (let c = R.get(m).parentId; exact && c && leaves(c).length === S.length; c = R.get(c).parentId)
      if (R.get(c).name === Lg.sciName && !baseById.has(c) && !claimed.has(c)) { m = c; break; }
    // A regrouping node is no legacy clade's to take: the base may need it under its own id.
    const free = (id) => !baseById.has(id) && !gathered.has(id) && !claimed.has(id) && id !== "life" && !R.get(id).species;
    // Not a clade of its own: Open Tree's node of the same name, if it holds some of these
    // species (the Amazona node, which also holds the base tree's Amazona), stands for it.
    if (!(exact && free(m))) {
      const set = new Set(S);
      const named = [...R.values()].filter((n) => n.name === Lg.sciName && free(n.id))
        .map((n) => ({ id: n.id, hit: leaves(n.id).filter((x) => set.has(x)).length, size: leaves(n.id).length }))
        .filter((c) => c.hit > 0).sort((a, b) => b.hit - a.hit || a.size - b.size);
      if (named.length) { m = named[0].id; sameName++; }
      else { empties.push({ L: Lg, parentId: m }); continue; }
    }
    const node = R.get(m);
    R.delete(m); node.id = Lg.id; node.legacy = true; R.set(Lg.id, node);
    for (const c of kids.get(m) ?? []) R.get(c).parentId = Lg.id;
    claimed.add(Lg.id); renamed++; reindex();
  } else {
    empties.push({ L: Lg, parentId: [Lg.parentId, ...oldAncestors(Lg.id)].find((a) => R.has(a)) ?? "life" });
  }
}
// An unnamed one is dropped: it has no label to keep resolving, and a stored puzzle names its groups.
let droppedUnnamed = 0;
for (const { L: Lg, parentId } of empties) {
  if (!Lg.sciName && !Lg.common) { droppedUnnamed++; continue; }
  R.set(Lg.id, { id: Lg.id, parentId, empty: true, legacy: true }); keptEmpty++;
}
reindex();

// ---- 4b. names on the new synthetic nodes ----
const rankOfOtt = (id, name) => {
  const t = /^ott(\d+)$/.exec(id); const tx = t && L.taxa[t[1]];
  const r = tx && tx[0] === name ? String(tx[1]).toLowerCase() : null;
  return r && r !== "species" && !/^no /.test(r) ? r : "clade";
};
// One name, one node: a new node loses a name a base or legacy node already carries (Open
// Tree's two-species Leuciscus inside the augment's three-species one). Within a kingdom: the
// accentor Prunella and the selfheal Prunella are two genera.
const oldNames = new Map();
for (const n of oldNodes) if (n.rank !== "species" && n.sciName) {
  const k = `${kingdomOf(n.id, (x) => old.get(x))}|${n.sciName}`;
  (oldNames.get(k) ?? oldNames.set(k, new Set()).get(k)).add(n.id);
}
// An empty legacy node is no group and in no game's tree, so its name blocks nothing.
const nameTaken = (n) => [...(oldNames.get(`${kingdomOf(n.id, richGet)}|${n.name}`) ?? [])].some((id) => id !== n.id && !R.get(id)?.empty);
const richGet = (x) => (R.has(x) ? { sciName: old.get(x)?.sciName || R.get(x).name, parentId: R.get(x).parentId } : undefined);
const isNew = (n) => !n.species && !baseById.has(n.id) && !n.legacy && n.id !== "life";
let unnamedDup = 0, unnamedGenus = 0;
for (const n of R.values()) if (isNew(n) && n.name && nameTaken(n)) { delete n.name; unnamedDup++; }
// A genus node keeps its name only if at least half its species carry it, by their own name
// or, for birds, their eBird/Clements genus. Open Tree keeps genera the species' names have
// left (Oroaetus around Spizaetus isidori, Bubulcus around Ardea ibis).
const genusWords = (id) => { const sci = sciOf(id); const w = new Set([sci.split(" ")[0]]); const c = clementsOf(sci)?.genus; if (c) w.add(c); return w; };
for (const n of R.values()) {
  if (!isNew(n) || !n.name || rankOfOtt(n.id, n.name) !== "genus") continue;
  const l = leaves(n.id);
  if (l.filter((x) => genusWords(x).has(n.name)).length * 2 < l.length) { delete n.name; unnamedGenus++; }
}
console.log(`  new synthetic names dropped: ${unnamedDup} already on another node, ${unnamedGenus} genera their species are not in`);
for (let changed = true; changed;) {
  changed = false; reindex();
  for (const n of [...R.values()]) {
    if (!isNew(n) || n.name) continue;
    const k = kids.get(n.id) ?? [];
    if (k.length === 1) { R.get(k[0]).parentId = n.parentId; R.delete(n.id); changed = true; }
  }
}
reindex();

// ---- 4c. the base follows ----
// A regrouping node joins the base when the base would see two or more nodes under it (innermost
// first, so one inside another counts as a base node). Every base node then takes its nearest base
// ancestor in the rich tree as its parent: unchanged everywhere the birds were not regrouped.
const baseKidsUnder = (id) => (kids.get(id) ?? []).flatMap((c) => (baseById.has(c) ? [c] : baseKidsUnder(c)));
const depthR = (id) => ancestors(id).length;
for (const id of [...gathered].sort((a, b) => depthR(b) - depthR(a) || (a < b ? -1 : 1))) {
  if (!R.has(id) || baseKidsUnder(id).length < 2) continue;
  const prev = baseDoc.nodes.find((n) => n.id === id);
  baseById.set(id, prev ? { ...prev } : { id, sciName: "", rank: "clade", parentId: null });
}
// An added base species brings the groups the base would have had for it, by assemble's rule:
// between it and its nearest base ancestor, every named node, and every node that now holds two
// or more base nodes. Innermost first, so a node just taken counts for the ones above it. Ids,
// names and ranks come from the synthetic tree, or from the augment when the node was a rich-only
// group already.
const addedBase = added.filter((s) => s.tree === "base" && R.has(s.gbif)).map((s) => s.gbif);
const between = new Set();
for (const id of addedBase) for (const a of ancestors(id)) { if (baseById.has(a)) break; between.add(a); }
let addedGroups = 0;
for (const id of [...between].sort((a, b) => depthR(b) - depthR(a) || (a < b ? -1 : 1))) {
  const name = R.get(id).name || old.get(id)?.sciName;
  if (!name && baseKidsUnder(id).length < 2) continue;
  const prev = baseDoc.nodes.find((n) => n.id === id) ?? oldAug.find((n) => n.id === id);
  baseById.set(id, prev ? { ...prev } : { id, sciName: name ?? "", rank: name ? rankOfOtt(id, name) : "clade", parentId: null });
  addedGroups++;
}
const newBaseParent = (id) => ancestors(id).find((a) => baseById.has(a)) ?? null;
const nextBase = [];
for (const n of baseDoc.nodes) {
  const b = baseById.get(n.id);
  if (!b) continue; // a regrouping node from a previous run the base no longer needs
  nextBase.push(n.parentId ? { ...b, parentId: newBaseParent(n.id) } : b);
}
const inFile = new Set(baseDoc.nodes.map((n) => n.id));
for (const id of [...baseById.keys()].filter((id) => !inFile.has(id)).sort())
  nextBase.push({ ...baseById.get(id), parentId: newBaseParent(id) });
const baseChanged = JSON.stringify(nextBase) !== JSON.stringify(baseDoc.nodes);
const baseMoved = nextBase.filter((n) => { const o = baseDoc.nodes.find((x) => x.id === n.id); return !o || o.parentId !== n.parentId; }).length;
base = nextBase;
baseById = new Map(base.map((n) => [n.id, n]));
console.log(`  base nodes with a new parent or new to the base: ${baseMoved} (${addedGroups} groups for added species)`);

// ---- 5. fields ----
const oldAugById = new Map(oldAug.map((n) => [n.id, n]));
const outNodes = [], reparent = {};
let newClades = 0;
for (const n of R.values()) {
  if (baseById.has(n.id)) { if (baseById.get(n.id).parentId !== n.parentId) reparent[n.id] = n.parentId; continue; }
  const prev = oldAugById.get(n.id);
  if (prev) { outNodes.push({ ...prev, parentId: n.parentId }); continue; }
  newClades++;
  outNodes.push({ id: n.id, sciName: n.name ?? "", rank: n.name ? rankOfOtt(n.id, n.name) : "clade", parentId: n.parentId, fresh: true });
}
// A new node's Open Tree rank stands only below its nearest ranked ancestor: Open Tree nests
// the subfamily Batagurinae inside the subfamily Geoemydinae, and a rank equal to or above the
// one over it would misread every separation measured through it. Top-down, so an ancestor
// demoted here is already "clade" when its descendants are read.
const richById = new Map([...base.map((n) => [n.id, { ...n, parentId: R.get(n.id).parentId }]), ...outNodes.map((n) => [n.id, n])]);
const rankPos = (n) => { const i = RANK_ORDER.indexOf(n?.sepRank ?? n?.rank); return i < 0 ? null : i; };
const depthOf = (id) => { let d = 0; for (let c = id; c; c = richById.get(c)?.parentId) d++; return d; };
let demoted = 0;
for (const n of outNodes.filter((x) => x.fresh && rankPos(x) !== null).sort((x, y) => depthOf(x.id) - depthOf(y.id))) {
  let above = null;
  for (let c = n.parentId; c && above === null; c = richById.get(c)?.parentId) above = rankPos(richById.get(c));
  if (above !== null && above >= rankPos(n)) { n.rank = "clade"; demoted++; }
}
for (const n of outNodes) delete n.fresh;

// ---- 6. the subset invariant ----
for (const b of base) {
  if (!b.parentId) continue;
  const nearest = ancestors(b.id).find((a) => baseById.has(a));
  if (nearest !== b.parentId) throw new Error(`subset broken at ${b.id} (${b.sciName}): base parent ${b.parentId}, nearest base ancestor in rich ${nearest}`);
}

const species = [...R.values()].filter((n) => n.species).length;
console.log(`✓ rich tree: ${R.size} nodes, ${species} species (${base.filter((n) => n.rank === "species").length} base)`);
console.log(`  ${fallback.length} augment species not in the newick: ${placedFallback} placed with their genus, ${placedOld} where they were`);
console.log(`  legacy augment clades: ${same} are synthetic nodes, ${renamed} took over their clade (${sameName} the same-named Open Tree node), ${keptEmpty} kept as empty nodes, ${droppedUnnamed} unnamed ones dropped`);
console.log(`  new synthetic clades: ${newClades} (${demoted} ranks under an equal or lower rank set to clade); base nodes with a rich-only parent: ${Object.keys(reparent).length}`);
if (!dry) {
  // Sorted by id, so a rerun writes the same bytes.
  const byKey = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  outNodes.sort((x, y) => byKey(x.id, y.id));
  const rpSorted = Object.fromEntries(Object.entries(reparent).sort(([x], [y]) => byKey(x, y)));
  writeFileSync(resolve(ROOT, "src/data/taxonomyAugment.json"), JSON.stringify({ nodes: outNodes, reparent: rpSorted }));
  console.log("  wrote src/data/taxonomyAugment.json");
  if (baseChanged) {
    writeFileSync(resolve(ROOT, "src/data/taxonomy.json"), JSON.stringify({ ...baseDoc, nodes: base }));
    console.log("  wrote src/data/taxonomy.json");
  }
}
