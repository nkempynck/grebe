import { useCallback, useEffect, useMemo, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import type { Tree } from "../core";
import { dailyAnswerId, displayName, leavesUnder, randomAnswerId } from "../core";
import { todayKey, dailyNumber } from "../core/daily";
import { RESOLUTION_PRESETS, SCOPE_PRESETS } from "../data/presets";
import { dailyRules, resolveDailyRules, dailyAnswerFor } from "../data/dailySchedule";
import { gridBoardFor } from "../data/gridDaily";
import { branchesBoardFor } from "../data/branchesDaily";
import { clearDailyProgress } from "../data/dailyProgress";
import { clearStoredRuledOut } from "../data/ruledOut";
import { clearGridProgress } from "../data/gridProgress";
import { clearBranchesProgress } from "../data/branchesProgress";
import { GridGame } from "./GridGame";
import { BranchesGame } from "./BranchesGame";
import { MosaicGame } from "./MosaicGame";
import { ErrorBoundary } from "./ErrorBoundary";
import { useGame } from "../hooks/useGame";
import { loadRichTree } from "../data/loadTaxonomy";
import { asEmail, fromEmail } from "../hooks/usePlayer";
import { SettingsPanel } from "./SettingsPanel";
import { GuessInput } from "./GuessInput";
import { Cladogram } from "./Cladogram";
import { ResultCard } from "./ResultCard";
import {
  DAILY_PLAN,
  DRAFT_KEY,
  deleteRemoteDay,
  fetchRemotePlan,
  saveRemoteDay,
  type DailyPlan,
  type DayPlan,
} from "../data/dailyPlan";
import { isSupabaseConfigured, supabase } from "../data/supabase";
import { markDeliberateSignOut } from "../data/signOutIntent";
import { fetchDailyActivity, fetchDailyPlays, type ActivityRow, type PlayCountRow } from "../data/games";
import { PLAY_COUNT_SINCE, PLAY_DEDUPE_SINCE } from "../data/playCount";
import {
  fetchPinnedIndex,
  fetchPinnedPuzzle,
  computePuzzle,
  repinFuture,
  currentVersions,
  GAMES,
  type Game,
  type PinnedDay,
  type RepinProgress,
  type LineagePuzzle,
  type KinshipPuzzle,
  type BranchesPuzzle,
  type MosaicPuzzle,
} from "../data/pinnedPuzzles";
import { Turnstile, captchaEnabled } from "./Turnstile";

function loadLocalDraft(): DailyPlan {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return JSON.parse(raw) as DailyPlan;
  } catch {
    /* ignore */
  }
  return { ...DAILY_PLAN };
}

/** Drop empty day-entries so the exported/persisted JSON only holds real overrides. */
function cleanPlan(plan: DailyPlan): DailyPlan {
  const out: DailyPlan = {};
  for (const [date, p] of Object.entries(plan)) {
    if (!isEmptyDay(p)) out[date] = pickFields(p);
  }
  return out;
}
function pickFields(p: DayPlan): DayPlan {
  const e: DayPlan = {};
  if (p.scopeRootId !== undefined) e.scopeRootId = p.scopeRootId;
  if (p.winWithin !== undefined) e.winWithin = p.winWithin;
  if (p.assist !== undefined) e.assist = p.assist;
  if (p.answerId !== undefined) e.answerId = p.answerId;
  if (p.note) e.note = p.note;
  return e;
}
function isEmptyDay(p: DayPlan): boolean {
  return (
    p.scopeRootId === undefined &&
    p.winWithin === undefined &&
    p.assist === undefined &&
    p.answerId === undefined &&
    !p.note
  );
}

const scopeLabel = (id: string) =>
  (SCOPE_PRESETS.find((s) => s.id === id)?.label ?? id).replace(/\s+only$/i, "");
const resLabel = (n: number) => RESOLUTION_PRESETS.find((r) => r.winWithin === n)?.label ?? `±${n}`;

// Each backend SQL file exposes a *_schema_check() RPC; the dashboard calls all of
// them so one glance confirms every file applied. A missing RPC = that file was
// never run.
const SCHEMA_CHECKS = [
  { rpc: "schema_check", label: "Core", file: "schema.sql" },
  { rpc: "grid_schema_check", label: "Kinship", file: "kinship.sql" },
  { rpc: "branches_schema_check", label: "Branches", file: "branches.sql" },
  { rpc: "puzzles_schema_check", label: "Puzzles", file: "puzzles.sql" },
  { rpc: "names_schema_check", label: "Names", file: "names.sql" },
  { rpc: "badges_schema_check", label: "Badges", file: "badges.sql" },
  { rpc: "streaks_schema_check", label: "Streaks", file: "streaks.sql" },
  { rpc: "taxon_index_schema_check", label: "Guess index", file: "taxon_index.sql" },
  { rpc: "analytics_schema_check", label: "Analytics", file: "analytics.sql" },
  { rpc: "plays_schema_check", label: "Play counts", file: "plays.sql" },
  { rpc: "field_schema_check", label: "Field averages", file: "field.sql" },
];

interface FileCheck {
  label: string;
  file: string;
  // [key, value] pairs from the check's jsonb: booleans are pass/fail, numbers are
  // metadata (e.g. a row count) shown as a detail. null → RPC unavailable.
  rows: Array<[string, boolean | number]> | null;
  error: string | null;
}

// `spoiler` holds a detail that would give away today's puzzle (e.g. the Lineage
// answer); it stays hidden behind a "reveal" click so opening the admin page
// doesn't spoil the daily.
interface Check { label: string; ok: boolean; detail?: string; spoiler?: string; }

function StatusRow({ label, ok, detail, spoiler, revealed, onReveal }: Check & { revealed?: boolean; onReveal?: () => void }) {
  return (
    <li className={ok ? "is-ok" : "is-bad"}>
      {ok ? "✓" : "✗"} <b>{label}</b>
      {detail && <span className="sys-detail"> — {detail}</span>}
      {spoiler && ok && (revealed
        ? <span className="sys-detail"> — {spoiler}</span>
        : <> — <button className="linkbtn" onClick={onReveal}>reveal</button></>)}
    </li>
  );
}

/** One-glance "is everything OK?" dashboard: runtime config, the three game
 *  engines building today's board locally, and every backend schema file. */
