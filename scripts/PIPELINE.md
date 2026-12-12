# Taxonomy data pipeline

This document describes how Grebe's tree is generated from public data. To use the finished tree,
no build is needed: see "Using the tree" in the [README](../README.md).

## Overview

The tree combines four kinds of data:

- Species selection: English Wikipedia pageviews over a window of about 60 days.
- Topology and most clade ranks: the Open Tree of Life synthetic tree.
- Common names: Wikipedia article titles and the Wikidata property "taxon common name" (P1843).
- Names for clades that Open Tree leaves unnamed: the Open Tree Taxonomy (OTT), the Mammal
  Diversity Database (MDD), the eBird/Clements checklist for birds and the Catalogue of Life
  (COL).

GBIF keys, taken from Wikidata (P846), serve only as species identifiers.

| Output | Contents |
|--------|----------|
| `src/data/taxonomy.json` | The base tree, capped at 3 species per genus and a per-family limit that scales with pageviews. Used by Lineage and Mosaic. |
| `src/data/taxonomyAugment.json` | What the rich tree adds to the base tree: further species and the clades that join them, the rich-tree parent of each base node that now sits below one of those clades (`reparent`), and names that hold for the rich tree only (`override`). The rich tree is used by Kinship and Branches. |
| `src/data/guessIndex.generated.json` | Taxa outside the base tree, each with a lineage for attaching it to the tree. Used to place guesses. |

The selection stages (A and B below) write their results to `sel-*.json` files in
`node_modules/.cache/`, which git does not track.

## Rebuilding from frozen inputs

A snapshot of those files is available as a release. It fixes the species set and the topology:

```bash
npm ci
mkdir -p node_modules/.cache
curl -L https://github.com/nkempynck/grebe/releases/download/pipeline-inputs-2026-11-09/grebe-pipeline-inputs.tar.gz \
  | tar -xz -C node_modules/.cache
node scripts/pull-topology.mjs --add
npm run build:taxonomy
git diff --stat src/data
```

The build takes a few minutes, requires access to the Open Tree and Wikidata APIs, and overwrites
`taxonomy.json`, `taxonomyAugment.json` and `junctionSplits.json`. The release predates the species
in `scripts/added-species.json`, so `pull-topology.mjs --add` places them in its topology first
(see "Added species" under B).

Run this way, `npm run build:taxonomy` exits with status 1. The final step,
`check-taxonomy-ranks`, reports rank errors that are corrected by a patch outside the default
chain. The output files have been written by that point.

### Including the rank corrections

Two rank changes are excluded from the default chain because they alter game difficulty: order
ranks (`--rank-orders`) and the homonym corrections. The shipped tree has them. To include them:

```bash
node scripts/assemble-taxonomy.mjs --rank-orders
for s in build-names finalize-taxonomy patch-wiki-titles patch-junction-splits patch-drop-excluded \
         patch-extinct; do
  node "scripts/$s.mjs"
done
npm run name:base
node scripts/patch-seprank-homonyms.mjs
node scripts/patch-inverted-ranks.mjs --base
node scripts/add-species.mjs
node scripts/build-rich-tree.mjs
node scripts/patch-wiki-titles.mjs
npm run name:base && npm run name:base
npm run name:rich && npm run name:rich
for s in patch-photo-flags stamp-snapshot check-taxonomy-ranks; do node "scripts/$s.mjs"; done
```

`patch-seprank-homonyms` and `check-taxonomy-ranks` can exit with status 1 when an entry needs
review. In the test below both did, and the remaining steps ran normally.

### Differences from the shipped tree

The commands above, in the form they had before the rich-tree step was added (2026-12), were
tested on 2026-11-09 from a clean clone of commit 5861aa0. The result was compared with the
committed files:

| Compared | Result |
|----------|--------|
| Base tree: node ids, `parentId`, `rank` | No differences (10,870 nodes) |
| Augment: all fields | No differences (4,928 nodes) |
| Joined labels (`synthetic`), base tree | 49 absent from the rebuild, 3 new |
| `cladeViews` | Absent on 21 nodes |
| `common` | 18 species and 3 clades differ |
| `sepRank` | 10 nodes differ |
| `wikiTitle` | 8 nodes differ |

The rebuild therefore reproduces the structure of the tree but not all of its labels. The known
causes are:

1. Joined labels. `patch-merged-clades` labels an unnamed clade only if no smaller nameable group
   lies below it and the label has two or three parts. Once a clade is labelled, later runs on the
   same file leave it alone. Most shipped labels were written before the augment grew from 3,615
   to 4,928 nodes on 2026-10-04. A rebuild applies the same test against the larger augment. Run
   against the current augment, 42 of the 49 missing labels fail the test; against the earlier
   augment, 41 of the 49 pass.
