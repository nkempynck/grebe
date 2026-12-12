/** The words of a common name for the shared-word rules, with each pair of NEIGHBOURING words
 *  also counted closed up: "Cuban tree frog" gives tree, frog and treefrog, so it matches
 *  "Gray treefrog". English writes the same compound spaced, hyphenated or closed up
 *  ("water snake", "watersnake"), and splitting on spaces alone counted those as different
 *  words. A hyphen already splits like a space. `keep` decides which single words count;
 *  a pair is joined only when both of its words count, and only when they are adjacent in
 *  the name, so a dropped word between two others never joins across the gap. */
export function nameWordsWithJoins(name: string, keep: (w: string) => boolean): string[] {
  const raw = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const out = raw.filter(keep);
  for (let i = 0; i + 1 < raw.length; i++) if (keep(raw[i]) && keep(raw[i + 1])) out.push(raw[i] + raw[i + 1]);
  return out;
}