function SystemHealth({ tree, richTree }: { tree: Tree; richTree: Tree }) {
  const live = isSupabaseConfigured;
  const [schema, setSchema] = useState<FileCheck[] | null>(null);
  const [loading, setLoading] = useState(live);
  // Today's answer stays hidden until clicked, so the dashboard doesn't spoil it.
  const [reveal, setReveal] = useState(false);

  const runSchema = useCallback(async () => {
    if (!supabase) { setLoading(false); return; }
    const sb = supabase; // capture the non-null client for the async closures below
    setLoading(true);
    const out = await Promise.all(
      SCHEMA_CHECKS.map(async (c): Promise<FileCheck> => {
        const { data, error } = await sb.rpc(c.rpc);
        if (error || !data) return { label: c.label, file: c.file, rows: null, error: error?.message ?? "no response" };
        return { label: c.label, file: c.file, rows: Object.entries(data as Record<string, boolean | number>), error: null };
      })
    );
    setSchema(out);
    setLoading(false);
  }, []);
  useEffect(() => { if (live) void runSchema(); }, [runSchema, live]);

  const today = todayKey();
  // Runtime + engine checks, recomputed locally from the loaded tree (no network).
  const runtime: Check[] = [
    { label: "Backend configured", ok: live, detail: live ? "Supabase connected" : "local-only build" },
    { label: "Taxonomy loaded", ok: tree.byId.size > 0, detail: `${tree.byId.size} nodes` },
  ];
  const engines = useMemo<Check[]>(() => {
    const ans = dailyAnswerFor(tree, today);
    const node = ans ? tree.byId.get(ans) : null;
    const grid = gridBoardFor(richTree, today);
    const br = branchesBoardFor(richTree, today);
    return [
      { label: "Lineage answer resolves", ok: !!node, detail: node ? undefined : "no answer", spoiler: node ? displayName(node) : undefined },
      { label: "Kinship board builds", ok: !!grid && grid.groups.length === 4, detail: grid ? `${grid.groups.length} groups · ${grid.tiles.length} tiles` : "null" },
      { label: "Branches board builds", ok: !!br && br.slotIds.length >= 4, detail: br ? `${br.slotIds.length} slots` : "null" },
    ];
  }, [tree, richTree, today]);

  // Only boolean `false` marks a file bad; numeric entries (row counts) are metadata.
  const schemaBad = (schema ?? []).filter((r) => r.rows === null || r.rows.some(([, v]) => v === false));
  // A missing backend on a local-only build isn't a failure to flag.
  const runtimeBad = [...runtime, ...engines].filter((c) => !c.ok && (c.label !== "Backend configured" || live));
  const allOk = !loading && runtimeBad.length === 0 && (!live || schemaBad.length === 0);
  const issues = runtimeBad.length + (live ? schemaBad.length : 0);

  return (
    <div className={`admin-schema${allOk ? " is-ok" : loading ? "" : " is-bad"}`}>
      <div className="admin-schema-head">
        <span className="admin-schema-ttl">
          {loading ? "Running checks…" : allOk ? "✓ All systems go" : `⚠ ${issues} check${issues === 1 ? "" : "s"} need attention`}
        </span>
        {live && <button className="linkbtn" onClick={() => void runSchema()} disabled={loading}>Re-check</button>}
      </div>

      <div className="sys-groups">
        <div className="sys-group">
          <div className="sys-group-ttl">Runtime</div>
          <ul className="admin-schema-list">{runtime.map((c) => <StatusRow key={c.label} {...c} />)}</ul>
        </div>
        <div className="sys-group">
          <div className="sys-group-ttl">Game engines · today</div>
          <ul className="admin-schema-list">{engines.map((c) => <StatusRow key={c.label} {...c} revealed={reveal} onReveal={() => setReveal(true)} />)}</ul>
        </div>
        <div className="sys-group">
          <div className="sys-group-ttl">Backend schema</div>
          <ul className="admin-schema-list">
            {!live ? (
              <li className="is-muted">Local-only build — no backend to check.</li>
            ) : schema === null ? (
              <li className="is-muted">Checking…</li>
            ) : (
              schema.map((r) => {
                if (r.rows === null) return <li key={r.file} className="is-bad">✗ <b>{r.label}</b> — <code>{r.file}</code> not applied ({r.error})</li>;
                const bad = r.rows.filter(([, v]) => v === false).map(([k]) => k);
                const meta = r.rows.filter(([, v]) => typeof v === "number").map(([k, v]) => `${v} ${k}`).join(" · ");
                return bad.length === 0
                  ? <li key={r.file} className="is-ok">✓ <b>{r.label}</b> <code>{r.file}</code>{meta && <span className="sys-detail"> — {meta}</span>}</li>
                  : <li key={r.file} className="is-bad">✗ <b>{r.label}</b> — missing: {bad.join(", ")}</li>;
              })
            )}
          </ul>
        </div>
      </div>
      {live && schemaBad.length > 0 && (
        <p className="admin-schema-hint">Run the flagged file(s) in the Supabase SQL editor (safe to re-run), then re-check.</p>
      )}
    </div>
  );
}

/** Lineage sandbox: a free-play instance (never the real daily, never persisted)
 *  with the scope/resolution/assist levers, reroll, and autosolve. */
function LineageBench({ tree }: { tree: Tree }) {
  // "free" from the start so this instance never reads or writes daily progress.
  const g = useGame(null, "free");
  const over = g.status !== "playing";
  const answer = g.answerId ? tree.byId.get(g.answerId) : null;
  if (!g.answerId || !answer) return <p className="empty">Drawing a specimen…</p>;
  return (
    <>
      <div className="playtest" role="region" aria-label="Playtest controls">
        <span className="playtest-tag">Test bench</span>
        <button className="playtest-btn" onClick={g.newRandom}>🎲 New specimen</button>
        <button className="playtest-btn" onClick={() => g.submit(answer.sciName)} disabled={over}>✓ Autosolve</button>
        <button className="playtest-btn" onClick={g.giveUp} disabled={over}>Reveal answer</button>
        <span className="playtest-note">Not recorded</span>
      </div>
      <SettingsPanel config={g.config} onScope={g.setScope} onWinWithin={g.setWinWithin} assist={g.assist} onAssist={g.setAssist} onRandomize={g.randomizeSettings} />
      {g.guesses.length === 0 && g.hintIds.length === 0 && !over ? (
        <p className="empty">Guess a species, or a group like <em>owls</em> to scout. Autosolve jumps to the win.</p>
      ) : (
        <Cladogram tree={tree} scopeRootId={g.config.scopeRootId} results={g.guesses} answerId={g.answerId} hintIds={g.hintIds} revealed={over} />
      )}
      {over && <ResultCard tree={tree} answer={answer} />}
      <div className="playbar">
        <GuessInput tree={tree} config={g.config} disabled={over} onSubmit={g.submit} onOutOfSetGuess={g.submitGraft} focusCladeId={g.assist ? g.focusCladeId : null} guesses={g.guesses} isRuledOut={g.isRuledOut} onRuleOut={g.toggleRuledOut} />
        <div className="errline">{g.error}</div>
        {!over && g.ruledOutCount > 0 && (
          <div className="ruledline">
            <span>Crossed off: <b>{g.ruledOutCount}</b></span>
            <button className="linkbtn" onClick={g.clearRuledOut}>Clear</button>
          </div>
        )}
        <div className="subactions">
          {!over && (
            <button className="linkbtn" onClick={g.revealHint} disabled={!g.canHint}>
              {g.hintState === "exhausted" ? "Nothing left to reveal" : g.hintState === "spent" ? "No hint left" : "Hint: reveal next branch"}
            </button>
          )}
          {!over && <button className="linkbtn" onClick={g.newRandom}>New random specimen</button>}
        </div>
      </div>
    </>
  );
}

/** Play the daily games right here for testing: force a difficulty, deal fresh
 *  boards, autosolve. Nothing played here is recorded to stats or the leaderboard,
 *  so the real dailies and standings stay untouched. */
