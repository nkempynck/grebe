// The correction layer every tree passes through when it is loaded: the app (loadTaxonomy) and
// the scripts that pin or check puzzles, which must see exactly the tree players get.
//
//   - CLADE_COMMON / SPECIES_COMMON override a baked common name (keyed by the source name).
//   - Birds take their eBird/Clements name (clementsNames.json, written by
//     scripts/pull-clements.mjs). The data files keep the source name, because every build step
//     looks species up by it; the node keeps it as `ottName` for lookups that need it.
import type { TaxonNode } from "../core";
import { CLADE_COMMON } from "./cladeNames";
import { SPECIES_COMMON } from "./speciesCommon";
import clements from "./clementsNames.json";

const CLEMENTS_NAMES: Record<string, string> = (clements as { names: Record<string, string> }).names;

export function correctNodes(nodes: TaxonNode[]): TaxonNode[] {
  return nodes.map((n) => {
    let out = n;
    const fixed = n.rank === "species" ? SPECIES_COMMON[n.sciName] : CLADE_COMMON[n.sciName];
    if (fixed) out = { ...out, common: fixed };
    const renamed = n.rank === "species" ? CLEMENTS_NAMES[n.sciName] : undefined;
    if (renamed) out = { ...out, sciName: renamed, ottName: n.sciName };
    return out;
  });
}
