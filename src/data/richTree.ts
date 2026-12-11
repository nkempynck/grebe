/** taxonomyAugment.json: the nodes only the rich tree has; `reparent`, the base nodes a
 *  rich-only node now sits above (scripts/build-rich-tree.mjs); and `override`, fields a base
 *  node carries in the rich tree only, where a name that is exact for the base tree's species
 *  is not for the rich tree's (scripts/rich-tree.mjs). A null value removes the field. */
export interface AugmentDoc<T> {
  nodes: T[];
  reparent?: Record<string, string>;
  override?: Record<string, Record<string, unknown>>;
}

/** The rich tree's nodes (Kinship, Branches): the base nodes, each under its rich parent and
 *  with its rich-tree fields, then the augment's. Joining the two lists without `reparent` walks
 *  up to the right class but gets every clade's membership wrong. Changed base nodes are copies;
 *  the rest are shared. */
export function richNodes<T extends { id: string; parentId?: string | null }>(base: readonly T[], augment: AugmentDoc<T>): T[] {
  const rp = augment.reparent ?? {};
  const ov = augment.override ?? {};
  const rich = (n: T): T => {
    if (!rp[n.id] && !ov[n.id]) return n;
    const out: Record<string, unknown> = { ...n };
    for (const [k, v] of Object.entries(ov[n.id] ?? {})) {
      if (v === null) delete out[k];
      else out[k] = v;
    }
    if (rp[n.id]) out.parentId = rp[n.id];
    return out as T;
  };
  return [...base.map(rich), ...augment.nodes];
}
