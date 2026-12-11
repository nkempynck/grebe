import { describe, it, expect } from "vitest";
import taxonomy from "./taxonomy.json";
import augment from "./taxonomyAugment.json";
import { richNodes, type AugmentDoc } from "./richTree";
import mdd from "../../scripts/mdd-ranks.json";
import col from "../../scripts/col-ranks.json";
import clements from "../../scripts/clements-ranks.json";
import type { TaxonNode } from "../core";

// Every name patch-mdd-names, patch-clements-names and patch-col-names gave must still hold on
// the shipped trees. Each tree is named by its own species (scripts/rich-tree.mjs):
//   - on the base tree every name is EXACT: the species under the node are exactly our species
//     classified in that taxon;
//   - on the rich tree a name the rich tree gave is exact too, and a base name it keeps is at
//     least TRUE: nothing under the node is classified outside the taxon.
// A rebuild that moves a species in or out would make a name a claim the data no longer supports.
type Snapshot = { ranks: string[]; taxa: Record<string, [string, string]>; species: Record<string, number[]> };
type Field = "mddTaxon" | "colTaxon" | "clementsTaxon";
const baseNodes = (taxonomy as { nodes: TaxonNode[] }).nodes;
const richTree = richNodes(baseNodes, augment as AugmentDoc<TaxonNode>);
const baseById = new Map(baseNodes.map((n) => [n.id, n]));

function tree(nodes: TaxonNode[]) {
  const kids = new Map<string, string[]>();
  for (const n of nodes) if (n.parentId) (kids.get(n.parentId) ?? kids.set(n.parentId, []).get(n.parentId)!).push(n.id);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const under = (id: string): string[] => (byId.get(id)?.rank === "species" ? [id] : (kids.get(id) ?? []).flatMap(under));
  const within = (name: string) => (n: TaxonNode) => {
    for (let c: TaxonNode | undefined = n; c; c = c.parentId ? byId.get(c.parentId) : undefined)
      if (c.sciName === name && c.rank !== "species") return true;
    return false;
  };
  return { nodes, byId, under, isMammal: within("Mammalia"), isBird: within("Aves") };
}

function wrongNames(t: ReturnType<typeof tree>, list: Snapshot, field: Field, inScope: (n: TaxonNode) => boolean, rich: boolean) {
  const genusOf = new Map<string, number[]>();
  for (const idx of Object.values(list.species)) {
    const g = idx[list.ranks.indexOf("genus")];
    if (g >= 0 && !genusOf.has(list.taxa[g][1])) genusOf.set(list.taxa[g][1], idx);
  }
  const taxonOf = (label: string) => label.replace(/ \(.*\)$/, "");
  const has = (idx: number[] | undefined, label: string) => (idx ?? []).some((x) => x >= 0 && list.taxa[x].join(" ") === taxonOf(label));
  const inTaxon = (sci: string, label: string) => has(list.species[sci] ?? genusOf.get(sci.split(" ")[0]), label);
  const named = t.nodes.filter((n) => n[field]);
  const species = t.nodes.filter((n) => n.rank === "species" && inScope(n));
  const wrong: string[] = [];
  for (const n of named) {
    const inside = t.under(n.id);
    const b = baseById.get(n.id);
    if (rich && b && b[field] === n[field] && b.sciName === n.sciName) {
      const out = inside.filter((id) => { const sci = t.byId.get(id)!.sciName; return list.species[sci] && !has(list.species[sci], n[field]!); });
      if (out.length) wrong.push(`${n.sciName} (holds ${out.length} species outside it)`);
    } else {
      const set = new Set(inside);
      const members = species.filter((s) => inTaxon(s.sciName, n[field]!)).map((s) => s.id);
      if (members.length !== set.size || !members.every((m) => set.has(m))) wrong.push(n.sciName);
    }
    if (!taxonOf(n[field]!).endsWith(` ${n.sciName}`)) wrong.push(`${n.sciName} (name differs from source)`);
  }
  return { count: named.length, wrong };
}

const sources: [string, Snapshot, Field, (t: ReturnType<typeof tree>) => (n: TaxonNode) => boolean][] = [
  ["MDD", mdd as unknown as Snapshot, "mddTaxon", (t) => t.isMammal],
  ["eBird/Clements", clements as unknown as Snapshot, "clementsTaxon", (t) => t.isBird],
  ["Catalogue of Life", col as unknown as Snapshot, "colTaxon", (t) => (n) => !t.isMammal(n)],
];

describe("checklist clade names", () => {
  for (const [label, rich] of [["base", false], ["rich", true]] as const) {
    const t = tree(rich ? richTree : baseNodes);
    for (const [name, list, field, scope] of sources) {
      it(`${name} names hold on the ${label} tree`, () => {
        const r = wrongNames(t, list, field, scope(t), rich);
        if (field !== "clementsTaxon" || rich) expect(r.count).toBeGreaterThan(0);
        expect(r.wrong).toEqual([]);
      });
    }
  }
});
