import React, { useEffect, useState } from "react";
import { useLeague } from "../components/LeagueContext";
import { supabase } from "../utils/supabaseClient";

// p: 1 = always shown, 2 = adds on phone landscape, 3 = wide screens only
const SKATER_COLS = [
  ["gp", "GP", 1], ["goals", "G", 1], ["assists", "A", 1], ["points", "PTS", 1],
  ["ppg_avg", "PTS/G", 3], ["ppg", "PPG", 3], ["shg", "SHG", 3], ["gwg", "GWG", 3],
  ["shots", "SOG", 2], ["sh_pct", "SH%", 3],
  ["chk", "CHK", 2], ["pim", "PIM", 2], ["toi", "TOI", 3], ["toi_avg", "TOI/G", 3],
];
const GOALIE_COLS = [
  ["gp", "GP", 1], ["sv_pct", "SV%", 1], ["gaa", "GA/G", 1], ["shutouts", "SO", 1],
  ["shots_against", "SA", 2], ["saves", "SV", 2], ["goals_against", "GA", 2],
  ["goals", "G", 3], ["assists", "A", 3], ["points", "PTS", 3], ["pim", "PIM", 3],
  ["toi", "TOI", 3], ["toi_avg", "TOI/G", 3],
];
const SKIP = /(^|_)id$|^(lg|season|year|created_at|updated_at|team_code|player_name|pos|hand|toi)$/i;
const GOAL_SELECT = "game_id, playoff_game_id, goal_num, score_type, g_team, goal_player_name, assist_primary_name, assist_secondary_name, goal_player_id, assist_primary_id, assist_secondary_id";
const blank = (v) => v == null || v === "";
// "St. Louis" and "St.Louis" are the same player: compare names without case, accents, spaces or punctuation
const nameKey = (n) => String(n || "").normalize("NFD").toLowerCase().replace(/[^a-z0-9]/g, "");
const POS_ORDER = { F: 0, D: 1, G: 2 };

// League leader markers
const SKATER_LEAD = ["goals", "assists", "points", "ppg_avg", "ppg", "shg", "gwg", "shots", "sh_pct", "chk", "pim", "toi", "toi_avg"];
const GOALIE_LEAD = ["sv_pct", "gaa", "shutouts", "saves"];
const RATES = ["ppg_avg", "sh_pct", "toi_avg", "sv_pct", "gaa"];

const handLabel = (h) =>
  [0, "0", false].includes(h) ? "R" : [1, "1", true].includes(h) ? "L" : h ? String(h).toUpperCase() : "";

// TOI is stored as "MM:SS" or "MM:SS:00"
const toSeconds = (t) => {
  const [m, sec] = String(t || "").split(":").map(Number);
  return (m || 0) * 60 + (sec || 0);
};
const clock = (n) => `${Math.floor(n / 60)}:${String(Math.round(n % 60)).padStart(2, "0")}`.replace(/:60$/, ":59");

async function allPages(makeQuery) {
  let rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await makeQuery().range(from, from + 999);
    if (error) throw error;
    rows = rows.concat(data || []);
    if (!data || data.length < 1000) return rows;
  }
}

// One row per player per game in, one total per team + player out
function aggregate(rows) {
  const out = {}, extra = new Set();
  rows.forEach((r) => {
    if (!r.player_name || !r.team_code) return;
    const t = ((out[r.team_code] ||= {})[r.player_name] ||= { gp: 0, toi: 0 });
    const played = toSeconds(r.toi) > 0 ||
      Object.entries(r).some(([k, v]) => !SKIP.test(k) && Number(v) > 0);
    if (played) t.gp += 1;
    t.toi += toSeconds(r.toi);
    Object.entries(r).forEach(([k, v]) => {
      if (SKIP.test(k) || v === null || v === "" || Number.isNaN(Number(v))) return;
      t[k] = (t[k] || 0) + Number(v);
      extra.add(k);
    });
  });
  return { teams: out, keys: [...extra] };
}

function derive(t, goalie) {
  if (!t || !t.gp) return { gp: 0 };
  const d = { ...t, toi_avg: t.toi / t.gp };
  if (goalie) {
    const sa = t.shots_against || (t.saves || 0) + (t.goals_against || 0);
    d.sv_pct = sa ? (t.saves ?? sa - (t.goals_against || 0)) / sa : null;
    d.gaa = (t.goals_against || 0) / t.gp;
  } else {
    d.ppg_avg = (t.points || 0) / t.gp;
    d.sh_pct = t.shots ? (100 * (t.goals || 0)) / t.shots : null;
  }
  return d;
}

function fmt(key, v, gp) {
  if (!gp) return key === "gp" ? 0 : "—";
  if (v == null) return ["sv_pct", "sh_pct"].includes(key) ? "—" : 0;
  if (key === "toi" || key === "toi_avg") return v ? clock(v) : "—";
  if (key === "sv_pct") return v.toFixed(3).replace(/^0/, "");
  if (key === "gaa" || key === "ppg_avg") return v.toFixed(2);
  if (key === "sh_pct") return v.toFixed(1);
  return v;
}

