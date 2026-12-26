import type { TaxonNode, Tree } from "../core";
import { WikiNotes } from "./WikiNotes";

interface Props {
  tree: Tree;
  answer: TaxonNode;
}

/** Lineage's answer, written up: name, binomial, ancestry and the Wikipedia summary. How the
 *  round went is not here; it follows in the ResultBlock every game ends with. */
export function ResultCard({ tree, answer }: Props) {
  return (
    <div className="result">
      <h2>{answer.common ?? answer.sciName}</h2>
      <div className="sci" style={{ fontStyle: "italic" }}>{answer.sciName}</div>
      <WikiNotes tree={tree} node={answer} withImage />
    </div>
  );
}
