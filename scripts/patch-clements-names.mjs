// Name unnamed bird clades from the eBird/Clements checklist (scripts/clements-ranks.json, from
// pull-clements.mjs): order, family and genus as eBird uses them. The rule and what is written
// are in checklist-names.mjs. Runs after patch-ott-names and patch-mdd-names and before
// patch-col-names, whose birds come from ITIS, so for birds the eBird name is the one kept.
//   node scripts/patch-clements-names.mjs [--base] [--dry]
import { applyChecklistNames } from "./checklist-names.mjs";

const isBird = (n, byId) => {
  for (let c = n; c; c = byId.get(c.parentId)) if (c.sciName === "Aves" && c.rank !== "species") return true;
  return false;
};
applyChecklistNames({ snapshot: "clements-ranks.json", field: "clementsTaxon", inScope: isBird, dry: process.argv.includes("--dry") });
