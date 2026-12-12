import { describe, it, expect } from "vitest";
import taxonomy from "./taxonomy.json";
import augment from "./taxonomyAugment.json";
import { richNodes, type AugmentDoc } from "./richTree";
import lineages from "../../scripts/ott-lineages.json";
import clements from "../../scripts/clements-ranks.json";
import type { TaxonNode } from "../core";

// Every name patch-ott-names gave must still hold on the shipped trees. Each tree is named by its
// own species (scripts/rich-tree.mjs): on the base tree every name is EXACT, the species under the
// node being exactly our species classified in that Open Tree taxon; on the rich tree a name the
// rich tree gave is exact too, and a base name it keeps is at least TRUE, holding no species Open
// Tree classifies outside it. A rebuild that moves a species in or out would make a name a claim
// the data no longer supports; this catches it.
const L = lineages as unknown as { species: Record<string, number>; taxa: Record<string, [string, string, number | null]> };
// As in patch-ott-names: a bird OTT files in another family than eBird/Clements does not count
// for (or against) that OTT family.
const C = clements as unknown as { species: Record<string, number[]>; taxa: [string, string][] };
const clementsFamily = (sci: string) => { const i = C.species[sci]; return i ? C.taxa[i[1]][1] : null; };
const baseNodes = (taxonomy as { nodes: TaxonNode[] }).nodes;
const baseById = new Map(baseNodes.map((n) => [n.id, n]));

function wrongNames(nodes: TaxonNode[], rich: boolean) {
  const kids = new Map<string, string[]>();
  for (const n of nodes) if (n.parentId) (kids.get(n.parentId) ?? kids.set(n.parentId, []).get(n.parentId)!).push(n.id);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const under = (id: string): string[] => (byId.get(id)?.rank === "species" ? [id] : (kids.get(id) ?? []).flatMap(under));
  const inTaxon = (sci: string, taxon: string) => {
    const cf = clementsFamily(sci);
    for (let t: number | null | undefined = L.species[sci]; t != null; t = L.taxa[t]?.[2]) {
      if (`ott${t}` !== taxon) continue;
      return !(cf && L.taxa[t][1] === "family" && L.taxa[t][0] !== cf);
    }
    return false;
  };
  const named = nodes.filter((n) => n.ottTaxon);
  const species = nodes.filter((n) => n.rank === "species");
  const wrong: string[] = [];
  for (const n of named) {
    const inside = under(n.id);
    const b = baseById.get(n.id);
    if (rich && b && b.ottTaxon === n.ottTaxon && b.sciName === n.sciName) {
      const out = inside.filter((id) => { const sci = byId.get(id)!.sciName; return L.species[sci] != null && !inTaxon(sci, n.ottTaxon!); });
      if (out.length) wrong.push(`${n.sciName} (holds ${out.length} species outside it)`);
    } else {
      const set = new Set(inside);
      const members = species.filter((s) => inTaxon(s.sciName, n.ottTaxon!)).map((s) => s.id);
      if (members.length !== set.size || !members.every((m) => set.has(m))) wrong.push(n.sciName);
    }
    if (L.taxa[n.ottTaxon!.slice(3)]?.[0] !== n.sciName) wrong.push(`${n.sciName} (name differs from source)`);
  }
  return { count: named.length, wrong };
}

describe("Open Tree clade names", () => {
  it("are exact for the base tree's species", () => {
    const r = wrongNames(baseNodes, false);
    expect(r.count).toBeGreaterThan(0);
    expect(r.wrong).toEqual([]);
  });
  it("are exact for the rich tree's species, or true where the base name is kept", () => {
    const r = wrongNames(richNodes(baseNodes, augment as AugmentDoc<TaxonNode>), true);
    expect(r.count).toBeGreaterThan(0);
    expect(r.wrong).toEqual([]);
  });
});