2. Live lookups. Build steps 1 to 4 query Open Tree and Wikidata on each run, and the frozen inputs
   do not cover those responses. All 18 species with a different name received it through the P1843
   lookup. `build-names` takes the first name returned and does not sort them, so a difference can
   come from an edit on Wikidata or from result order.
3. One `sepRank` difference (Ascaridida) arises because `patch-seprank-homonyms` found a value it
   did not expect and skipped the entry.

The remaining `sepRank`, `cladeViews`, `wikiTitle` and clade `common` differences have not been
traced individually.

Joined labels are the names of Kinship groups, so a rebuild should be compared with the existing
tree before it replaces it. Puzzles already pinned keep their group names: each pin stores them.

## Stages

### A. Selection

These stages query external services and can be resumed. They are needed only to change the
species selection.

| Step | Script | Output |
|------|--------|--------|
| Families | None in this repository. The file came from a one-off query of families with English Wikipedia articles, and the release is its only source. | `sel-families.json` |
| Classification | `classify-families-otl.mjs` classifies the families with the most Wikipedia language editions (2,500 by default, `TOP_N`), and `classify-names.mjs` adds the families already in the tree. Kingdom and phylum come from Open Tree. | `sel-classify-otl.json` |
| Family set | `build-family-set.mjs`. All animal and plant families among those classified. This favours well-known families and is not a representative sample. Because the script reads the current tree and guess index, rerunning it after a rebuild gives a different set; the release holds the set used. | `sel-familyset.json` |
| Species | `pull-species.mjs`. Species per family, with Wikipedia title, sitelink count, GBIF key and genus. Removes duplicates and fossils. | `sel-familyspecies.json` |
| Pageviews | `pull-pageviews.mjs`. Views for species, genera and families. | `sel-pool-pageviews.json` |
| Repair | `fix-pageviews.mjs`. Refetches titles recorded with zero views. Only needed after a faulty pull. | updates the above |

### B. Candidate pool and base set

| Step | Script | Notes |
|------|--------|-------|
| Pool | `build-pool.mjs` | Minimum views `POOL_MIN` (default 500). Merges titles that redirect to one article, removes fossils and non-species. Writes `sel-pool.json`, `sel-redirects.json`. |
| Extras | `inject-extras.mjs` | Adds common species whose Wikipedia article is on a non-taxon Wikidata item, such as cat and horse (`curated-extras.mjs`). Run after the pool and before topology. |
| Topology | `pull-topology.mjs` | Matches the pool to OTT ids and requests the induced subtree from Open Tree. Writes `sel-topology.json`. |
| Base set | `build-inset.mjs` | Minimum views `INSET_FLOOR` (default 1500) and the genus and family caps. Writes `sel-inset.json`. |

#### Added species

`scripts/added-species.json` lists species added by hand after the selection, each with its OTT id,
GBIF key, Wikidata item, Wikipedia article, pageviews and the tree it joins: `base` (all games) or
`rich` (Kinship and Branches only). Most are living vertebrate families the selection missed,
because none of their species reached the pageview minimum. A family was taken only if its own
Wikipedia article is widely read; its best-known species represents it.

- `pull-topology.mjs --add` adds them to `sel-topology.json` with one further induced-subtree
  request. It stops if a taxon placed before would drop out.
- `add-species.mjs` (build step 9) writes them into `taxonomy.json` or `taxonomyAugment.json`
  under a provisional parent. Step 10 places them from the synthetic tree.
- A species Open Tree knows only as a synonym has no OTT id. It is placed with its genus, and
  `pull-ott-lineages.mjs` takes its lineage from the accepted name, without the species entry.
- After a change to the list, run `pull-ott-lineages.mjs` and `pull-clements.mjs`, which look up
  only what they have not seen, then the build. A new Mosaic answer species needs a row in
  `src/data/geo.json`, from `build-geo.mjs`.

### C. Build chain

`npm run build:taxonomy` runs these steps in order. Steps 8 and 12 run the naming steps listed
below the table, first on the base tree (`npm run name:base`), then on the rich tree
(`npm run name:rich`). After step 10 both passes run twice: step 10 can regroup base birds and add
groups for added species, and a name one step removes or makes true can let an earlier step name
the node. A second pass leaves the result unchanged.

