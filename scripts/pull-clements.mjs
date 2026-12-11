// Snapshot the eBird/Clements classification of every BIRD species in our trees, for
// patch-clements-names.mjs and build-rich-tree.mjs.
//
// The eBird/Clements Checklist of Birds of the World (Cornell Lab of Ornithology) is the bird
// checklist eBird uses. Cornell publishes it through GBIF under CC BY 4.0 (doi:10.48580/d4fg),
// and ChecklistBank serves it as dataset 2013, which is what this reads. Open Tree's taxonomy for
// birds is older (ott3.7, 2021) and the Catalogue of Life takes birds from ITIS, so Clements is
// the current source for bird families, orders and genera.
//
// A name Clements lists as a synonym takes the accepted name's classification (Accipiter cooperii
// -> Astur, Accipitridae). A name it cannot match exactly is left out, so it can block a name
// downstream but never earn one. The version read is recorded in the snapshot; the raw answers
// are cached in node_modules/.cache/clements-raw.json, so a rerun reads the same data until the
// cache is deleted.
//
// Writes scripts/clements-ranks.json (committed), the shape of mdd-ranks.json plus `accepted`
// (our name -> Clements' accepted name, where they differ), and src/data/clementsNames.json: the
// renames the app applies when it loads the tree (src/data/corrections.ts), so a bird shows its
// eBird name while the data files and every build step keep the source name. A species Clements
// lumps into another of ours, or two of ours sharing one Clements name, is not renamed.
// Run it again after adding species: only names not seen before are looked up.
//   node scripts/pull-clements.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATASET = 2013;
const API = "https://api.checklistbank.org";
const CACHE = resolve(ROOT, "node_modules/.cache/clements-raw.json");
const RANKS = ["order", "family", "genus"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url) {
  for (let i = 0; i < 5; i++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": "GrebeGames/1.0 (taxonomy build)" } });
      if (r.ok) return await r.json();
      if (r.status === 429 || r.status >= 500) { await sleep(1000 * (i + 1)); continue; }
      return null;
    } catch { await sleep(1000 * (i + 1)); }
  }
  throw new Error(`request failed: ${url}`);
}

const nodes = [
  ...JSON.parse(readFileSync(resolve(ROOT, "src/data/taxonomy.json"), "utf8")).nodes,
  ...JSON.parse(readFileSync(resolve(ROOT, "src/data/taxonomyAugment.json"), "utf8")).nodes,
];
const byId = new Map(nodes.map((n) => [n.id, n]));
const isBird = (n) => { for (let c = n; c; c = byId.get(c.parentId)) if (c.sciName === "Aves" && c.rank !== "species") return true; return false; };
const names = [...new Set(nodes.filter((n) => n.rank === "species" && isBird(n)).map((n) => n.sciName))].sort();

const meta = await getJSON(`${API}/dataset/${DATASET}`);
const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
const todo = names.filter((s) => !(s in cache));
console.log(`${names.length} bird species, ${todo.length} to look up (${meta?.title}, version ${meta?.version}, ${meta?.license})`);

// { accepted, family, order } or null.
const classify = (usage, classification) => {
  const at = Object.fromEntries((classification ?? []).map((c) => [c.rank, c.name]));
  return at.family && at.order ? { accepted: usage.name, family: at.family, order: at.order } : null;
};
const lookup = async (sci) => {
  const j = await getJSON(`${API}/dataset/${DATASET}/match/nameusage?q=${encodeURIComponent(sci)}`);
  if (j?.usage && ["exact", "variant"].includes(j.type)) {
    const u = j.usage;
    if (u.rank === "species" && u.status === "accepted") return classify(u, u.classification);
    // A synonym: its classification starts with the accepted species it belongs to.
    if (/synonym/.test(u.status ?? "")) {
      const sp = (u.classification ?? []).find((c) => c.rank === "species");
      return sp ? classify({ name: sp.name }, u.classification) : null;
    }
    return null;
  }
  // "ambiguous": the species name is also the stem of its own subspecies groups. Take the one
  // accepted species usage with exactly this name.
  if (j?.type === "ambiguous") {
    const s = await getJSON(`${API}/dataset/${DATASET}/nameusage/search?q=${encodeURIComponent(sci)}&content=SCIENTIFIC_NAME&limit=20`);
    const hits = (s?.result ?? []).filter((r) => r.usage?.name?.scientificName === sci && r.usage?.status === "accepted" &&
      r.classification?.at(-1)?.rank === "species");
    if (hits.length === 1) return classify({ name: sci }, hits[0].classification);
  }
  return null;
};
const CONCURRENCY = 4;
for (let i = 0; i < todo.length; i += CONCURRENCY) {
  const batch = todo.slice(i, i + CONCURRENCY);
  const res = await Promise.all(batch.map(lookup));
  batch.forEach((s, k) => (cache[s] = res[k]));
  if ((i / CONCURRENCY) % 50 === 0 || i + CONCURRENCY >= todo.length) {
    writeFileSync(CACHE, JSON.stringify(cache));
    process.stderr.write(`  ${Math.min(i + CONCURRENCY, todo.length)}/${todo.length}\r`);
  }
}
writeFileSync(CACHE, JSON.stringify(cache));
process.stderr.write("\n");

