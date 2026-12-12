import { describe, it, expect } from "vitest";
import taxonomy from "./taxonomy.json";
import augment from "./taxonomyAugment.json";
import added from "../../scripts/added-species.json";
import { richNodes, type AugmentDoc } from "./richTree";
import type { TaxonNode } from "../core";

// scripts/added-species.json is the hand-reviewed list add-species.mjs writes into the trees.
// Every entry must be where the list says, once, and reachable from the root of each tree that
// holds it: the base for `tree: "base"` (so every game), the rich tree for both.
const base = (taxonomy as { nodes: TaxonNode[] }).nodes;
const rich = richNodes(base, augment as AugmentDoc<TaxonNode>);
const list = (added as { species: { sci: string; gbif: string; tree: "base" | "rich" }[] }).species;
const idOf = (s: (typeof list)[number]) => (s.tree === "base" ? s.gbif : `aug${s.gbif}`);

const rootPath = (nodes: TaxonNode[], id: string) => {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  for (let c: string | null | undefined = id; c; c = byId.get(c)?.parentId) {
    if (seen.has(c)) return false;
    seen.add(c);
    if (c === "life") return true;
  }
  return false;
};

describe("added species", () => {
  it("are listed once each", () => {
    expect(new Set(list.map((s) => s.gbif)).size).toBe(list.length);
    expect(new Set(list.map((s) => s.sci)).size).toBe(list.length);
  });
  it("are in the tree the list names, as species, under their own name", () => {
    const baseById = new Map(base.map((n) => [n.id, n]));
    const augIds = new Set((augment as { nodes: TaxonNode[] }).nodes.map((n) => n.id));
    for (const s of list) {
      const n = s.tree === "base" ? baseById.get(idOf(s)) : rich.find((x) => x.id === idOf(s));
      expect(n?.rank, s.sci).toBe("species");
      expect(n?.sciName, s.sci).toBe(s.sci);
      if (s.tree === "rich") expect(augIds.has(idOf(s)), s.sci).toBe(true);
    }
  });
  it("reach the root of every tree that holds them", () => {
    for (const s of list) {
      if (s.tree === "base") expect(rootPath(base, idOf(s)), `${s.sci} (base)`).toBe(true);
      expect(rootPath(rich, idOf(s)), `${s.sci} (rich)`).toBe(true);
    }
  });
});
