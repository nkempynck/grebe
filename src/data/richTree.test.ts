// The rich tree (Kinship, Branches) and the base tree (Lineage, Mosaic) are one tree at two
// resolutions: scripts/build-rich-tree.mjs builds the rich tree from Open Tree's synthetic
// tree over every species, and the base is its subset. These are the properties that make
// that true, asserted on the committed files.
import { describe, it, expect } from "vitest";
import taxonomy from "./taxonomy.json";
import augment from "./taxonomyAugment.json";
import { richNodes, type AugmentDoc } from "./richTree";

interface Node { id: string; sciName?: string; common?: string; rank?: string; parentId?: string | null }
const base = (taxonomy as { nodes: Node[] }).nodes;
const doc = augment as AugmentDoc<Node>;
const rich = richNodes(base, doc);
const byId = new Map(rich.map((n) => [n.id, n]));
const baseIds = new Set(base.map((n) => n.id));
const kids = new Map<string, string[]>();
for (const n of rich) if (n.parentId) (kids.get(n.parentId) ?? kids.set(n.parentId, []).get(n.parentId)!).push(n.id);

describe("rich tree", () => {
  it("is one tree: unique ids, one root, every parent present, no cycles", () => {
    expect(byId.size).toBe(rich.length);
    expect(rich.filter((n) => !n.parentId).map((n) => n.id)).toEqual(["life"]);
    expect(rich.filter((n) => n.parentId && !byId.has(n.parentId)).map((n) => `${n.id} -> ${n.parentId}`)).toEqual([]);
    // Every node reaches the root: memoised, so the walk is linear.
    const reaches = new Map<string, boolean>([["life", true]]);
    const walk = (id: string, seen: Set<string>): boolean => {
      const hit = reaches.get(id);
      if (hit !== undefined) return hit;
      if (seen.has(id)) return false;
      seen.add(id);
      const p = byId.get(id)?.parentId;
      const ok = !!p && walk(p, seen);
      reaches.set(id, ok);
      return ok;
    };
    expect(rich.filter((n) => !walk(n.id, new Set())).map((n) => n.id)).toEqual([]);
  });

  it("holds every base node", () => {
    expect(base.filter((n) => !byId.has(n.id)).map((n) => n.id)).toEqual([]);
  });

  it("reparents only base nodes, onto nodes only the rich tree has", () => {
    for (const [id, parentId] of Object.entries(doc.reparent ?? {})) {
      expect(baseIds.has(id), id).toBe(true);
      expect(baseIds.has(parentId), `${id} -> ${parentId}`).toBe(false);
    }
  });

  it("contains the base as its subset: a base node's parent is its nearest base ancestor", () => {
    const broken: string[] = [];
    for (const n of base) {
      if (!n.parentId) continue;
      let c = byId.get(n.id)?.parentId;
      while (c && !baseIds.has(c)) c = byId.get(c)?.parentId;
      if (c !== n.parentId) broken.push(`${n.sciName || n.id}: base parent ${n.parentId}, rich ${c}`);
    }
    expect(broken).toEqual([]);
  });

  it("keeps an unnamed rich-only clade only where it joins two or more branches", () => {
    const single = rich.filter((n) => !baseIds.has(n.id) && n.rank !== "species" && !n.sciName && !n.common && (kids.get(n.id)?.length ?? 0) < 2);
    expect(single.map((n) => n.id)).toEqual([]);
  });
});