// Second pass. Clements' published synonyms miss many recent genus moves: Charadrius dubius is
// Thinornis dubius there, Accipiter badius is Tachyspiza badia, and neither old name is listed.
// Search the epithet (with its other gender endings) and accept exactly one accepted species in
// the Clements family that our other species of the same genus belong to.
const familyOfGenus = new Map();
for (const [sci, hit] of Object.entries(cache)) {
  if (!hit || !names.includes(sci)) continue;
  const g = sci.split(" ")[0];
  const m = familyOfGenus.get(g) ?? familyOfGenus.set(g, new Map()).get(g);
  m.set(hit.family, (m.get(hit.family) ?? 0) + 1);
}
// A genus none of whose species matched (every Ixobrychus is Botaurus in Clements) takes its family
// from the Open Tree taxonomy instead, so the epithet search below still has a family to stay in.
const OTT = JSON.parse(readFileSync(resolve(ROOT, "scripts/ott-lineages.json"), "utf8"));
const ottFamilyOf = (sci) => {
  for (let t = OTT.taxa[OTT.species[sci]]; t; t = OTT.taxa[t[2]]) if (t[1] === "family") return t[0];
  return null;
};
for (const sci of names) {
  const g = sci.split(" ")[0];
  if (familyOfGenus.has(g)) continue;
  const f = ottFamilyOf(sci);
  if (f) familyOfGenus.set(g, new Map([[f, 1]]));
}
const endings = [["us", "a"], ["us", "um"], ["a", "um"], ["is", "e"], ["er", "ra"], ["er", "rum"]];
const variants = (e) => {
  const out = new Set([e]);
  for (const [x, y] of endings) { if (e.endsWith(x)) out.add(e.slice(0, -x.length) + y); if (e.endsWith(y)) out.add(e.slice(0, -y.length) + x); }
  return out;
};
const RAW2 = resolve(ROOT, "node_modules/.cache/clements-raw-epithet.json");
const cache2 = existsSync(RAW2) ? JSON.parse(readFileSync(RAW2, "utf8")) : {};
let byEpithet = 0;
for (const sci of names) {
  if (cache[sci]) continue;
  const [g, e] = sci.split(" ");
  const fams = familyOfGenus.get(g);
  if (!fams || !e) continue;
  const family = [...fams].sort((a, b) => b[1] - a[1])[0][0];
  const want = variants(e);
  const key = `${sci}|${family}|hits`;
  if (!(key in cache2)) {
    const hits = [];
    for (const v of want) {
      const s = await getJSON(`${API}/dataset/${DATASET}/nameusage/search?q=${encodeURIComponent(v)}&rank=SPECIES&limit=50`);
      for (const r of s?.result ?? []) {
        const name = r.usage?.name?.scientificName;
        const fam = r.classification?.find((c) => c.rank === "family")?.name;
        if (r.usage?.status === "accepted" && want.has(name?.split(" ")[1]) && fam === family) hits.push(classify({ name }, r.classification));
      }
    }
    cache2[key] = [...new Map(hits.filter(Boolean).map((h) => [h.accepted, h])).values()];
  }
  // Two candidates (Tachyspiza fasciata and Bonelli's eagle Aquila fasciata): keep those in a
  // genus our other species of this genus already went to (Accipiter -> Tachyspiza, Astur).
  let pick = cache2[key];
  if (pick.length > 1) {
    const went = new Set(names.filter((x) => x.split(" ")[0] === g && cache[x]).map((x) => cache[x].accepted.split(" ")[0]));
    pick = pick.filter((h) => went.has(h.accepted.split(" ")[0]));
  }
  if (pick.length === 1) { cache[sci] = pick[0]; byEpithet++; }
}
writeFileSync(RAW2, JSON.stringify(cache2));
console.log(`  ${byEpithet} more matched by epithet within the genus's Clements family`);