function TestBench({ tree, richTree }: { tree: Tree; richTree: Tree }) {
  const [game, setGame] = useState<"lineage" | "kinship" | "branches" | "mosaic">("kinship");
  const [cleared, setCleared] = useState(false);
  const resetToday = () => {
    clearDailyProgress();
    clearStoredRuledOut();
    clearGridProgress();
    clearBranchesProgress();
    setCleared(true);
    setTimeout(() => setCleared(false), 2200);
  };
  return (
    <div className="admin-testbench">
      <div className="admin-testbench-head">
        <div>
          <div className="admin-testbench-ttl">Test bench</div>
          <p className="admin-testbench-hint">
            Play any game here as much as you want: set difficulty (or scope / resolution /
            assist for Lineage), deal fresh boards, or autosolve to jump to the end state.
            Nothing here is recorded.
          </p>
        </div>
        <button className="linkbtn" onClick={resetToday}>
          {cleared ? "cleared ✓ — reload the site" : "Reset today’s saved progress"}
        </button>
      </div>
      <div className="admin-testbench-tabs" role="tablist" aria-label="Test which game">
        <button role="tab" aria-selected={game === "lineage"} className={`lb-seg${game === "lineage" ? " is-on" : ""}`} onClick={() => setGame("lineage")}>🧬 Lineage</button>
        <button role="tab" aria-selected={game === "kinship"} className={`lb-seg${game === "kinship" ? " is-on" : ""}`} onClick={() => setGame("kinship")}>🧩 Kinship</button>
        <button role="tab" aria-selected={game === "branches"} className={`lb-seg${game === "branches" ? " is-on" : ""}`} onClick={() => setGame("branches")}>🌿 Branches</button>
        <button role="tab" aria-selected={game === "mosaic"} className={`lb-seg${game === "mosaic" ? " is-on" : ""}`} onClick={() => setGame("mosaic")}>🖼 Mosaic</button>
      </div>
      <ErrorBoundary key={game} label={`${game} test bench`}>
        <div className="gameview admin-testbench-stage" data-game={game}>
          {game === "lineage" ? <LineageBench tree={tree} />
            : game === "kinship" ? <GridGame tree={richTree} sandbox />
            : game === "branches" ? <BranchesGame tree={richTree} sandbox />
            // Mosaic runs on the BASE tree: its pool is fame-filtered species with photographs,
            // and the augment's leaves have neither the views nor the images.
            : <MosaicGame tree={tree} sandbox />}
        </div>
      </ErrorBoundary>
    </div>
  );
}