| # | Script | Queries | Function |
|---|--------|---------|----------|
| 1 | `assemble-taxonomy.mjs` | Open Tree | Prunes the tree to the base set, assigns clade ranks, adds genus, family and parent-taxon names to unlabelled nodes. |
| 2 | `build-names.mjs` | Wikidata | Species: Wikipedia title, otherwise P1843. Clades: P1843. Entries in `common-name-overrides.mjs` take precedence. |
| 3 | `finalize-taxonomy.mjs` | Open Tree | Writes `taxonomy.json` with provenance and scopes. |
| 4 | `patch-wiki-titles.mjs` | Wikidata | Sets the Wikipedia article for clades, matched on OTT id. |
| 5 | `patch-junction-splits.mjs` | | Adds named sub-clades at unnamed junctions of the base tree, from `sel-junction-splits.json`. |
| 6 | `patch-drop-excluded.mjs` | | Removes entries in `exclude-taxa.mjs`. |
| 7 | `patch-extinct.mjs` | | Flags species listed in `extinct-taxa.json`. |
| 8 | naming, base tree | | See below. |
| 9 | `add-species.mjs` | | Writes the species of `added-species.json` into the tree files. See B. |
| 10 | `build-rich-tree.mjs` | | Builds the rich tree from the synthetic tree over every base and augment species. See E. |
| 11 | `patch-wiki-titles.mjs` | Wikidata | Again, for the clades step 10 added to the base. |
| 12 | naming, base tree then rich tree, each twice | | See below. |
| 13 | `patch-photo-flags.mjs` | | Sets `photo` on species with a photograph in `speciesPhotos.json`. |
| 14 | `stamp-snapshot.mjs` | | Records counts and the data date. |
| 15 | `check-taxonomy-ranks.mjs` | Wikidata | Checks injected ranks. Reports only. |

The naming steps, in order:

| Script | Function |
|--------|----------|
| `patch-ott-names.mjs` | Names a clade from `ott-lineages.json` when its species are exactly the members of an OTT taxon. A bird does not count as a member of an OTT family that differs from its eBird/Clements family, so an outdated family in OTT does not block the names around it. |
| `patch-mdd-names.mjs` | The same test for mammals, from `mdd-ranks.json`. |
| `patch-clements-names.mjs` | The same test for birds, from `clements-ranks.json`. |
| `patch-col-names.mjs` | The same test for other groups, from `col-ranks.json`. |
| `patch-inverted-ranks.mjs` | Removes a `sepRank` that is broader than a rank above it. |
| `patch-clade-common.mjs` | Adds English names to clades that have only a Latin name, from `clade-names.json`. |
| `patch-merged-clades.mjs` | Labels small unnamed clades of the rich tree by joining the names of their parts, and rebuilds an existing label when the parts below it have changed. A label is dropped when its parts no longer make a label of 2 or 3 names; a part that is itself a joined label counts as all of its names. On the base tree (`--refresh-only`) it only rebuilds or drops existing labels. |
| `patch-clade-views.mjs` | Copies pageviews onto clades, matched on scientific name. |

Not in the chain: `patch-seprank-homonyms.mjs`, and `patch-order-sepranks.mjs`, which applies the
`--rank-orders` logic to an existing tree.

### D. Committed source snapshots

The chain reads these files without network access. A pull script needs to be run only to update
its source.

| Script | Snapshot | Source |
|--------|----------|--------|
| `pull-ott-lineages.mjs` | `scripts/ott-lineages.json` | Open Tree Taxonomy |
| `pull-mdd.mjs` | `scripts/mdd-ranks.json` | Mammal Diversity Database, at a pinned commit |
| `pull-col.mjs` | `scripts/col-ranks.json` | Catalogue of Life, through ChecklistBank |
| `pull-clements.mjs` | `scripts/clements-ranks.json`, `src/data/clementsNames.json` | eBird/Clements Checklist, through ChecklistBank (dataset 2013, CC BY 4.0, Cornell Lab of Ornithology) |
| `pull-clade-names.mjs` | `scripts/clade-names.json` | Wikipedia and Wikidata. Requires the `WIKIMEDIA_CONTACT` environment variable. |
| `pull-extinct.mjs` | `scripts/extinct-taxa.json` | Wikidata |
| `pull-inat-photos.mjs` | `src/data/speciesPhotos.json` | iNaturalist |

These scripts write caches that are included in the release: `pull-junction-splits.mjs`,
`resolve-family-orders.mjs`, `pull-family-anchors.mjs`, `pull-genus-anchors.mjs`,
`pull-pool-names.mjs`.

### E. Augment and rich tree

The augment exists because the base set allows at most 3 species per genus and a Kinship group
needs 4. `build-augment.mjs` chooses the further species. `build-rich-tree.mjs` then decides where
they sit, and is step 10 of the build chain.

The rich tree is built the same way as the base tree: the Open Tree synthetic tree over every base
and augment species, flattened with the rules of `assemble-taxonomy.mjs`. The base tree is then
exactly a subset of it: the base parent of every base node is its nearest ancestor in the rich
tree that is also a base node (`src/data/richTree.test.ts`). `taxonomyAugment.json` stores only
what the rich tree adds, and `src/data/richTree.ts` (`scripts/rich-tree.mjs` for build scripts)
assembles it.

