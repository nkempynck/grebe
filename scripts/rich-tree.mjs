// The two trees for build scripts. The base (Lineage, Mosaic) is taxonomy.json. The rich tree
// (Kinship, Branches) is the base plus taxonomyAugment.json, which holds the nodes only the rich
// tree has, `reparent` (base node -> its rich parent, from build-rich-tree.mjs) and `override`
// (fields a base node carries in the rich tree only). src/data/richTree.ts assembles the same
// for the app and the tests.
//
// EACH TREE IS NAMED BY ITS OWN SPECIES. A naming step's rule is exact membership, and the two
// trees hold different species: Vulpini is exactly the base tree's foxes, while in the rich tree
// Open Tree places the Tibetan fox outside that node. So the naming steps run once per tree:
//
//   loadRich({ mode: "base" })  the base nodes under their base parents; save() writes
//                               taxonomy.json only.
//   loadRich()                  the rich tree. save() never writes taxonomy.json: whatever a
//                               step changed on a base node goes into the augment's `override`.
//
// `meta` is the document a step stamps its provenance on: the base file or the augment.
//
// A rich-mode step must not clear a name the base file gave a node (isBaseName() tells): the
// name is true for every species under the node, and a served Kinship label must not vanish.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const TAX = resolve(ROOT, "src/data/taxonomy.json");
export const AUG = resolve(ROOT, "src/data/taxonomyAugment.json");
// Same order as check-taxonomy-ranks.mjs, which verifies the result.
export const RANK_ORDER = [
  "domain", "kingdom", "subkingdom", "superphylum", "phylum", "subphylum", "infraphylum",
  "superclass", "class", "subclass", "infraclass", "subterclass", "cohort", "subcohort",
  "magnorder", "superorder", "order", "suborder", "infraorder", "parvorder",
  "superfamily", "family", "subfamily", "tribe", "subtribe",
  "genus", "subgenus", "species group", "species subgroup", "species", "subspecies",
];

const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

export function loadRich({ mode = "rich" } = {}) {
  const base = JSON.parse(readFileSync(TAX, "utf8"));
  const aug = JSON.parse(readFileSync(AUG, "utf8"));
  if (mode === "base") {
    return { base, aug, all: base.nodes, mode, meta: base, isBaseName: () => false, save: () => writeFileSync(TAX, JSON.stringify(base)) };
  }
  if (mode !== "rich") throw new Error(`loadRich: unknown mode ${mode}`);

  // Base nodes are loaded as copies carrying their rich parent and override, so a step edits
  // them freely and the base file's own values stay to hand.
  const rp = aug.reparent ?? {};
  const ov = aug.override ?? {};
  const own = new Map(base.nodes.map((n) => [n.id, n]));
  const richBase = base.nodes.map((n) => {
    const c = { ...n };
    for (const [k, v] of Object.entries(ov[n.id] ?? {})) { if (v === null) delete c[k]; else c[k] = v; }
    if (rp[n.id]) c.parentId = rp[n.id];
    return c;
  });
  const all = [...richBase, ...aug.nodes];
  // True while a base node still carries the name the base file gives it.
  const isBaseName = (n) => { const o = own.get(n.id); return !!o && !!(o.common || o.sciName) && o.sciName === n.sciName && o.common === n.common; };
  const save = () => {
    const override = {};
    for (const c of richBase) {
      const o = own.get(c.id);
      const diff = {};
      for (const k of new Set([...Object.keys(o), ...Object.keys(c)])) {
        if (k === "parentId") continue;
        if (JSON.stringify(o[k]) !== JSON.stringify(c[k])) diff[k] = c[k] === undefined ? null : c[k];
      }
      if (Object.keys(diff).length) override[c.id] = sortKeys(diff);
    }
    if (Object.keys(override).length) aug.override = sortKeys(override);
    else delete aug.override;
    writeFileSync(AUG, JSON.stringify(aug));
  };
  return { base, aug, all, mode, meta: aug, isBaseName, save };
}

/** `--base` on the command line selects the base tree (see the header). */
export const modeFromArgs = () => (process.argv.includes("--base") ? "base" : "rich");