function findLeaders(teams, keys, goalie) {
  const all = Object.values(teams).flatMap((t) => Object.values(t)).map((t) => derive(t, goalie)).filter((d) => d.gp);
  const work = (d) => (goalie ? d.toi || d.gp : d.gp);
  const min = Math.max(0, ...all.map(work)) * 0.25;
  const best = {};
  keys.forEach((k) => {
    const values = all.filter((d) => !RATES.includes(k) || work(d) >= min)
      .map((d) => d[k]).filter((v) => Number.isFinite(v));
    if (!values.length) return;
    const top = k === "gaa" ? Math.min(...values) : Math.max(...values);
    if (top > 0 || k === "gaa") best[k] = { top, min: RATES.includes(k) ? min : 0, work };
  });
  return best;
}

function StatTable({ title, players, cols, goalie, leaders }) {
  const sortedCls = (k) => (sort.key === k ? " sorted" : "");
  const leads = (k, d) => leaders[k] && d.gp && d[k] === leaders[k].top && leaders[k].work(d) >= leaders[k].min;
  const [sort, setSort] = useState({ key: goalie ? "gp" : "points", dir: -1 });
  if (!players.length) return null;
  const rows = players
    .map((p) => ({ ...p, s: derive(p.totals, goalie) }))
    .sort((a, b) => {
      if (sort.key === "name") return -sort.dir * a.name.localeCompare(b.name);
      const x = a.s[sort.key] ?? -1, y = b.s[sort.key] ?? -1;
      return sort.dir * (x - y) || (POS_ORDER[a.pos] ?? 9) - (POS_ORDER[b.pos] ?? 9) || a.name.localeCompare(b.name);
    });
  const head = (key, label, cls) => (
    <th key={key} className={cls + sortedCls(key)} aria-sort={sort.key === key ? (sort.dir < 0 ? "descending" : "ascending") : "none"}>
      <button onClick={() => setSort({ key, dir: sort.key === key ? -sort.dir : -1 })}>
        {label}{sort.key === key ? (sort.dir < 0 ? " ▼" : " ▲") : ""}
      </button>
    </th>
  );
  return (
    <div className="roster-scroll">
      <table className="ts-table">
        <thead>
          <tr>
            {head("name", title, "col-name")}
            {cols.map(([k, label, p]) => head(k, label, `p${p}`))}
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.name}>
              <td className={"col-name" + sortedCls("name")}>
                {p.pos && <span className={`pos-badge pos-${p.pos}`}>{p.pos}</span>}
                <span className="player">{p.name}</span>
                <span className="hand">{handLabel(p.hand)}</span>
              </td>
              {cols.map(([k, , pr]) => (
                <td key={k} title={leads(k, p.s) ? "League leader" : undefined}
                  className={`p${pr}${k === "points" || k === "sv_pct" ? " key-stat" : ""}${sortedCls(k)}${leads(k, p.s) ? " leader" : ""}`}>
                  {fmt(k, p.s[k], p.s.gp)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─── Team stat strip ──────────────────────────────────────────────────────────
function TeamStatStrip({ stat }) {
  if (!stat) return null;
  const gfg = stat.gp > 0 ? (stat.gf / stat.gp).toFixed(2) : "—";
  const gag = stat.gp > 0 ? (stat.ga / stat.gp).toFixed(2) : "—";
  const items = [
    { label: "RANK", value: stat.season_rank ?? "—", cls: "sv-rank" },
    { label: "W",    value: stat.w   ?? 0, cls: "sv-win"  },
    { label: "L",    value: stat.l   ?? 0, cls: "sv-loss" },
    { label: "T",    value: stat.t   ?? 0 },
    { label: "OTL",  value: stat.otl ?? 0, cls: "sv-loss" },
    { label: "PTS",  value: stat.pts ?? 0, cls: "sv-pts"  },
    { label: "GF",   value: stat.gf  ?? 0 },
    { label: "GA",   value: stat.ga  ?? 0 },
    { label: "GF/G", value: gfg },
    { label: "GA/G", value: gag },
  ];
  return (
    <div className="team-stat-strip">
      {items.map(({ label, value, cls }) => (
        <div key={label} className="tss-item">
          <span className="tss-label">{label}</span>
          <span className={`tss-val ${cls || ""}`}>{value}</span>
        </div>
      ))}
    </div>
  );
}

export default function Teams() {
  const { selectedLeague } = useLeague();
  const [seasons, setSeasons] = useState([]);
  const [season, setSeason] = useState("");
  const [data, setData] = useState(null);
  const [type, setType] = useState("regular");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(new Set());

  useEffect(() => {
    setSeasons([]); setSeason(""); setData(null);
    if (!selectedLeague) return;
    (async () => {
      const { data } = await supabase.from("seasons").select("lg, year").order("year", { ascending: false });
      const list = (data || []).filter((x) => x.lg.startsWith(selectedLeague));
      setSeasons(list);
      if (list.length) setSeason(list[0].lg);
    })();
  }, [selectedLeague]);

  useEffect(() => {
    if (!season) return;
    let stale = false;
    setLoading(true); setError("");
    // Regular season rows are found by lg. Playoff rows are found by playoff game id,
    // because their lg value can't be relied on.
    const playoffGames = allPages(() => supabase.from("playoff_games")
      .select("id, team_code_a, team_code_b, team_a_score, team_b_score").eq("lg", season).order("id"));
    const playoffIds = playoffGames.then((rows) => rows.map((g) => g.id));
    const playoffGoals = playoffIds.then((ids) => ids.length ? allPages(() => supabase.from("game_raw_scoring")
      .select(GOAL_SELECT).in("playoff_game_id", ids).order("id")) : []);
    const regularGoals = allPages(() => supabase.from("game_raw_scoring")
      .select(GOAL_SELECT).eq("season", season).is("playoff_game_id", null).order("id"));
    const stats = async (table) => {
      const query = () => supabase.from(table).select("*")
        .order("game_id").order("playoff_game_id").order("player_name");
      const regular = await allPages(() => query().eq("lg", season).is("playoff_game_id", null));
      const ids = await playoffIds;
      const playoffs = ids.length ? await allPages(() => query().in("playoff_game_id", ids)) : [];
      return regular.concat(playoffs);
    };
    Promise.all([
      allPages(() => supabase.rpc("get_roster_with_attributes", { season_lg: season })),
      stats("game_stats_skaters"),
      stats("game_stats_goalies"),
      allPages(() => supabase.from("games").select("id, home, away, score_home, score_away, ot, mode").eq("lg", season).order("id")),
      playoffGames,
      playoffGoals,
      regularGoals,
    ])
      .then(([roster, skaters, goalies, games, po, goals, regGoals]) => {
        // Drop rows filed under a game their team didn't play in
        const byId = new Map(games.map((g) => [String(g.id), g]));
        const valid = (r) => {
          if (r.playoff_game_id != null) return true;
          const g = byId.get(String(r.game_id));
          return !!g && (r.team_code === g.home || r.team_code === g.away);
        };
        // Identify players by player_master_id, falling back to the name when a row has no id
        const rowId = (r) => r.player_master_id ?? (Number(r.player_id) || null);
        const scorers = ["goal_player", "assist_primary", "assist_secondary"];
        const refs = [
          ...[...roster, ...skaters, ...goalies].map((r) => [r.player_name, rowId(r)]),
          ...[...goals, ...regGoals].flatMap((r) => scorers.map((f) => [r[`${f}_name`], r[`${f}_id`]])),
        ];
        const idsByName = new Map();
        refs.forEach(([name, id]) => {
          if (name && id) idsByName.set(nameKey(name), (idsByName.get(nameKey(name)) || new Set()).add(Number(id)));
        });
        // a name only stands in for an id when it points to exactly one player
        const resolve = (name, id) => {
          const ids = idsByName.get(nameKey(name));
          return Number(id) || (ids?.size === 1 ? [...ids][0] : null);
        };
        // one display name per player, preferring the roster's spelling
        const display = new Map(), taken = new Map(), idOf = new Map();
        const label = (name, rawId) => {
          if (!name) return name;
          const id = resolve(name, rawId), key = id ?? nameKey(name);
          if (!display.has(key)) {
            // keep two different players with the same name apart
            const text = taken.has(nameKey(name)) && id ? `${name} (#${id})` : name;
            taken.set(nameKey(name), key);
            display.set(key, text);
            if (id) idOf.set(text, id);
          }
          return display.get(key);
        };
        const unify = (rows) => rows.map((r) => ({ ...r, player_name: label(r.player_name, rowId(r)) }));
        const unifyGoals = (rows) => rows.map((r) => {
          const out = { ...r };
          scorers.forEach((f) => { out[`${f}_name`] = label(r[`${f}_name`], r[`${f}_id`]); });
          return out;
        });
        roster = unify(roster);
        const keptSkaters = unify(skaters.filter(valid));
        const keptGoalies = unify(goalies.filter(valid));
        goals = unifyGoals(goals);
        regGoals = unifyGoals(regGoals);
        // Players with no position from the roster get it from the player table, by name
        const known = new Set(roster.filter((r) => !blank(r.pos) && !blank(r.hand)).map((r) => r.player_name));
        const missing = [...new Set([...roster, ...keptSkaters, ...keptGoalies].map((r) => r.player_name))]
          .filter((n) => n && !known.has(n));
        const year = seasons.find((x) => x.lg === season)?.year;
        const lookup = (column, values) => {
          const chunks = [];
          for (let i = 0; i < values.length; i += 100) chunks.push(values.slice(i, i + 100));
          return chunks.map((chunk) => allPages(() => supabase.from("player_attributes_by_season")
            .select("player_master_id, player_name, pos, hand, year").in(column, chunk)
            .order("player_name").order("year")));
        };
        const nameById = new Map(missing.filter((n) => idOf.has(n)).map((n) => [idOf.get(n), n]));
        return Promise.all([
          ...lookup("player_master_id", [...nameById.keys()]),
          ...lookup("player_name", missing.filter((n) => !idOf.has(n))),
        ])
          .then((found) => {
            // use the entry closest to this season
            const info = {};
            const gap = (r) => Math.abs(r.year - year);
            found.flat().sort((a, b) => gap(a) - gap(b)).forEach((r) => {
              const entry = (info[nameById.get(Number(r.player_master_id)) ?? r.player_name] ||= {});
              if (blank(entry.pos) && !blank(r.pos)) entry.pos = r.pos;
              if (blank(entry.hand) && !blank(r.hand)) entry.hand = r.hand;
            });
            if (!stale) setData({ roster, skaters: keptSkaters, goalies: keptGoalies, games, po, goals, regGoals, info });
          });
      })
      .catch((e) => { if (!stale) { setData(null); setError(e.message); } })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [season]);

  // Show any numeric column in the table that isn't listed above
  const withExtras = (cols, keys) => [
    ...cols,
    ...keys.filter((k) => !cols.some(([c]) => c === k)).map((k) => [k, k.replace(/_/g, " ").toUpperCase(), 3]),
  ];
  const inType = (r) => (type === "playoffs") === (r.playoff_game_id != null);
  const sk = aggregate((data?.skaters || []).filter(inType));
  const gl = aggregate((data?.goalies || []).filter(inType));
  // No playoff box scores: total goals and assists from the goal log instead
  const fromGoalLog = type === "playoffs" && !Object.keys(sk.teams).length && !!data?.goals?.length;
  if (fromGoalLog) {
    const teamGames = {};
    data.po.filter((g) => g.team_a_score != null).forEach((g) =>
      [g.team_code_a, g.team_code_b].forEach((c) => { teamGames[c] = (teamGames[c] || 0) + 1; }));
    const add = (team, name, stat) => {
      if (!team || !name) return;
      const t = ((sk.teams[team] ||= {})[name] ||=
        { gp: teamGames[team] || 0, goals: 0, assists: 0, points: 0 });
      t[stat] += 1;
      t.points += 1;
    };
    data.goals.forEach((g) => {
      add(g.g_team, g.goal_player_name, "goals");
      add(g.g_team, g.assist_primary_name, "assists");
      add(g.g_team, g.assist_secondary_name, "assists");
    });
  }
  // PP goals, SH goals and game winners come from the goal log
  const goalLog = (type === "playoffs" ? data?.goals : data?.regGoals) || [];
  const results = new Map(type === "playoffs"
    ? (data?.po || []).map((g) => [String(g.id), [g.team_code_a, g.team_code_b, g.team_a_score, g.team_b_score]])
    : (data?.games || []).map((g) => [String(g.id), [g.home, g.away, g.score_home, g.score_away]]));
  if (goalLog.length) {
    Object.values(sk.teams).forEach((team) => Object.values(team).forEach((t) => { t.ppg = 0; t.shg = 0; t.gwg = 0; }));
    const winnerCount = {};
    [...goalLog].sort((a, b) => a.goal_num - b.goal_num).forEach((g) => {
      const id = String(type === "playoffs" ? g.playoff_game_id : g.game_id);
      const t = sk.teams[g.g_team]?.[g.goal_player_name];
      const scoreType = (g.score_type || "").toUpperCase();
      if (t && scoreType === "PP") t.ppg += 1;
      if (t && scoreType === "SH") t.shg += 1;
      const [a, b, sa, sb] = results.get(id) || [];
      if (sa == null || sb == null || sa === sb || g.g_team !== (sa > sb ? a : b)) return;
      // the winner is the goal that puts the team one past the loser's final score
      winnerCount[id] = (winnerCount[id] || 0) + 1;
      if (t && winnerCount[id] === Math.min(sa, sb) + 1) t.gwg += 1;
    });
  }
  const skaterCols = fromGoalLog
    ? SKATER_COLS.filter(([k]) => ["gp", "goals", "assists", "points", "ppg_avg", "ppg", "shg", "gwg"].includes(k))
    : withExtras(SKATER_COLS, sk.keys);
  const skLeaders = findLeaders(sk.teams, fromGoalLog ? SKATER_LEAD.filter((k) => k !== "ppg_avg") : SKATER_LEAD, false);
  const glLeaders = findLeaders(gl.teams, GOALIE_LEAD, true);
  // Records come from game results: 2 points a win, 1 for a tie or OT loss
  const standings = {};
  (data?.games || []).forEach((g) => {
    if (g.score_home == null || g.score_away == null || !/^(season|reg|regular)/i.test(g.mode || "")) return;
    [[g.home, g.score_home, g.score_away], [g.away, g.score_away, g.score_home]].forEach(([code, mine, theirs]) => {
      const t = (standings[code] ||= { gp: 0, w: 0, l: 0, t: 0, otl: 0, pts: 0, gf: 0, ga: 0 });
      const gf = Number(mine), ga = Number(theirs);
      t.gp += 1; t.gf += gf; t.ga += ga;
      if (gf > ga) { t.w += 1; t.pts += 2; }
      else if (gf === ga) { t.t += 1; t.pts += 1; }
      else if (Number(g.ot)) { t.otl += 1; t.pts += 1; }
      else t.l += 1;
    });
  });
  // rank by points, then wins, then goal difference
  Object.values(standings)
    .sort((a, b) => b.pts - a.pts || b.w - a.w || (b.gf - b.ga) - (a.gf - a.ga))
    .forEach((t, i) => { t.season_rank = i + 1; });

  const rosters = {};
  (data?.roster || []).forEach((r) => {
    if (r.team_code && r.player_name)
      (rosters[r.team_code] ||= {})[r.player_name] = { name: r.player_name, pos: r.pos, hand: r.hand };
  });
  const codes = [...new Set([...Object.keys(rosters), ...Object.keys(sk.teams), ...Object.keys(gl.teams)])].sort();

  // Rostered players, plus anyone who recorded stats for the team
  const playersFor = (code, stats, goalie) => {
    const roster = rosters[code] || {};
    const names = new Set([
      ...Object.keys(roster).filter((n) => (roster[n].pos === "G") === goalie),
      ...Object.keys(stats.teams[code] || {}),
    ]);
    return [...names].map((name) => {
      const player = { name, ...roster[name], totals: stats.teams[code]?.[name] };
      const found = data?.info?.[name];
      if (found && blank(player.pos)) player.pos = found.pos;
      if (found && blank(player.hand)) player.hand = found.hand;
      return player;
    });
  };
  const toggle = (code) => setOpen((prev) => {
    const n = new Set(prev); n.has(code) ? n.delete(code) : n.add(code); return n;
  });

  return (
    <div className="teams-page">
      <div className="scoreboard-header-container">
        <div className="scoreboard-header"><div className="led-text">TEAM ROSTERS</div></div>
      </div>

      <div className="control-panel">
        <div className="control-group">
          <label>SEASON</label>
          <select className="arcade-select" value={season} disabled={!seasons.length}
            onChange={(e) => setSeason(e.target.value)}>
            <option value="">SELECT SEASON</option>
            {seasons.map((x) => <option key={x.lg} value={x.lg}>{x.lg} ({x.year})</option>)}
          </select>
        </div>
        <div className="expand-btns">
          {[["regular", "REGULAR"], ["playoffs", "PLAYOFFS"]].map(([k, label]) => (
            <button key={k} className={`expand-btn ${type === k ? "active" : ""}`}
              aria-pressed={type === k} onClick={() => setType(k)}>{label}</button>
          ))}
        </div>
        <div className="expand-btns">
          <button className="expand-btn" onClick={() => setOpen(new Set(codes))}>▼ EXPAND ALL</button>
          <button className="expand-btn" onClick={() => setOpen(new Set())}>▲ COLLAPSE ALL</button>
        </div>
      </div>

      {!loading && fromGoalLog && (
        <p className="source-note">
          Player box scores are missing for these playoffs. Goals and assists come from the scoring log,
          GP is the team's playoff games, and goalie stats aren't available.
        </p>
      )}

      <p className="source-note"><span className="leader-key">★</span> League leader for this season</p>

      {loading ? (
        <div className="notice">LOADING ROSTERS & STATS...</div>
      ) : error ? (
        <div className="notice">COULD NOT LOAD STATS: {error}</div>
      ) : !codes.length ? (
        <div className="notice">{season ? "NO ROSTER DATA FOUND" : "SELECT A SEASON"}</div>
      ) : (
        <div className="teams-list">
          {codes.map((code) => (
            <div key={code} className="team-block">
              <div className={`team-header-row ${open.has(code) ? "team-header-row--open" : ""}`}
                onClick={() => toggle(code)}>
                <div className="thdr-banner">
                  <img src={`/assets/banners/${code}.png`} alt="" className="thdr-banner-img"
                    onError={(e) => { e.currentTarget.style.display = "none"; }} />
                </div>
                <div className="thdr-left">
                  <div className="logo-container">
                    <img src={`/assets/teamLogos/${code}.png`} alt="" className="team-logo"
                      onError={(e) => { e.currentTarget.style.display = "none"; }} />
                  </div>
                  <div className="thdr-identity"><span className="thdr-code">{code}</span></div>
                  {/* standings are regular season only */}
                  {type === "regular" && <TeamStatStrip stat={standings[code]} />}
                </div>
                <div className="thdr-right"><span className="thdr-chevron">{open.has(code) ? "▼" : "▶"}</span></div>
              </div>
              {open.has(code) && (
                <div className="roster-panel">
                  <StatTable title="SKATERS" players={playersFor(code, sk, false)}
                    cols={skaterCols} leaders={skLeaders} />
                  {!fromGoalLog && <StatTable title="GOALIES" players={playersFor(code, gl, true)}
                    cols={withExtras(GOALIE_COLS, gl.keys.filter((k) => k !== "shots"))} goalie leaders={glLeaders} />}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <style>{`
        *, *::before, *::after { box-sizing: border-box; }

        .teams-page {
          padding: 1rem 2rem; min-height: 100vh;
          background: radial-gradient(ellipse at top, #0a0a15 0%, #000000 100%);
        }

        /* HEADER */
        .scoreboard-header-container { display:flex; justify-content:center; margin-bottom:1rem; }
        .scoreboard-header {
          background:#000; border:6px solid #333; border-radius:8px; padding:1rem 2rem;
          box-shadow:0 0 0 2px #000,inset 0 0 20px rgba(0,0,0,.8),0 8px 16px rgba(0,0,0,.5),0 0 40px rgba(255,215,0,.3);
          position:relative; overflow:hidden;
        }
        .scoreboard-header::before {
          content:''; position:absolute; inset:0; pointer-events:none;
          background:
            repeating-linear-gradient(0deg,transparent 0,transparent 2px,rgba(255,215,0,.03) 2px,rgba(255,215,0,.03) 4px),
            repeating-linear-gradient(90deg,transparent 0,transparent 2px,rgba(255,215,0,.03) 2px,rgba(255,215,0,.03) 4px);
        }
        .scoreboard-header::after {
          content:''; position:absolute; top:-50%; left:-50%; width:200%; height:200%;
          background:linear-gradient(45deg,transparent 30%,rgba(255,215,0,.1) 50%,transparent 70%);
          animation:shimmer 3s infinite;
        }
        @keyframes shimmer {
          0%{transform:translateX(-100%) translateY(-100%) rotate(45deg)}
          100%{transform:translateX(100%) translateY(100%) rotate(45deg)}
        }
        .led-text {
          font-family:'Press Start 2P',monospace; font-size:2rem; color:#FFD700;
          letter-spacing:6px; text-shadow:0 0 10px #FF8C00,0 0 20px #FF8C00,0 0 30px #FFD700;
          filter:contrast(1.3) brightness(1.2); position:relative;
        }

        /* CONTROLS */
        .control-panel {
          flex-direction:row;
          display:flex; gap:1.5rem; justify-content:center; align-items:flex-end;
          flex-wrap:wrap; margin-bottom:1.5rem;
        }
        .control-group { display:flex; flex-direction:column; gap:.5rem; }
        .control-group label {
          font-family:'Press Start 2P',monospace; font-size:.7rem;
          color:#FF8C00; letter-spacing:2px; text-shadow:0 0 5px #FF8C00;
        }
        .arcade-select {
          background:linear-gradient(180deg,#1a1a2e 0%,#0a0a15 100%);
          color:#87CEEB; border:3px solid #87CEEB; padding:.75rem 1rem;
          font-family:'VT323',monospace; font-size:1.2rem; cursor:pointer;
          border-radius:8px; transition:all .3s ease; letter-spacing:1px; min-width:200px;
          box-shadow:0 0 10px rgba(135,206,235,.3),inset 0 0 10px rgba(135,206,235,.1);
        }
        .arcade-select:hover:not(:disabled) {
          border-color:#FF8C00; color:#FF8C00;
          box-shadow:0 0 15px rgba(255,140,0,.5),inset 0 0 15px rgba(255,140,0,.1);
          transform:translateY(-2px);
        }
        .arcade-select:disabled { opacity:.4; cursor:not-allowed; }

        .expand-btns { display:flex; gap:.5rem; }
        .expand-btn {
          background:linear-gradient(180deg,#1a1a2e 0%,#0a0a15 100%);
          color:#87CEEB; border:2px solid rgba(135,206,235,.4);
          padding:.65rem 1.1rem; font-family:'Press Start 2P',monospace; font-size:.5rem;
          letter-spacing:1px; cursor:pointer; border-radius:6px;
          transition:all .25s ease; white-space:nowrap;
        }
        .expand-btn:hover {
          border-color:#FFD700; color:#FFD700;
          box-shadow:0 0 12px rgba(255,215,0,.4); transform:translateY(-2px);
        }

        /* LOADING / EMPTY */
        .loading-screen {
          display:flex; flex-direction:column; align-items:center;
          justify-content:center; min-height:400px; gap:2rem;
        }
        .loading-spinner {
          width:60px; height:60px; border:6px solid rgba(255,140,0,.2);
          border-top:6px solid #FF8C00; border-radius:50%;
          animation:spin 1s linear infinite; box-shadow:0 0 20px rgba(255,140,0,.5);
        }
        @keyframes spin { to{transform:rotate(360deg)} }
        .loading-text {
          font-family:'Press Start 2P',monospace; font-size:1rem; color:#87CEEB;
          letter-spacing:2px; animation:pulse 1.5s ease-in-out infinite;
        }
        @keyframes pulse {
          0%,100%{opacity:.5;text-shadow:0 0 5px #87CEEB}
          50%{opacity:1;text-shadow:0 0 20px #FF8C00}
        }
        .no-data { display:flex; justify-content:center; align-items:center; min-height:400px; }
        .no-data-text {
          font-family:'Press Start 2P',monospace; font-size:1.2rem; color:#FF8C00;
          text-shadow:0 0 10px #FF8C00,0 0 20px #FF8C00; letter-spacing:3px;
        }

        /* TEAMS */
        .teams-list { display:flex; flex-direction:column; gap:1rem; }
        .team-block {
          background:linear-gradient(180deg,#0a0a15 0%,#1a1a2e 100%);
          border:4px solid #FF0000; border-radius:12px; overflow:hidden;
          box-shadow:0 0 20px rgba(255,0,0,.4),0 0 40px rgba(255,0,0,.2),inset 0 0 20px rgba(255,0,0,.1);
        }

        /* TEAM HEADER ROW */
        .team-header-row {
          display:flex; align-items:center; justify-content:space-between;
          padding:.75rem 1.25rem; cursor:pointer; user-select:none;
          position:relative; overflow:hidden; min-height:72px;
          background:linear-gradient(180deg,rgba(255,140,0,.06) 0%,transparent 100%);
          transition:background .2s ease; border-bottom:2px solid rgba(255,140,0,.15);
        }
        .team-header-row:hover {
          background:linear-gradient(180deg,rgba(255,140,0,.13) 0%,rgba(255,140,0,.04) 100%);
        }
        .team-header-row--open { border-bottom-color:#FF8C00; border-left:5px solid #FFD700; }

        .thdr-banner {
          position:absolute; inset:0; pointer-events:none; z-index:0;
          overflow:hidden; opacity:.12; transition:opacity .2s;
        }
        .team-header-row:hover .thdr-banner { opacity:.2; }
        .thdr-banner-img {
          position:absolute; right:-10px; top:50%; transform:translateY(-50%);
          height:160%; width:auto; object-fit:contain;
          filter:blur(1px) brightness(1.3);
          mask-image:linear-gradient(to left,rgba(0,0,0,.9) 0%,transparent 70%);
          -webkit-mask-image:linear-gradient(to left,rgba(0,0,0,.9) 0%,transparent 70%);
        }
        .thdr-left {
          display:flex; align-items:center; gap:1rem;
          position:relative; z-index:2; flex:1; min-width:0; flex-wrap:wrap;
        }
        .logo-container {
          width:50px; height:50px; flex-shrink:0;
          background:rgba(0,0,0,.6); border-radius:8px; padding:3px;
          border:2px solid rgba(135,206,235,.4);
          box-shadow:0 0 10px rgba(135,206,235,.3); transition:all .3s ease;
          display:flex; align-items:center; justify-content:center;
        }
        .team-header-row:hover .logo-container {
          border-color:rgba(255,140,0,.8); box-shadow:0 0 15px rgba(255,140,0,.6);
        }
        .team-logo {
          width:100%; height:100%; object-fit:contain;
          filter:drop-shadow(0 0 6px rgba(135,206,235,.4)); transition:all .3s ease;
        }
        .team-header-row:hover .team-logo {
          filter:drop-shadow(0 0 15px rgba(255,140,0,1)) drop-shadow(0 0 25px rgba(255,140,0,.6));
          transform:scale(1.12);
        }
        .logo-fallback {
          display:flex; align-items:center; justify-content:center;
          width:100%; height:100%;
          background:linear-gradient(135deg,#87CEEB 0%,#4682B4 100%);
          border-radius:6px; font-family:'Press Start 2P',monospace;
          font-size:.5rem; color:#000; font-weight:bold;
        }
        .thdr-identity { display:flex; flex-direction:column; gap:.25rem; flex-shrink:0; min-width:70px; }
        .thdr-code {
          font-family:'Press Start 2P',monospace; font-size:.95rem; color:#FFD700;
          letter-spacing:2px; text-shadow:0 0 8px rgba(255,215,0,.5);
        }
        .thdr-count {
          font-family:'Press Start 2P',monospace; font-size:.38rem;
          color:rgba(135,206,235,.55); letter-spacing:1px;
        }
        .thdr-right { position:relative; z-index:2; flex-shrink:0; padding-left:.75rem; }
        .thdr-chevron {
          font-family:'Press Start 2P',monospace; font-size:.6rem;
          color:rgba(255,165,0,.4); transition:color .2s ease;
        }
        .team-header-row:hover .thdr-chevron,
        .team-header-row--open .thdr-chevron { color:#FFD700; text-shadow:0 0 8px rgba(255,215,0,.7); }

        /* TEAM STAT STRIP */
        .team-stat-strip { display:flex; gap:.3rem; flex-wrap:nowrap; align-items:stretch; }
        .tss-item {
          display:flex; flex-direction:column; align-items:center; justify-content:center;
          gap:.1rem; padding:.3rem .65rem;
          border:1px solid rgba(255,140,0,.25); border-radius:6px;
          background:rgba(0,0,0,.4); min-width:44px;
        }
        .tss-label {
          font-family:'Press Start 2P',monospace; font-size:.34rem;
          color:rgba(135,206,235,.55); letter-spacing:1px; white-space:nowrap;
        }
        .tss-val { font-family:'VT323',monospace; font-size:1.5rem; color:#E0E0E0; line-height:1; }
        .sv-rank { color:#FFD700 !important; text-shadow:0 0 8px rgba(255,215,0,.6); }
        .sv-pts  { color:#FFD700 !important; }
        .sv-win  { color:#00FF64 !important; }
        .sv-loss { color:#FF6B6B !important; }

        .source-note { font-family:'VT323',monospace; font-size:1.2rem; color:#87CEEB; text-align:center; margin:0 0 1rem; }
        .expand-btn.active { border-color:#FFD700; color:#000; background:#FFD700; }
        .notice { font-family:'Press Start 2P',monospace; color:#FF8C00; text-align:center; padding:6rem 1rem; line-height:2; }

        /* STAT TABLES */
        .roster-panel { border-top:2px solid rgba(255,140,0,.2); }
        .roster-scroll { overflow-x:auto; -webkit-overflow-scrolling:touch; }
        .ts-table { width:100%; border-collapse:separate; border-spacing:0; font-variant-numeric:tabular-nums; }
        .ts-table th { background:#d9651c; padding:0; white-space:nowrap; }
        .ts-table th button {
          display:block; width:100%; padding:.7rem; background:none; border:0; cursor:pointer; color:#fff;
          font-family:'Press Start 2P',monospace; font-size:.65rem; text-align:inherit;
        }
        .ts-table th, .ts-table td { text-align:right; min-width:58px; }
        .ts-table td {
          padding:.3rem .7rem; font-family:'VT323',monospace; font-size:1.35rem; color:#E0E0E0;
          white-space:nowrap; border-bottom:1px solid rgba(255,140,0,.14);
        }
        .ts-table .col-name {
          position:sticky; left:0; z-index:1; text-align:left; width:230px; min-width:190px;
          border-right:2px solid rgba(255,140,0,.35);
        }
        .ts-table td.col-name { background:#0d1326; }
        .ts-table tbody tr:nth-child(even) td { background:#111a30; }
        .ts-table tbody tr:hover td { background:#2a2030; }
        .ts-table td.key-stat { color:#FFD700; }
        .ts-table th.sorted { background:#FFD700; }
        .ts-table th.sorted button { color:#000; }
        .ts-table tbody tr td.sorted { background-image:linear-gradient(rgba(255,215,0,.13),rgba(255,215,0,.13)); }
        .ts-table td.leader { color:#FFD700; }
        .ts-table td.leader::before { content:"★"; font-size:.8em; margin-right:.15em; }
        .leader-key { color:#FFD700; }
        .player { margin:0 .4rem; }
        .hand { color:rgba(255,255,255,.4); font-size:1rem; }
        .pos-badge { font-family:'Press Start 2P',monospace; font-size:.42rem; border:1px solid; border-radius:4px; padding:.16rem .3rem; }
        .pos-F { color:#00C864; } .pos-D { color:#87CEEB; } .pos-G { color:#FFA500; }

        /* larger screens only: dropdown and buttons share one size */
        @media (min-width:601px) and (min-height:501px) {
          .control-panel .arcade-select, .control-panel .expand-btn {
            box-sizing:border-box; width:200px; min-width:0; height:48px; margin:0;
          }
          .control-panel .arcade-select { padding-top:0; padding-bottom:0; }
        }

        /* RESPONSIVE */
        @media (max-width:900px) {
          .teams-page { padding:.75rem; }
          .led-text { font-size:1.2rem; letter-spacing:3px; }
          .team-stat-strip { display:none; }
        }
        /* phone, either orientation: hide wide-screen columns */
        @media (max-width:600px), (max-height:500px) and (orientation:landscape) {
          .ts-table .p3 { display:none; }
          .ts-table th, .ts-table td { min-width:34px; }
          .ts-table th button { padding:.6rem .25rem; font-size:.48rem; }
          .ts-table td { padding:.3rem; font-size:1.2rem; }
          .ts-table .col-name { min-width:130px; width:auto; }
          .hand { display:none; }
        }
        /* phone portrait: main stats only */
        @media (max-width:600px) and (orientation:portrait) {
          .teams-page { padding:.5rem; }
          .ts-table .p2 { display:none; }
          .control-panel { flex-direction:column; align-items:stretch; }
          .arcade-select { min-width:unset; width:100%; }
          .expand-btn { flex:1; }
          .player { white-space:normal; }
          .ts-table td.col-name { white-space:normal; }
        }
      `}</style>
    </div>
  );
}