Further rules:

- Open Tree attaches a species without phylogenetic data at the level its taxonomy allows, which
  can be far above its genus. An augment species placed above a clade that holds most of its genus
  and nothing else is moved into that clade. Birds use their eBird/Clements genus, then family.
- Birds follow Clements in both trees. Where the synthetic tree splits an eBird/Clements genus or
  family, its largest part that holds nothing else stays in place and takes in the other members;
  when that part is a single species, a new node (`clements-genus-…`, `clements-family-…`) holds
  them all and the Clements naming step names it. Species of other groups that were inside the
  old outline stay where they were. The base takes these changes over. A bird with no Clements
  entry is ignored by this rule.
- Step 10 writes `taxonomy.json` only for that rule and for added base species. An added base
  species takes every rich node between it and its nearest base ancestor that has a name or would
  hold two base nodes.
- Bird species keep their source name in the data files, because every step looks species up by
  it. `pull-clements.mjs` writes the eBird/Clements name of each renamed species to
  `src/data/clementsNames.json` (not where Clements merges one of our species into another, or
  gives two of ours one name), and `src/data/corrections.ts` applies it when a tree is loaded, in
  the app and in the puzzle scripts alike, keeping the source name as `ottName`. After adding
  species, run `pull-clements.mjs` before the build: it looks up only names it has not seen.
- A species missing from the synthetic tree is placed with its genus, or otherwise where it was.
- Clade ids of earlier augments are kept, because stored puzzles refer to them. A former augment
  genus takes over the node that now holds its species, or the Open Tree node of the same name;
  failing both, a named one remains as an empty node and an unnamed one is dropped.
- A clade new to the rich tree loses an Open Tree name that another node already carries, and a
  genus name that fewer than half of its species carry. Its Open Tree rank is kept only when it
  is narrower than the nearest ranked node above it.

Each tree is named by its own species. A name is exact when the species under the node are
exactly the tree's species in that taxon, and the two trees hold different species: *Vulpini* is
exactly the base tree's foxes, while in the rich tree Open Tree places the Tibetan fox outside that
node. The naming steps therefore run once on each tree. On the rich tree they write names for base
nodes into `override`, keep a base name that remains true for the rich tree's species, and drop
from the rich tree a base name that is false there (it holds a species its source places outside
the taxon).

### F. Guess index

`npm run build:guessindex` runs `build-taxon-index.mjs`. Lineages are computed from the pool
topology. It requires `node --max-old-space-size=8192`.

## Design notes

Species ids are GBIF keys because Open Tree sometimes uses one OTT id for both a clade and a tip.
With OTT ids, those species would collide with clade nodes. Clades use OTT ids.

Open Tree labels an internal node only if it corresponds to a taxon in its taxonomy, so after
pruning many internal nodes have no name. Assemble adds genus, family and parent-taxon names, under
two conditions: every leaf below the node belongs to that taxon, and no other node already has the
name. The second condition is needed because Open Tree can split a family across separate branches.

Kinship measures the separation of two groups by the rank of their most recent common ancestor. An
unranked stretch of tree therefore reads as distant even when the groups are close. This affected
plants most, and it is the reason parent-taxon names are added.

Ranks added by assemble are stored in `sepRank`, while `rank` remains `clade`. Lineage's
`nearestAncestorOfRank` stops at the first ancestor ranked above its target. If injected ranks were
stored in `rank`, the search could fail for species whose family node was injected, which would
change the win condition of puzzles already frozen. `separationTierOf` reads `sepRank ?? rank`.

`wikiTitle` is needed because names of genera and higher taxa are not unique on Wikipedia: "Linaria"
is both a finch and a toadflax, and "Glycine" is also an amino acid.

`cladeViews` is needed because Kinship would otherwise rate a group only by the pageviews of its
species, which underrates groups mainly known by the group name, such as clownfish.

## Open items

- Make rebuilds exact at the next change of the species set, when the tree is rebuilt and the
  puzzles frozen again anyway: store the responses of build steps 1 to 4, sort P1843 names, and
  store the joined labels.
- Many internal nodes of group size have no name, so Kinship cannot use them. Naming them needs
  classification data below family level that the current sources do not provide for every group.
- Clades that first appeared with the added species have no `cladeViews`: `patch-clade-views`
  reads the pageview pull of the selection, which did not include them.
- `build-augment.mjs` requires a two-part species name, so hybrids such as the garden strawberry
  are excluded.
- `migrate-augment-ids.mjs` is no longer needed and can be deleted.
- `patch-genus-parents.mjs`, `pull-augment-anchors.mjs` and `pull-junction-splits.mjs` placed or
  searched augment species on the earlier, grafted augment. `build-rich-tree.mjs` supersedes them,
  and they exit when the augment is a rich tree.
