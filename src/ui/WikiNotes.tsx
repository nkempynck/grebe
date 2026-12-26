import { useEffect, useState } from "react";
import type { TaxonNode, Tree } from "../core";
import { ancestryChain, displayRank } from "../core";
import { fetchWikiImage, fetchWikiSummary, wikiUrlFor, type WikiImage, type WikiSummary } from "../data/wikipedia";
import { ZoomableShot } from "./PhotoZoom";

interface Props {
  tree: Tree;
  node: TaxonNode;
  /** Show the article's picture beside the text. Off where the game has just shown the
   *  animal's photograph full size (Mosaic). */
  withImage?: boolean;
  /** Only the main ranks in the ancestry (kingdom, phylum, class, order, family) instead of
   *  every node. */
  mainClades?: boolean;
}

const MAIN_RANKS = new Set(["kingdom", "phylum", "class", "order", "family"]);
// Reptiles are a class in the Linnaean scheme, but Open Tree leaves Sauropsida unranked, so a
// snake or a turtle would otherwise skip from phylum straight to order. Shown only on a lineage
// that has no class of its own; a bird keeps Aves.
const CLASS_STAND_INS = new Set(["Sauropsida"]);

/** A finished round's answer, written up: its ancestry, the Wikipedia summary and a link to the
 *  article. Shared by Lineage's result card and Mosaic's caption so the two read the same. */
export function WikiNotes({ tree, node, withImage, mainClades }: Props) {
  const [wiki, setWiki] = useState<WikiSummary | null>(null);
  const [loading, setLoading] = useState(true);
  // A second, better source for the picture: the summary's own thumbnail is
  // whatever sits at the top of the article, which for a taxon is often a range
  // map or a status icon. fetchWikiImage screens those out (and is cached, so on
  // a daily the reveal above has usually already paid for this call). The summary
  // thumbnail stays as the fallback for anything it rejects outright.
  const [img, setImg] = useState<WikiImage | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setImg(null);
    fetchWikiSummary(node).then((w) => {
      if (live) { setWiki(w); setLoading(false); }
    });
    if (withImage) fetchWikiImage(node).then((i) => { if (live) setImg(i); });
    return () => { live = false; };
  }, [node.id, withImage]);

  // Ancestry as a breadcrumb, root-first, for a little teachable moment.
  let chain = ancestryChain(tree, node.id)
    .reverse()
    .map((id) => tree.byId.get(id)!);
  if (mainClades) {
    const hasClass = chain.some((n) => displayRank(n) === "class");
    chain = chain.filter((n) =>
      n.id !== node.id && (MAIN_RANKS.has(displayRank(n)) || (!hasClass && CLASS_STAND_INS.has(n.sciName))));
  }
  const lineage = chain
    // Unnamed clades carry an empty name; joining them printed runs of bare "› › ›".
    .map((n) => n.common || n.sciName)
    .filter(Boolean)
    .join(" › ");

  return (
    <div className="wiki-notes">
      <div className="branch">{lineage}</div>

      <div className="wikirow">
        {withImage && (img?.thumb || wiki?.thumbnail) && (
          <ZoomableShot
            src={img?.thumb ?? wiki!.thumbnail!}
            // The enlarged view wants the biggest file available: `full` is the
            // original, and the summary's own original is the fallback. Without
            // it, enlarging a picture that came from the summary would show the
            // 320px thumbnail at 320px, which is not an enlargement.
            full={img?.full ?? wiki?.original}
            // Lets the overlay credit the photographer; a Wikimedia attribution costs a
            // request, so it is only made once the picture is opened.
            image={img}
            caption={node.common ?? node.sciName}
          />
        )}
        <div>
          <p className="extract">
            {loading ? "Fetching field notes…" : wiki?.extract || "No Wikipedia summary found for this one. 🧐"}
          </p>
          <a href={wiki?.pageUrl ?? wikiUrlFor(node)} target="_blank" rel="noreferrer">
            Read on Wikipedia →
          </a>
        </div>
      </div>
    </div>
  );
}