const GAME_META: Record<Game, { icon: string; label: string }> = {
  lineage: { icon: "🧬", label: "Lineage" },
  kinship: { icon: "🧩", label: "Kinship" },
  branches: { icon: "🌿", label: "Branches" },
  mosaic: { icon: "🖼️", label: "Mosaic" },
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = (n: number) => String(n).padStart(2, "0");

type PinCellState = "blank" | "past" | "empty" | "partial" | "stale" | "full";

/** What one day serves for all three games — reads the FROZEN pin (what players
 *  will actually see), falling back to the freshly computed puzzle for unpinned
 *  dates. Admin-only, so it's fine that it reveals answers. */
function DayInspector({ tree, richTree, date, versions, onClose }: { tree: Tree; richTree: Tree; date: string; versions?: Partial<Record<Game, number>>; onClose: () => void }) {
  const cur = useMemo(() => currentVersions(), []);
  const [data, setData] = useState<{ lineage: LineagePuzzle | null; kinship: KinshipPuzzle | null; branches: BranchesPuzzle | null; mosaic: MosaicPuzzle | null } | null>(null);
  const [source, setSource] = useState<Record<Game, "pinned" | "preview">>({ lineage: "preview", kinship: "preview", branches: "preview", mosaic: "preview" });

  useEffect(() => {
    let alive = true;
    setData(null);
    (async () => {
      const [l, k, b, m] = await Promise.all([
        fetchPinnedPuzzle("lineage", date),
        fetchPinnedPuzzle("kinship", date),
        fetchPinnedPuzzle("branches", date),
        fetchPinnedPuzzle("mosaic", date),
      ]);
      if (!alive) return;
      setSource({
        lineage: l ? "pinned" : "preview",
        kinship: k ? "pinned" : "preview",
        branches: b ? "pinned" : "preview",
        mosaic: m ? "pinned" : "preview",
      });
      setData({
        lineage: l ?? computePuzzle("lineage", tree, date),
        kinship: k ?? computePuzzle("kinship", richTree, date),
        branches: b ?? computePuzzle("branches", richTree, date),
        // Base tree, like Lineage: Mosaic's pool is fame-filtered species with a usable
        // photograph, and the augment's leaves have neither. The preview also skips the
        // pin-time avoider, so an unpinned date can show an animal the real pin will not.
        mosaic: m ?? computePuzzle("mosaic", tree, date),
      });
    })();
    return () => { alive = false; };
  }, [tree, richTree, date]);

  // Names come from the rich tree (a superset) so augment species on Kinship/Branches
  // boards resolve, not just base taxa.
  const nm = (id: string) => richTree.byId.get(id)?.common ?? richTree.byId.get(id)?.sciName ?? id;
  // A group clade as the board named it on its day (frozen into the pin), else as the tree
  // names it now: an old board stays readable after its clades are renamed or dropped.
  const cl = (p: KinshipPuzzle | BranchesPuzzle, id: string) => p.names?.[id]?.common ?? p.names?.[id]?.sci ?? nm(id);
  const weekday = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  const tier = data?.lineage?.tier ?? data?.kinship?.tier ?? data?.branches?.tier ?? data?.mosaic?.tier ?? null;

  const tag = (g: Game) => {
    const v = versions?.[g];
    const stale = v != null && v < cur[g];
    return (
      <span className={`admin-day-tag${source[g] === "pinned" ? (stale ? " is-stale" : " is-pinned") : " is-preview"}`}>
        {source[g] === "pinned" ? `pinned v${v ?? "?"}${stale ? " · stale" : ""}` : "preview (unpinned)"}
      </span>
    );
  };

  return (
    <div className="admin-day">
      <div className="admin-day-head">
        <span>№{dailyNumber(date)} · {date} · {weekday}{tier != null && <> · tier {tier}</>}</span>
        <button className="stats-close" onClick={onClose} aria-label="Close day">×</button>
      </div>
      {!data ? (
        <p className="admin-testbench-hint">Loading…</p>
      ) : (
        <div className="admin-day-games">
          <div className="admin-day-game">
            <div className="admin-day-gttl">🧬 Lineage {tag("lineage")}</div>
            {data.lineage ? (
              <div className="admin-day-body">
                <b>{nm(data.lineage.answerId)}</b>
                <span className="admin-day-meta">
                  {scopeLabel(data.lineage.scopeRootId)} · {resLabel(data.lineage.winWithin)} · {data.lineage.assist ? "assist on" : "no assist"}
                </span>
              </div>
            ) : <div className="admin-day-body is-none">no puzzle</div>}
          </div>

          <div className="admin-day-game">
            <div className="admin-day-gttl">🧩 Kinship {tag("kinship")}</div>
            {data.kinship ? (
              <div className="admin-day-body">
                {data.kinship.groups.map((grp) => (
                  <div key={grp.cladeId} className="admin-day-group">
                    <span className={`admin-day-glbl lvl-${grp.level}`}>{cl(data.kinship!, grp.cladeId)}</span>
                    <span className="admin-day-members">{grp.memberIds.map(nm).join(" · ")}</span>
                  </div>
                ))}
              </div>
            ) : <div className="admin-day-body is-none">no puzzle</div>}
          </div>

          <div className="admin-day-game">
            <div className="admin-day-gttl">🌿 Branches {tag("branches")}</div>
            {data.branches ? (
              <div className="admin-day-body">
                <span className="admin-day-meta">Region: {cl(data.branches, data.branches.rootId)} · {data.branches.slotIds.length} to place · {data.branches.anchorIds.length} prefilled</span>
                {data.branches.groupIds.map((gid, i) => {
                  const slot = data.branches!.slotIds[i];
                  return (
                    <div key={gid} className="admin-day-group">
                      <span className="admin-day-glbl">{cl(data.branches!, gid)}</span>
                      <span className="admin-day-members">place <b>{slot ? nm(slot) : "—"}</b></span>
                    </div>
                  );
                })}
                {data.branches.anchorIds.length > 0 && (
                  <span className="admin-day-meta">Prefilled in tree: {data.branches.anchorIds.map(nm).join(" · ")}</span>
                )}
              </div>
            ) : <div className="admin-day-body is-none">no puzzle</div>}
          </div>

          <div className="admin-day-game">
            <div className="admin-day-gttl">🖼️ Mosaic {tag("mosaic")}</div>
            {data.mosaic ? (
              <div className="admin-day-body">
                <b>{nm(data.mosaic.answerId)}</b>
                {/* The overlap this is here to catch: Mosaic's answer sitting on one of the
                    other two boards the same day. The pin-time avoider prevents it, so a hit
                    here means the pin was written without one. */}
                {(data.kinship?.tiles.includes(data.mosaic.answerId) ||
                  data.branches?.leafIds.includes(data.mosaic.answerId) ||
                  data.branches?.tray.includes(data.mosaic.answerId)) && (
                  <span className="admin-day-meta is-none">also on another board today</span>
                )}
              </div>
            ) : <div className="admin-day-body is-none">no puzzle</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Pin manager: a coverage calendar of every future daily (which games are pinned,
 *  and whether at the current generator version) plus a bulk re-pin over a chosen
 *  horizon. Re-pin only ever writes FUTURE dates through pin_puzzle() — the past is
 *  frozen server-side — so it's the safe in-app equivalent of `npm run pin`. */
function PinManager({ tree, richTree }: { tree: Tree; richTree: Tree }) {
  const live = isSupabaseConfigured;
  const today = todayKey();
  const cur = useMemo(() => currentVersions(), []);
  const [index, setIndex] = useState<PinnedDay[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [days, setDays] = useState(730);
  const [games, setGames] = useState<Game[]>([...GAMES]);
  const [running, setRunning] = useState(false);
  const [prog, setProg] = useState<RepinProgress | null>(null);
  const [result, setResult] = useState<RepinProgress | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!live) return;
    setLoading(true);
    setIndex(await fetchPinnedIndex());
    setLoading(false);
  }, [live]);
  useEffect(() => { load(); }, [load]);

  const byDate = useMemo(() => {
    const m = new Map<string, PinnedDay>();
    for (const d of index ?? []) m.set(d.date, d);
    return m;
  }, [index]);

  // Coverage stats over FUTURE pinned days (the only re-pinnable ones).
  const stats = useMemo(() => {
    const stale: Record<Game, number> = { lineage: 0, kinship: 0, branches: 0, mosaic: 0 };
    const missing: Record<Game, number> = { lineage: 0, kinship: 0, branches: 0, mosaic: 0 };
    let future = 0;
    let lastDate = "";
    for (const d of index ?? []) {
      if (d.date <= today) continue;
      future++;
      lastDate = d.date;
      for (const g of GAMES) {
        const v = d.versions[g];
        if (v == null) missing[g]++;
        else if (v < cur[g]) stale[g]++;
      }
    }
    return { future, stale, missing, lastDate };
  }, [index, today, cur]);

  const cellState = useCallback((date: string): PinCellState => {
    if (date <= today) return "past";
    const d = byDate.get(date);
    const pinned = GAMES.filter((g) => d?.versions[g] != null);
    if (pinned.length === 0) return "empty";
    if (pinned.length < GAMES.length) return "partial";
    return GAMES.some((g) => (d!.versions[g] ?? 0) < cur[g]) ? "stale" : "full";
  }, [byDate, today, cur]);

  // Month rows spanning today → the horizon end, each a strip of day cells.
  const months = useMemo(() => {
    const end = new Date(`${today}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + days);
    const out: { y: number; m: number }[] = [];
    const start = new Date(`${today}T00:00:00Z`);
    for (let y = start.getUTCFullYear(), m = start.getUTCMonth(); ;) {
      out.push({ y, m });
      if (y === end.getUTCFullYear() && m === end.getUTCMonth()) break;
      if (++m > 11) { m = 0; y++; }
      if (out.length > 60) break; // safety
    }
    return out;
  }, [today, days]);

  const toggleGame = (g: Game) =>
    setGames((sel) => {
      const next = sel.includes(g) ? sel.filter((x) => x !== g) : [...sel, g];
      return GAMES.filter((x) => next.includes(x)); // keep canonical order
    });

  const run = async () => {
    if (!games.length) return;
    // Counted, not spelled out: this read "all three games" while GAMES.length was the test,
    // so selecting all four asked to re-pin "all three".
    const who = games.length === GAMES.length ? `all ${GAMES.length} games` : games.map((g) => GAME_META[g].label).join(", ");
    if (!window.confirm(
      `Re-pin ${who} for the next ${days} days with the CURRENT logic?\n\n` +
        `Only future (unplayed) dates are written — today and the past stay frozen. ` +
        `Safe to re-run if interrupted.`
    )) return;
    setRunning(true);
    setResult(null);
    setProg({ done: 0, total: 0, failed: 0 });
    const res = await repinFuture(tree, { days, games, richTree, onProgress: setProg });
    setResult(res);
    setRunning(false);
    await load();
  };

  const verTip = (date: string) => {
    const d = byDate.get(date);
    return `${date}\n` + GAMES.map((g) => `${GAME_META[g].icon} v${d?.versions[g] ?? "–"}`).join("  ");
  };

  return (
    <div className="admin-pins">
      <div className="admin-pins-head">
        <div className="admin-testbench-ttl">Pinned puzzles</div>
        <button className="linkbtn" onClick={load} disabled={loading || !live}>{loading ? "loading…" : "Refresh"}</button>
      </div>
      {!live ? (
        <p className="admin-testbench-hint">Backend not configured — nothing to pin.</p>
      ) : (
        <>
          <p className="admin-testbench-hint">
            Generators now at {GAMES.map((g) => `${GAME_META[g].icon} v${cur[g]}`).join(" · ")}. A future day
            shown amber is pinned at an older version and would still serve the old board until re-pinned.
          </p>

          <div className="admin-pins-stats">
            <span><b>{stats.future}</b> future days pinned{stats.lastDate && <> · through {stats.lastDate}</>}</span>
            {GAMES.map((g) => {
              const bad = stats.stale[g] + stats.missing[g];
              return (
                <span key={g} className={bad ? "is-warn" : "is-ok"}>
                  {GAME_META[g].icon} {bad ? `${stats.stale[g]} stale${stats.missing[g] ? `, ${stats.missing[g]} missing` : ""}` : "all current"}
                </span>
              );
            })}
          </div>

          <div className="admin-pins-cal">
            {months.map(({ y, m }) => {
              const dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
              return (
                <div className="pin-cal-row" key={`${y}-${m}`}>
                  <span className="pin-cal-mlbl">{MONTHS[m]} ’{String(y).slice(2)}</span>
                  <div className="pin-cal-days">
                    {Array.from({ length: 31 }, (_, i) => {
                      const day = i + 1;
                      if (day > dim) return <span key={i} className="pin-cell is-blank" />;
                      const date = `${y}-${pad2(m + 1)}-${pad2(day)}`;
                      return (
                        <button
                          key={i}
                          type="button"
                          className={`pin-cell is-${cellState(date)}${selected === date ? " is-sel" : ""}`}
                          title={verTip(date)}
                          aria-label={`${date} puzzles`}
                          onClick={() => setSelected((s) => (s === date ? null : date))}
                        />
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="admin-pins-legend">
            <span><i className="pin-cell is-full" /> current</span>
            <span><i className="pin-cell is-stale" /> stale (old version)</span>
            <span><i className="pin-cell is-partial" /> partial</span>
            <span><i className="pin-cell is-empty" /> unpinned</span>
            <span><i className="pin-cell is-past" /> frozen (today/past)</span>
            <span className="admin-pins-legend-hint">· click any day to inspect its puzzles</span>
          </div>

          {selected && (
            <DayInspector tree={tree} richTree={richTree} date={selected} versions={byDate.get(selected)?.versions} onClose={() => setSelected(null)} />
          )}

          <div className="admin-pins-controls">
            <label className="admin-pins-days">
              Horizon
              <input type="number" min={1} max={1460} value={days} disabled={running}
                onChange={(e) => setDays(Math.max(1, Math.min(1460, Number(e.target.value) || 1)))} />
              days
            </label>
            <div className="admin-pins-games">
              {GAMES.map((g) => (
                <label key={g} className={`admin-pins-gtog${games.includes(g) ? " is-on" : ""}`}>
                  <input type="checkbox" checked={games.includes(g)} disabled={running} onChange={() => toggleGame(g)} />
                  {GAME_META[g].icon} {GAME_META[g].label}
                </label>
              ))}
            </div>
            <button className="admin-rand" onClick={run} disabled={running || !games.length}>
              {running ? "Re-pinning…" : "Re-pin future"}
            </button>
          </div>

          {running && prog && (
            <div className="admin-pins-prog">
              <div className="admin-pins-bar"><span style={{ width: `${prog.total ? (prog.done / prog.total) * 100 : 0}%` }} /></div>
              <span>{prog.done} / {prog.total}{prog.failed ? ` · ${prog.failed} failed` : ""}</span>
            </div>
          )}
          {!running && result && (
            <p className={`admin-pins-done${result.failed ? " is-warn" : ""}`}>
              {result.failed
                ? `Wrote ${result.done - result.failed}/${result.total}, ${result.failed} failed — re-run to retry the rest.`
                : `✓ Re-pinned ${result.done} rows.`}
            </p>
          )}
        </>
      )}
    </div>
  );
}

// Each game's chart colour matches its accent used across the app (see the
// [data-game] rules in index.css): lineage green, kinship teal, branches gold.
// These read fine as three SEPARATE single-series facets (identity also carried
// by each facet's icon+label title); they deliberately are NOT drawn as three
// overlapping lines, where green↔teal sit too close to tell apart.
const GAME_COLOR: Record<Game, string> = {
  lineage: "var(--brass)",
  kinship: "var(--cold)",
  branches: "var(--vermilion)",
  mosaic: "var(--indigo)",
};

const RANGES = [7, 30, 90] as const;
type Range = (typeof RANGES)[number];

const shortDate = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** One game's daily-plays sparkline: a 2px line over a faint area fill, baseline
 *  at zero, a marker + direct label on the latest point, and a crosshair at the
 *  hovered day. Shares its y-scale (`max`) and hovered index with its siblings so
 *  the three facets are height-comparable and hover-aligned. */
function MiniChart({
  values, color, max, hover, onHover, startAt = 0,
}: {
  values: number[]; color: string; max: number; hover: number | null; onHover: (i: number | null) => void;
  /** Index before which there's no data (not zero data) — the line starts here and
   *  a dashed marker shows the boundary. Used when a series began mid-window. */
  startAt?: number;
}) {
  const W = 600, H = 60, PAD = 6;
  const n = values.length;
  const from = Math.max(0, Math.min(startAt, n - 1));
  const x = (i: number) => (n <= 1 ? W / 2 : PAD + (i / (n - 1)) * (W - 2 * PAD));
  const y = (v: number) => H - PAD - (v / max) * (H - 2 * PAD);
  const line = values
    .slice(from)
    .map((v, k) => `${k === 0 ? "M" : "L"}${x(from + k).toFixed(1)} ${y(v).toFixed(1)}`)
    .join(" ");
  const area = `${line} L${x(n - 1).toFixed(1)} ${H - PAD} L${x(from).toFixed(1)} ${H - PAD} Z`;
  const last = n - 1;
  const active = hover ?? last;

  return (
    <svg className="an-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none"
         role="img" aria-hidden="true" onMouseLeave={() => onHover(null)}>
      <path d={area} fill={color} opacity={0.12} />
      <path d={line} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke"
            strokeLinejoin="round" strokeLinecap="round" />
      {/* crosshair at the hovered (or latest) day */}
      <line x1={x(active)} y1={PAD} x2={x(active)} y2={H - PAD}
            stroke={color} strokeWidth={1} opacity={0.35} vectorEffect="non-scaling-stroke" />
      {active >= from && <circle cx={x(active)} cy={y(values[active])} r={3.5} fill={color} vectorEffect="non-scaling-stroke" />}
      {/* where this series starts, when it began mid-window */}
      {from > 0 && (
        <line x1={x(from)} y1={0} x2={x(from)} y2={H} stroke={color} strokeWidth={1} strokeDasharray="2 3"
              opacity={0.5} vectorEffect="non-scaling-stroke" />
      )}
      {/* invisible per-day hit targets driving the shared hover index */}
      {values.map((_, i) => (
        <rect key={i} x={x(i) - (W / n) / 2} y={0} width={W / n} height={H} fill="transparent"
              onMouseEnter={() => onHover(i)} />
      ))}
    </svg>
  );
}

/** Admin analytics: how many dailies were finished over a window.
 *  Two sources, deliberately kept apart:
 *   • daily_plays() (plays.sql) — EVERY finished daily, signed in or not, from the
 *     anonymous counters. The headline number, but spoofable by anyone.
 *   • daily_activity() (analytics.sql) — the signed-in players the boards can see.
 *     A floor, but auth-gated and trustworthy, so it's the sanity check.
 *  Small multiples (one per game) + today's tiles + a data table. */
function Analytics() {
  const live = isSupabaseConfigured;
  const today = todayKey();
  const [range, setRange] = useState<Range>(30);
  // undefined = still loading, null = RPC missing (migration not run), [] = no plays.
  const [rows, setRows] = useState<ActivityRow[] | null | undefined>(undefined);
  const [playRows, setPlayRows] = useState<PlayCountRow[] | null | undefined>(undefined);
  // Which population to chart: every finished daily (anonymous counters) or just
  // the signed-in players the boards can see.
  const [source, setSource] = useState<"all" | "signed">("all");
  const [loading, setLoading] = useState(live);
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  // `range` calendar days ending today (inclusive), as YYYY-MM-DD in UTC — matches
  // the pin calendar's date maths and puzzle_date's semantics.
  const dates = useMemo(() => {
    const out: string[] = [];
    const end = new Date(`${today}T00:00:00Z`);
    for (let i = range - 1; i >= 0; i--) {
      const d = new Date(end);
      d.setUTCDate(end.getUTCDate() - i);
      out.push(d.toISOString().slice(0, 10));
    }
    return out;
  }, [today, range]);

  const load = useCallback(async () => {
    if (!live) { setLoading(false); return; }
    setLoading(true);
    const from = dates[0];
    const to = dates[dates.length - 1];
    // Independent: plays.sql may not be run yet while analytics.sql is (or vice
    // versa), and each side renders whatever it has.
    const [act, plays] = await Promise.all([fetchDailyActivity(from, to), fetchDailyPlays(from, to)]);
    setRows(act);
    setPlayRows(plays);
    setLoading(false);
  }, [live, dates]);
  useEffect(() => { void load(); }, [load]);

  // Align returned rows onto the full date list (gaps → 0), per game.
  const byGame = useMemo(() => {
    const idx = new Map(dates.map((d, i) => [d, i]));
    const out: Record<Game, { played: number[]; solved: number[] }> = {
      lineage: { played: Array(dates.length).fill(0), solved: Array(dates.length).fill(0) },
      kinship: { played: Array(dates.length).fill(0), solved: Array(dates.length).fill(0) },
      branches: { played: Array(dates.length).fill(0), solved: Array(dates.length).fill(0) },
      mosaic: { played: Array(dates.length).fill(0), solved: Array(dates.length).fill(0) },
    };
    for (const r of rows ?? []) {
      const i = idx.get(r.day);
      if (i == null || !out[r.game]) continue;
      out[r.game].played[i] = r.played;
      out[r.game].solved[i] = r.solved;
    }
    return out;
  }, [rows, dates]);

  // Anonymous counters, aligned onto the same date list. Kept separate from
  // `byGame` because the two sources measure different populations.
  const playsByGame = useMemo(() => {
    const idx = new Map(dates.map((d, i) => [d, i]));
    const zero = () => Array(dates.length).fill(0) as number[];
    const out: Record<Game, { plays: number[]; solves: number[]; signedIn: number[] }> = {
      lineage: { plays: zero(), solves: zero(), signedIn: zero() },
      kinship: { plays: zero(), solves: zero(), signedIn: zero() },
      branches: { plays: zero(), solves: zero(), signedIn: zero() },
      mosaic: { plays: zero(), solves: zero(), signedIn: zero() },
    };
    for (const r of playRows ?? []) {
      const i = idx.get(r.day);
      if (i == null || !out[r.game]) continue;
      out[r.game].plays[i] = r.plays;
      out[r.game].solves[i] = r.solves;
      out[r.game].signedIn[i] = r.signedIn;
    }
    return out;
  }, [playRows, dates]);

  const hasPlays = !!playRows?.length;
  // Which population the chart shows. "all" needs the anonymous counters, so it
  // falls back to "signed" until plays.sql has recorded something.
  const mode = hasPlays && source === "all" ? "all" : "signed";
  const series = useCallback(
    (g: Game) => (mode === "all" ? playsByGame[g].plays : byGame[g].played),
    [mode, playsByGame, byGame]
  );
  const solvedSeries = (g: Game) => (mode === "all" ? playsByGame[g].solves : byGame[g].solved);

  // Anonymous counting started mid-history, so in "all" mode the days before it
  // hold no data rather than zero plays. Index into `dates`, or 0 if the whole
  // window is after the start.
  const startAt = useMemo(() => {
    if (mode !== "all") return 0;
    const i = dates.findIndex((d) => d >= PLAY_COUNT_SINCE);
    return i <= 0 ? 0 : i;
  }, [mode, dates]);

  // Shared y-scale across the three facets so heights compare directly.
  const max = useMemo(() => Math.max(1, ...GAMES.flatMap((g) => series(g))), [series]);

  const active = hover ?? dates.length - 1;
  const activeDate = dates[active];
  const noDataYet = mode === "all" && active < startAt;
  const rangeTotal = (g: Game) => series(g).reduce((a, b) => a + b, 0);

  if (!live) {
    return <div className="admin-activity"><p className="admin-testbench-hint">Backend not configured — no play data to show.</p></div>;
  }

  return (
    <div className="admin-activity">
      <div className="admin-activity-head">
        <div>
          <div className="admin-testbench-ttl">Daily plays</div>
          <p className="admin-testbench-hint">
            {playRows === null
              ? "Signed-in players who show on the public boards. Run plays.sql in the Supabase SQL editor to also count signed-out plays."
              : !hasPlays
                ? "Anonymous counters are live but haven’t recorded a finish yet. Showing signed-in players meanwhile."
                : mode === "all"
                  ? `Every finished daily, from the anonymous counters, which start ${shortDate(PLAY_COUNT_SINCE)}. No identifier behind them, so these are finishes rather than people (a signed-out player on two devices counts twice) and anyone can inflate them. Signed-in finishes are deduplicated per device from ${shortDate(PLAY_DEDUPE_SINCE)}; before that a second device counted again, so earlier signed-in counts read high.`
                  : "Signed-in players who show on the public boards. Auth-gated, so this is the trustworthy floor under the “All” number."}
          </p>
        </div>
        <div className="an-controls">
          {hasPlays && (
            <div className="lb-seg-group" role="group" aria-label="Which plays to count">
              <button className={`lb-seg${mode === "all" ? " is-on" : ""}`} onClick={() => setSource("all")}>All</button>
              <button className={`lb-seg${mode === "signed" ? " is-on" : ""}`} onClick={() => setSource("signed")}>Signed in</button>
            </div>
          )}
          <div className="lb-seg-group" role="group" aria-label="Time range">
            {RANGES.map((r) => (
              <button key={r} className={`lb-seg${range === r ? " is-on" : ""}`} onClick={() => setRange(r)}>{r}d</button>
            ))}
          </div>
          <button className="linkbtn" onClick={() => void load()} disabled={loading}>{loading ? "loading…" : "Refresh"}</button>
        </div>
      </div>

      {rows === null && playRows === null ? (
        <p className="admin-schema-hint">Analytics backend not found — run <code>analytics.sql</code> (and <code>plays.sql</code>) in the Supabase SQL editor, then Refresh.</p>
      ) : loading && rows === undefined ? (
        <p className="admin-testbench-hint">Loading…</p>
      ) : (
        <>
          <div className="an-readout">
            <span className="an-readout-date">{shortDate(activeDate)}{activeDate === today ? " · today" : ""}</span>
            {GAMES.map((g) => (
              <span key={g} className="an-readout-game">
                <i className="an-dot" style={{ background: GAME_COLOR[g] }} />
                {noDataYet ? (
                  <>{GAME_META[g].icon} <span className="sys-detail">not counted yet</span></>
                ) : (
                  <>
                    {GAME_META[g].icon} <b>{series(g)[active]}</b> played · {solvedSeries(g)[active]} solved
                    {/* The counter's OWN signed-in tally — a real subset of its plays.
                        NOT daily_activity()'s number, which counts a different
                        population (games rows) and can exceed the counter's total,
                        which just reads as a contradiction. Use the toggle to compare
                        the two sources. */}
                    {mode === "all" && <>{" · "}<span className="sys-detail">{playsByGame[g].signedIn[active]} signed in</span></>}
                  </>
                )}
              </span>
            ))}
          </div>

          <div className="an-facets">
            {GAMES.map((g) => (
              <div key={g} className="an-facet">
                <div className="an-facet-head">
                  <span className="an-facet-ttl">{GAME_META[g].icon} {GAME_META[g].label}</span>
                  <span className="an-facet-total">{rangeTotal(g)} plays · {range}d</span>
                </div>
                <MiniChart values={series(g)} color={GAME_COLOR[g]} max={max} hover={hover} onHover={setHover} startAt={startAt} />
              </div>
            ))}
          </div>

          <div className="an-foot">
            <span className="an-foot-scale">
              peak {max}/day across window
              {mode === "all" && startAt > 0 && ` · counting since ${shortDate(PLAY_COUNT_SINCE)}`}
            </span>
            <button className="linkbtn" onClick={() => setShowTable((s) => !s)}>{showTable ? "hide data" : "show data"}</button>
          </div>

          {showTable && (
            <div className="an-table-wrap">
              <table className="an-table">
                <thead>
                  <tr><th>Date</th>{GAMES.map((g) => <th key={g}>{GAME_META[g].icon} {mode === "all" ? "played / solved / signed in" : "played / solved"}</th>)}</tr>
                </thead>
                <tbody>
                  {dates.map((d, i) => (
                    <tr key={d} className={d === today ? "is-today" : ""}>
                      <td>{shortDate(d)}</td>
                      {GAMES.map((g) => (
                        <td key={g}>
                          {mode === "all" && i < startAt
                            ? "—" /* before counting started: no data, not zero plays */
                            : mode === "all"
                              ? `${series(g)[i]} / ${solvedSeries(g)[i]} / ${playsByGame[g].signedIn[i]}`
                              : `${series(g)[i]} / ${solvedSeries(g)[i]}`}
                        </td>
                      ))}
                    </tr>
                  )).reverse()}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function AdminPanel({ tree }: { tree: Tree }) {
  const live = isSupabaseConfigured;
  // Kinship/Branches generate from the rich tree (base + augment) — the admin bench,
  // day inspector, and pin re-generation must use it so previews and frozen pins
  // match what players see. Lineage keeps the base `tree`. Falls back to base until
  // the augment chunk loads.
  const [richTree, setRichTree] = useState<Tree | null>(null);
  useEffect(() => { loadRichTree().then(setRichTree).catch(() => setRichTree(tree)); }, [tree]);
  const rich = richTree ?? tree;

  // ---- Auth (only relevant when Supabase is configured) ----
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(!live);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [authMsg, setAuthMsg] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaKey, setCaptchaKey] = useState(0);

  useEffect(() => {
    if (!supabase) return;
    // Never hang on "Checking sign-in…": resolve authReady whether getSession
    // succeeds, fails, or stalls (timeout), then fall through to the login form
    // or the panel. onAuthStateChange also flips it (fires an INITIAL_SESSION).
    let settled = false;
    const ready = () => { if (!settled) { settled = true; setAuthReady(true); } };
    supabase.auth
      .getSession()
      .then(({ data }) => setSession(data.session))
      .catch(() => {})
      .finally(ready);
    const t = setTimeout(ready, 3000);
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => { setSession(s); ready(); });
    return () => { clearTimeout(t); sub.subscription.unsubscribe(); };
  }, []);

  const signIn = async () => {
    if (!supabase || !name.trim() || !password) return;
    if (captchaEnabled && !captchaToken) { setAuthMsg("Please complete the CAPTCHA."); return; }
    // Same name→identifier mapping as player sign-in, so the curator logs in with
    // a plain name (no email anywhere).
    const { error } = await supabase.auth.signInWithPassword({
      email: asEmail(name),
      password,
      options: captchaToken ? { captchaToken } : undefined,
    });
    setAuthMsg(error ? error.message : null);
    // Token is single-use — reset the widget whether or not sign-in succeeded.
    setCaptchaToken(null);
    setCaptchaKey((k) => k + 1);
    if (!error) setPassword("");
  };

  // ---- Draft / plan being edited ----
  const [tab, setTab] = useState<"health" | "analytics" | "play" | "pins" | "schedule">("health");
  const [draft, setDraft] = useState<DailyPlan>(live ? {} : loadLocalDraft);
  const [date, setDate] = useState(todayKey());
  const [q, setQ] = useState("");
  const [copied, setCopied] = useState(false);
  // The scheduled species is hidden until clicked, so opening the page (which
  // defaults to today) doesn't spoil the daily. Re-hides when the date changes.
  const [showAnswer, setShowAnswer] = useState(false);

  // When live, seed the editor from the remote plan (reading is public).
  useEffect(() => {
    if (live) fetchRemotePlan().then(setDraft).catch(() => {});
  }, [live]);

  const persistDay = async (d: string, p: DayPlan) => {
    if (!live) return;
    const { error } = isEmptyDay(p) ? await deleteRemoteDay(d) : await saveRemoteDay(d, pickFields(p));
    setSaveErr(error);
  };

  // Patch the current date's override. `persist=false` updates only the local
  // draft (used for per-keystroke fields like the note; persisted on blur).
  const patch = (fields: Partial<DayPlan>, persist = true) => {
    const cur: DayPlan = { ...draft[date] };
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) delete (cur as Record<string, unknown>)[k];
      else (cur as Record<string, unknown>)[k] = v;
    }
    const next = { ...draft, [date]: cur };
    setDraft(next);
    if (live) {
      if (persist) void persistDay(date, cur);
    } else {
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify(cleanPlan(next)));
      } catch {
        /* ignore */
      }
    }
  };

  const rand = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];
  const randomizeSetup = () =>
    patch({
      scopeRootId: rand(SCOPE_PRESETS).id,
      winWithin: rand(RESOLUTION_PRESETS).winWithin,
      assist: Math.random() < 0.5,
      answerId: undefined,
    });
  const randomizeSpecies = () => patch({ answerId: randomAnswerId(tree, merged.config.scopeRootId) });

  const auto = useMemo(() => dailyRules(date), [date]);
  const merged = useMemo(() => resolveDailyRules(date, draft), [date, draft]);
  const dayOverride = draft[date] ?? {};

  const scopeLeaves = useMemo(
    () => leavesUnder(tree, merged.config.scopeRootId),
    [tree, merged.config.scopeRootId]
  );
  const pinned = merged.answerId && tree.byId.has(merged.answerId) ? merged.answerId : null;
  const pinnedInScope = pinned ? scopeLeaves.includes(pinned) : true;
  const answerId = pinned ?? dailyAnswerId(tree, merged.config.scopeRootId, date);
  const answerNode = tree.byId.get(answerId);

  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (needle.length < 2) return [];
    const out = [];
    for (const id of scopeLeaves) {
      const n = tree.byId.get(id);
      if (n && displayName(n).toLowerCase().includes(needle)) out.push(n);
      if (out.length >= 30) break;
    }
    return out;
  }, [q, scopeLeaves, tree]);

  const exportJson = JSON.stringify(cleanPlan(draft), null, 2);
  const overrideDates = Object.keys(cleanPlan(draft)).sort();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(exportJson);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore */
    }
  };

  const Header = (
    <header className="masthead">
      <div className="eyebrow">Curator · behind the scenes</div>
      <h1 className="title">Grebe</h1>
      <div className="subtitle">
        Pick or override the daily puzzle. Suggestions come from the auto-schedule; anything you set
        here wins. <a href="#">← back to game</a>
      </div>
    </header>
  );

  // ---- Login gate (live mode, not signed in) ----
  if (live && authReady && !session) {
    return (
      <div className="wrap admin">
        {Header}
        <div className="admin-login">
          <div className="admin-login-lab">Sign in to edit puzzles</div>
          <p>Only you can change the live daily. Enter your admin name and password.</p>
          <div className="admin-login-fields">
            <input
              type="text"
              autoComplete="username"
              placeholder="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && signIn()}
            />
            <input
              type="password"
              autoComplete="current-password"
              placeholder="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && signIn()}
            />
            <Turnstile key={captchaKey} onToken={setCaptchaToken} />
            <button className="admin-rand" disabled={captchaEnabled && !captchaToken} onClick={signIn}>Sign in</button>
          </div>
          {authMsg && <p className="admin-authmsg is-err">{authMsg}</p>}
        </div>
      </div>
    );
  }
  if (live && !authReady) {
    return <div className="wrap admin">{Header}<p className="empty">Checking sign-in…</p></div>;
  }

  return (
    <div className="wrap admin">
      {Header}

      <div className="admin-statusbar">
        {live ? (
          <>
            <span className="admin-live">● Live</span>
            <span>Changes publish instantly for everyone.</span>
            {session && (
              <button className="linkbtn" onClick={() => { markDeliberateSignOut(); void supabase?.auth.signOut(); }}>
                Sign out ({fromEmail(session.user.email)})
              </button>
            )}
          </>
        ) : (
          <span className="admin-local">◌ Local draft — not published (see export below).</span>
        )}
        {saveErr && <span className="admin-saveerr">Save failed: {saveErr}</span>}
      </div>

      <div className="admin-tabs" role="tablist" aria-label="Admin sections">
        <button role="tab" aria-selected={tab === "health"} className={`admin-tab${tab === "health" ? " is-on" : ""}`} onClick={() => setTab("health")}>🩺 Health</button>
        <button role="tab" aria-selected={tab === "analytics"} className={`admin-tab${tab === "analytics" ? " is-on" : ""}`} onClick={() => setTab("analytics")}>📈 Analytics</button>
        <button role="tab" aria-selected={tab === "play"} className={`admin-tab${tab === "play" ? " is-on" : ""}`} onClick={() => setTab("play")}>🎮 Test bench</button>
        <button role="tab" aria-selected={tab === "pins"} className={`admin-tab${tab === "pins" ? " is-on" : ""}`} onClick={() => setTab("pins")}>📌 Pins</button>
        <button role="tab" aria-selected={tab === "schedule"} className={`admin-tab${tab === "schedule" ? " is-on" : ""}`} onClick={() => setTab("schedule")}>🗓 Schedule</button>
      </div>

      {tab === "health" && <ErrorBoundary label="System health"><SystemHealth tree={tree} richTree={rich} /></ErrorBoundary>}

      {tab === "analytics" && <ErrorBoundary label="Analytics"><Analytics /></ErrorBoundary>}

      {tab === "play" && <ErrorBoundary label="Test bench"><TestBench tree={tree} richTree={rich} /></ErrorBoundary>}

      {tab === "pins" && <ErrorBoundary label="Pinned puzzles"><PinManager tree={tree} richTree={rich} /></ErrorBoundary>}

      {tab === "schedule" && (
      <ErrorBoundary label="Schedule editor">
      <div className="admin-datebar">
        <label htmlFor="admin-date">Date</label>
        <input
          id="admin-date"
          type="date"
          value={date}
          onChange={(e) => { if (e.target.value) { setDate(e.target.value); setShowAnswer(false); } }}
        />
        <span className="admin-daytag">
          #{dailyNumber(date)} · {auto.dayName} · tier {auto.tier} {merged.overridden && <b>· overridden</b>}
        </span>
      </div>

      <div className="admin-preview">
        <div className="admin-preview-lab">This day plays</div>
        <div className="admin-preview-answer">
          {answerNode
            ? (showAnswer
                ? displayName(answerNode)
                : <button className="linkbtn" onClick={() => setShowAnswer(true)}>reveal species</button>)
            : "—"}
          {pinned ? <span className="tag">pinned</span> : <span className="tag auto">auto-pick</span>}
        </div>
        <div className="admin-preview-cfg">
          {scopeLabel(merged.config.scopeRootId)} · {resLabel(merged.config.winWithin)} ·{" "}
          {merged.assist ? "assist on" : "no assist"}
        </div>
        {!pinnedInScope && (
          <div className="admin-warn">⚠ Pinned species is outside the current scope — it won't sit on the tree. Change scope or re-pin.</div>
        )}
      </div>

      <div className="admin-tools">
        <button className="admin-rand" onClick={randomizeSetup}>🎲 Randomize setup</button>
        <button className="admin-rand" onClick={randomizeSpecies}>🎲 Random species</button>
        {!isEmptyDay(dayOverride) && (
          <button
            className="linkbtn"
            onClick={() => patch({ scopeRootId: undefined, winWithin: undefined, assist: undefined, answerId: undefined, note: undefined })}
          >
            Reset day to auto
          </button>
        )}
      </div>

      <div className="admin-grid">
        <div className="admin-field">
          <label>Scope</label>
          <select
            value={dayOverride.scopeRootId ?? ""}
            onChange={(e) => patch({ scopeRootId: e.target.value || undefined })}
          >
            <option value="">Auto — {scopeLabel(auto.config.scopeRootId)}</option>
            {SCOPE_PRESETS.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </div>

        <div className="admin-field">
          <label>Resolution</label>
          <select
            value={dayOverride.winWithin ?? ""}
            onChange={(e) => patch({ winWithin: e.target.value === "" ? undefined : Number(e.target.value) })}
          >
            <option value="">Auto — {resLabel(auto.config.winWithin)}</option>
            {RESOLUTION_PRESETS.map((r) => (
              <option key={r.winWithin} value={r.winWithin}>{r.label}</option>
            ))}
          </select>
        </div>

        <div className="admin-field">
          <label>Difficulty (assist)</label>
          <select
            value={dayOverride.assist === undefined ? "" : dayOverride.assist ? "on" : "off"}
            onChange={(e) =>
              patch({ assist: e.target.value === "" ? undefined : e.target.value === "on" })
            }
          >
            <option value="">Auto — {auto.assist ? "assist on" : "no assist"}</option>
            <option value="off">Hard — no assist</option>
            <option value="on">Focused — assist on</option>
          </select>
        </div>
      </div>

      <div className="admin-field admin-species">
        <label>Pin a species (optional — otherwise the deterministic pick is used)</label>
        <div className="admin-species-row">
          <input
            type="text"
            placeholder="Search within scope by common or Latin name…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button className="admin-rand" onClick={randomizeSpecies} title="Pin a random species in scope">🎲</button>
          {dayOverride.answerId && (
            <button className="linkbtn" onClick={() => patch({ answerId: undefined })}>
              Clear pin (use auto)
            </button>
          )}
        </div>
        {results.length > 0 && (
          <div className="admin-results">
            {results.map((n) => (
              <button
                key={n.id}
                className={`admin-result${dayOverride.answerId === n.id ? " is-on" : ""}`}
                onClick={() => {
                  patch({ answerId: n.id });
                  setQ("");
                }}
              >
                {displayName(n)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="admin-field">
        <label>Note (for you; ignored by the game)</label>
        <input
          type="text"
          value={dayOverride.note ?? ""}
          onChange={(e) => patch({ note: e.target.value || undefined }, false)}
          onBlur={() => live && void persistDay(date, draft[date] ?? {})}
        />
      </div>

      {overrideDates.length > 0 && (
        <div className="admin-list">
          <div className="admin-list-ttl">Scheduled overrides</div>
          {overrideDates.map((d) => (
            <button
              key={d}
              className={`admin-list-item${d === date ? " is-on" : ""}`}
              onClick={() => setDate(d)}
            >
              {d}
            </button>
          ))}
        </div>
      )}

      <div className="admin-export">
        <div className="admin-export-head">
          <span>{live ? "backup / portable copy" : "dailyPlan.json"}</span>
          <button className="share-btn" onClick={copy}>{copied ? "Copied ✓" : "Copy JSON"}</button>
        </div>
        <p className="admin-export-hint">
          {live ? (
            <>Edits are saved to Supabase and live immediately. This JSON is just a portable backup.</>
          ) : (
            <>Your edits apply to <em>your own</em> game (reload to see them). To publish for everyone,
              paste this into <code>src/data/dailyPlan.json</code> and redeploy.</>
          )}
        </p>
        <pre className="admin-export-json">{exportJson}</pre>
      </div>
      </ErrorBoundary>
      )}
    </div>
  );
}