// Third pass: spelling. Clements writes Pteroglossus beauharnaisii where Open Tree has
// beauharnaesii. Among the accepted Clements species of the same genus, take the one epithet at
// most two letters away, if exactly one is.
const editDistance = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};
const RAW3 = resolve(ROOT, "node_modules/.cache/clements-raw-genus.json");
const cache3 = existsSync(RAW3) ? JSON.parse(readFileSync(RAW3, "utf8")) : {};
let bySpelling = 0;
for (const sci of names) {
  if (cache[sci]) continue;
  const [g, e] = sci.split(" ");
  if (!e) continue;
  if (!(g in cache3)) {
    const s = await getJSON(`${API}/dataset/${DATASET}/nameusage/search?q=${encodeURIComponent(g)}&rank=SPECIES&limit=200`);
    cache3[g] = (s?.result ?? [])
      .filter((r) => r.usage?.status === "accepted" && r.usage?.name?.scientificName?.split(" ")[0] === g)
      .map((r) => classify({ name: r.usage.name.scientificName }, r.classification)).filter(Boolean);
  }
  const near = cache3[g].filter((h) => editDistance(h.accepted.split(" ")[1], e) <= 2);
  if (near.length === 1) { cache[sci] = near[0]; bySpelling++; }
}
writeFileSync(RAW3, JSON.stringify(cache3));
console.log(`  ${bySpelling} more matched by spelling within the genus`);

const taxa = [], taxonIdx = new Map(), species = {}, accepted = {};
let matched = 0;
for (const sci of names) {
  const hit = cache[sci];
  if (!hit) continue;
  matched++;
  const at = { order: hit.order, family: hit.family, genus: hit.accepted.split(" ")[0] };
  species[sci] = RANKS.map((rank) => {
    const key = `${rank}:${at[rank]}`;
    if (!taxonIdx.has(key)) { taxonIdx.set(key, taxa.length); taxa.push([rank, at[rank]]); }
    return taxonIdx.get(key);
  });
  if (hit.accepted !== sci) accepted[sci] = hit.accepted;
}
const label = `eBird/Clements ${meta?.version ?? "?"} (ChecklistBank dataset ${DATASET}, CC BY 4.0, Cornell Lab of Ornithology)`;

// The renames the app applies. Not where Clements merges one of our species into another we
// have (eastern osprey into osprey), nor where two of ours would end up with one name.
const ours = new Set(names);
const targets = new Map();
for (const to of Object.values(accepted)) targets.set(to, (targets.get(to) ?? 0) + 1);
const renames = Object.fromEntries(Object.entries(accepted)
  .filter(([, to]) => !ours.has(to) && targets.get(to) === 1 && /^[A-Z][a-z]+ [a-z-]+$/.test(to))
  .sort(([a], [b]) => (a < b ? -1 : 1)));
writeFileSync(resolve(ROOT, "src/data/clementsNames.json"), JSON.stringify({ source: label, names: renames }, null, 1) + "\n");
console.log(`  ${Object.keys(renames).length} renames -> src/data/clementsNames.json (${Object.keys(accepted).length - Object.keys(renames).length} merged or shared names left as they are)`);
writeFileSync(resolve(ROOT, "scripts/clements-ranks.json"), JSON.stringify({ source: label, ranks: RANKS, taxa, species, accepted }));
console.log(`✓ ${label}: ${matched} of ${names.length} matched (${Object.keys(accepted).length} under another accepted name), ${taxa.length} taxa -> scripts/clements-ranks.json`);
