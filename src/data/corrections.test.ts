import { describe, it, expect } from "vitest";
import taxonomy from "./taxonomy.json";
import augment from "./taxonomyAugment.json";
import clements from "./clementsNames.json";
import { richNodes, type AugmentDoc } from "./richTree";
import { correctNodes } from "./corrections";
import { loadRichTree } from "./loadTaxonomy";
import { normalizeName } from "../core/resolve";
import type { TaxonNode } from "../core";

const raw = richNodes((taxonomy as { nodes: TaxonNode[] }).nodes, augment as AugmentDoc<TaxonNode>);
const names = (clements as { names: Record<string, string> }).names;

// Birds show their eBird/Clements name; the data files keep the source name (see corrections.ts).
describe("eBird/Clements bird names", () => {
  const byId = new Map(raw.map((n) => [n.id, n]));
  const isBird = (n: TaxonNode) => {
    for (let c = byId.get(n.parentId ?? ""); c; c = byId.get(c.parentId ?? "")) if (c.sciName === "Aves" && c.rank !== "species") return true;
    return false;
  };

  it("renames only bird species the trees hold", () => {
    const birds = new Set(raw.filter((n) => n.rank === "species" && isBird(n)).map((n) => n.sciName));
    expect(Object.keys(names).filter((s) => !birds.has(s))).toEqual([]);
  });

  it("never gives two species one name", () => {
    const seen = new Map<string, string>();
    const clash: string[] = [];
    for (const n of correctNodes(raw)) {
      if (n.rank !== "species") continue;
      const prev = seen.get(n.sciName);
      if (prev && prev !== n.id) clash.push(n.sciName);
      seen.set(n.sciName, n.id);
    }
    expect(clash).toEqual([]);
  });

  it("keeps the source name, and still finds a bird by it", async () => {
    const tree = await loadRichTree();
    const [from, to] = Object.entries(names)[0];
    const node = [...tree.byId.values()].find((n) => n.ottName === from)!;
    expect(node.sciName).toBe(to);
    expect(tree.synonyms?.get(normalizeName(from))).toBe(node.id);
  });
});
