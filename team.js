// team.js: Team Battle page (Angel vs Storm). Needs supabase-update-v31 + v32 (get_team_battle, team_join,
// team_post_banner, team_report, get_team_cards, get_team_hof).
// v41: tabbed + accessible redesign (Overview / Members / Goals / Activity / Awards). No SQL changes needed.
import { supabase } from "./supabase-config.js";
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => Number(n || 0).toLocaleString();
const ico = (e) => `<span aria-hidden="true">${e}</span>`;            // decorative emoji: hidden from screen readers
const NAME = { angel: "Team Angel", storm: "Team Storm" };
const ICON = { round: "🏁", lucky: "🍀", power: "⚡", lead: "🔥", goal: "🎯", final: "🏆" };
const CHEER = ["Let's go Angels! 🪽", "Keep streaming, we've got this! 💪", "Every stream counts! 💖", "Proud of this team! ✨"];
const TAUNT = ["Nice try, see you on top 😏", "Storm clouds are coming ⛈️", "Angels, hold my halo 😇", "Friendly game, serious streams 🎧"];
const RANKS = [[1500, "💎 Diamond Streamer"], [500, "🥇 Gold Streamer"], [100, "🥈 Silver Streamer"], [0, "🥉 Bronze Streamer"]];
const TIER = { tier_bronze: "🥉 Bronze", tier_silver: "🥈 Silver", tier_gold: "🥇 Gold" };
const TABS = [["overview", "Overview", "🏠"], ["members", "Members", "👥"], ["goals", "Goals", "🎯"], ["activity", "Activity", "📣"], ["awards", "Awards", "🏆"]];
const teamBadge = (team) => team === "angel" || team === "storm"
  ? `<img class="team-name-badge ${team}" src="./assets/team-${team}-badge.png" alt="" loading="lazy">`   // the team name is always written next to it
  : "";
const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
let ctx = {};
let teamPages = { angel: 0, storm: 0 };
let goalSel = { angel: null, storm: null, boss: null };   // goal card shown per block (null = follow the current goal)
let tab = "overview";                                     // remembered while the page is open
let mem = { view: null, q: "" };                          // Members tab: which team(s) and the search text
const TEAM_PAGE_SIZE = 10;
let tabChosen = false;                                     // true once the player clicks a tab (then we stop auto-opening Results)
let curTabs = TABS;                                        // "Results" is added in front once the season is finished
let phaseTimer = null;
// The season has 3 phases: live -> counting (over, final streams being synced) -> final (rewards paid, results ready).
// supabase-update-v45 finishes the season by itself 30 min after 12:00 AM KST on the day after the last day.
const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const finalAt = (s) => new Date(new Date(`${s.ends_on}T00:00:00+09:00`).getTime() + 24 * 3600e3 + 30 * 60e3);
const phaseOf = (s) => (s.finalized ? "final" : kstToday() > s.ends_on ? "counting" : "live");
// Daily Power Hours (x2 streams). Times are UTC and must match supabase-update-v41-two-power-hours.sql:
// 12:00 AM KST = 15:00 UTC, 12:00 PM KST = 03:00 UTC. Shown to each player in THEIR local time.
const POWER = { minutes: 60, slotsUtc: [[15, 0], [3, 0]] };
const tFmt = (dt) => dt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function powerInfo() {
  const now = new Date(), y = now.getUTCFullYear(), m = now.getUTCMonth(), d = now.getUTCDate();
  const starts = [];
  for (const [h, mi] of POWER.slotsUtc) for (const off of [-1, 0, 1]) starts.push(new Date(Date.UTC(y, m, d + off, h, mi)));
  starts.sort((a, b) => a - b);
  const next = starts.find(s => s.getTime() + POWER.minutes * 60000 > now.getTime());
  const left = Math.max(0, next - now), hh = Math.floor(left / 3600000), mm = Math.floor((left % 3600000) / 60000);
  const todayLocal = POWER.slotsUtc.map(([h, mi]) => new Date(Date.UTC(y, m, d, h, mi))).sort((a, b) => (a.getHours() * 60 + a.getMinutes()) - (b.getHours() * 60 + b.getMinutes()));
  const when = todayLocal.map(s => `<b>${tFmt(s)}</b>`).join(" and ");
  return `<p>${ico("⚡")} Two Power Hours every day, at ${when} <span class="muted">(your local time)</span>. Streams count <b>×2</b> for ${POWER.minutes} minutes.</p>
    <p class="muted tb-small">${next <= now ? "Power Hour is on right now!" : `Next one starts at ${tFmt(next)}, in ${hh ? hh + " h " : ""}${mm} min.`}</p>`;
}

export async function showTeam({ avatarUri, uid }) {
  ctx = { avatarUri, uid };
  teamPages = { angel: 0, storm: 0 };
  goalSel = { angel: null, storm: null, boss: null };
  mem = { view: null, q: "" };
  clearInterval(phaseTimer);
  stopReveal();
  rv.ran = false;
  const host = $("teamBody");
  if (!host) return;
  host.innerHTML = `<p class="muted" role="status">Loading the battle…</p>`;
  try {
    await supabase.rpc("team_join");
    const { data: d, error } = await supabase.rpc("get_team_battle");
    if (error) throw error;
    if (!d?.season) { host.innerHTML = `<p class="muted">No season yet. Check back soon!</p>`; return; }
    // v46: is the event paused? (the banner is shown; a paused season never shows "counting")
    let pause = null;
    try { const { data: pz } = await supabase.rpc("team_pause_status"); if (pz?.paused) pause = pz; } catch { /* v46 not installed yet */ }
    const phase = pause ? "live" : phaseOf(d.season);
    let R = null;
    if (phase === "final") {                       // season finished: get the saved results (or rebuild the basics)
      try {
        const { data: rd, error: re } = await supabase.rpc("get_team_results", { p_season: d.season.id });
        if (!re && rd?.results) R = rd;
      } catch { /* v45 not installed yet: fall back below */ }
      R = R || fallbackResults(d);
    }
    // phones: open on your own team; wider screens: both teams side by side
    mem.view = d.me && window.matchMedia?.("(max-width: 899px)").matches ? d.me.team : "both";
    curTabs = phase === "final" ? [["results", "Results", "👑"], ...TABS] : TABS;
    if (phase === "final" && !tabChosen) tab = "results";
    if (phase !== "final" && tab === "results") tab = "overview";
    host.innerHTML = pauseBanner(pause, d.season) + render(d, R, phase);
    renderMembers(host, d);
    renderGoalCards(host, d);
    wire(host, d, R);
    setTab(host, tab);
    supabase.rpc("get_team_cards").then(({ data }) => data && cards(host, data));
    supabase.rpc("get_team_hof").then(({ data }) => data?.length && hof(host, data));
    if (phase === "counting") phaseTimer = setInterval(() => watchForResults(host, d), 60000);   // results appear by themselves
    if (pause) phaseTimer = setInterval(async () => {                                       // banner disappears by itself on resume
      if (!host.isConnected) { clearInterval(phaseTimer); return; }
      try {
        const { data: pz } = await supabase.rpc("team_pause_status");
        if (!pz?.paused) { clearInterval(phaseTimer); showTeam(ctx); }                      // reload: no banner, new end date
      } catch { /* try again next time */ }
    }, 30000);
  } catch (e) {
    console.error("Team Battle:", e);
    const missing = e?.code === "PGRST202" || e?.code === "42883" || /could not find the function/i.test(e?.message || "");
    host.innerHTML = `<div class="panel tb-error" role="alert"><p><b>Team Battle couldn't load.</b></p>
      ${missing ? '<p class="muted">A database function is missing. Run supabase-update-v31 and v32 (and any later team updates) first.</p>' : ""}
      <p class="muted">Details: ${esc(e?.message || String(e))}</p>
      <button type="button" class="tb-btn" id="tbRetry">Try again</button></div>`;
    $("tbRetry")?.addEventListener("click", () => showTeam(ctx));
  }
}

// ---- Pause banner (supabase-update-v46) -----------------------------------------------------------------------
function pauseBanner(pause, s) {
  if (!pause) return "";
  return `<section class="tb-pause" role="status" aria-live="polite">
    <p><b>${ico("⏸️")} The Team Battle is paused.</b></p>
    <p>Streaming sync is being fixed. Nothing is lost: points, goals and rounds are saved exactly as they are, streams during the pause don't count for either team, and the season is extended so everyone gets the same number of days. The new end date will show here when we're back.</p>
    ${pause.resume_at ? `<p><b>Planned restart:</b> ${esc(new Date(pause.resume_at).toLocaleString([], { dateStyle: "full", timeStyle: "short" }))} <span class="muted">(your local time)</span></p>` : ""}
    <p class="muted tb-small">Current end: ${esc(s.ends_on)} (KST), will move later.</p></section>`;
}

// ---- Page layout --------------------------------------------------------------------------------------------
function leadLine(d) {
  const A = d.teams.angel || {}, S = d.teams.storm || {};
  const a = Number(A.avg || 0), b = Number(S.avg || 0), done = d.season.finalized;
  if (a === b) return `${done ? "Final result: a tie." : "The teams are tied"} (${a} average points per active member).`;
  const lead = a > b ? "angel" : "storm", hi = Math.max(a, b), lo = Math.min(a, b);
  return `${done ? "Final result: " : ""}<b>${NAME[lead]}</b> ${done ? "won" : "leads"} with ${hi} average points per active member, against ${lo}.`;
}

function render(d, R, phase = "live") {
  const A = d.teams.angel || {}, S = d.teams.storm || {}, s = d.season, me = d.me;
  const final = phase === "final", live = phase === "live";
  const tot = (A.total || 0) + (S.total || 0);
  const pa = tot ? Math.round(100 * (A.total || 0) / tot) : 50;

  const head = (k, t) => `<section class="tb-team ${k}" aria-label="${NAME[k]} summary">
      <h2 class="tb-team-name">${teamBadge(k)}${NAME[k]}</h2>
      <p class="tb-total"><b>${fmt(t.total)}</b> <span>points</span></p>
      <dl class="tb-dl">
        <div><dt>Streams</dt><dd>${fmt(t.streams)}</dd></div>
        <div><dt>Average per active member</dt><dd>${t.avg ?? 0}</dd></div>
        <div><dt>Active members</dt><dd>${fmt(t.active)} of ${fmt(t.members)}</dd></div>
        <div><dt>Points today</dt><dd>+${fmt(t.today)}</dd></div>
        ${t.mult > 1 ? `<div><dt>Catch-up bonus</dt><dd>×${t.mult}</dd></div>` : ""}
      </dl></section>`;

  // "You" card comes first: it is what most players open the page to see
  let mine = "";
  if (me) {
    const need = Math.max(0, s.min_streams - me.streams);
    const pu = Math.min(100, Math.round(100 * me.streams / (s.min_streams || 1)));
    const rank = RANKS.find(r => (d.lifetime || 0) >= r[0])[1];
    const members = d.teams[me.team]?.members || "?";
    mine = `<section class="tb-me ${me.team}" aria-label="Your progress">
      <h2 class="tb-me-title">You're on ${teamBadge(me.team)}<b>${NAME[me.team]}</b></h2>
      <dl class="tb-dl tb-dl-me">
        <div><dt>Your rank</dt><dd>#${me.rank} <small>of ${fmt(members)}</small></dd></div>
        <div><dt>Streams</dt><dd>${fmt(me.streams)}</dd></div>
        <div><dt>Points</dt><dd>${fmt(me.pts)}</dd></div>
        <div><dt>Share of team</dt><dd>${me.share}%</dd></div>
      </dl>
      <div class="tb-meter" role="progressbar" aria-valuemin="0" aria-valuemax="${s.min_streams}" aria-valuenow="${Math.min(me.streams, s.min_streams)}"
           aria-label="Streams toward the team reward: ${fmt(me.streams)} of ${s.min_streams}"><i style="width:${pu}%"></i></div>
      <p class="tb-me-note">${me.eligible ? `${ico("✅")} Team reward ${live ? "unlocked" : "earned"}.` : live ? `${need} more stream${need === 1 ? "" : "s"} to unlock team rewards (${fmt(me.streams)} / ${s.min_streams}).` : `The season is over. Team rewards needed ${s.min_streams}+ streams.`}</p>
      <p class="muted tb-small">${rank} · ${fmt(d.lifetime)} lifetime team streams${d.seasons_played >= 3 ? " · " + ico("🎖️") + " Veteran" : ""} · ${ico("🃏")} ${d.cards} cards</p>
      <button type="button" class="tb-btn" data-act="jump">${ico("📍")} Find me in the member list</button>
    </section>`;
  }

  const power = live && d.power ? `<div class="panel team-power" role="status">${ico("⚡")} POWER HOUR! Streams count double until ${new Date(d.power.ends_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</div>` : "";

  const mvp = (d.mvp || []).map(m => `<span class="team-pill ${m.team}">${ico("⭐")} ${esc(m.name)} (${NAME[m.team]})</span>`).join(" ");
  const RL = d.roles || {};
  const roles = [["🏃", "Marathoner", RL.marathoner], ["🧭", "Explorer", RL.explorer], ["🌅", "Early Bird", RL.early], ["🌙", "Night Owl", RL.night]]
    .filter(x => x[2]).map(x => `<span class="team-pill">${ico(x[0])} ${x[1]}: ${esc(x[2].name)} (${fmt(x[2].v)})</span>`).join(" ");

  const feed = (d.feed || []).map(e => `<li class="team-ev ${e.team || ""}">${ico(ICON[e.kind] || "•")} ${esc(e.msg)}</li>`).join("");
  const winTxt = { angel: "Angel won", storm: "Storm won", tie: "Tie" };
  const rounds = (d.rounds || []).slice(0, 14).map(r => `<span class="team-pill ${r.winner}">${esc(String(r.day).slice(5))} · ${ico(r.winner === "tie" ? "🤝" : r.winner === "angel" ? "🪽" : "⚡")} ${winTxt[r.winner] || esc(r.winner)}<span class="sr-only"> (Angel ${r.a}, Storm ${r.s})</span></span>`).join(" ");
  const golden = (d.golden || []).slice(0, 5).map(g => `<li>${esc(String(g.day).slice(5))}: <b>${esc(g.title)}</b></li>`).join("");

  const banners = (d.banners || []).map(b => `<li class="team-ev ${b.team}">${ico(b.kind === "cheer" ? "📣" : "😜")} <b>${esc(b.name)}</b> (${NAME[b.team] || b.team}): ${esc((b.kind === "cheer" ? CHEER : TAUNT)[b.preset - 1] || "")}</li>`).join("");
  const opts = (arr) => arr.map((t, i) => `<option value="${i + 1}">${esc(t)}</option>`).join("");
  const post = me && live ? `<div class="team-post">
      <label class="tb-field">Type<select id="tbKind"><option value="cheer">Cheer</option><option value="taunt">Light taunt</option></select></label>
      <label class="tb-field">Message<select id="tbMsg">${opts(CHEER)}</select></label>
      <button id="tbSend" type="button" class="tb-btn">Post (visible for 24h)</button><span id="tbNote" class="muted" role="status"></span></div>` : "";

  const champs = (d.champions || []).map((c, i) => `<span class="team-pill">${ico(["🥇", "🥈", "🥉"][i])} ${["1st", "2nd", "3rd"][i]}: ${esc(c.name)} (${fmt(c.streams)} streams)</span>`).join(" ");
  const troph = (d.trophies || []).filter(t => t.kind !== "participant").map(t =>
    `<span class="team-pill">${esc(t.season)}: ${esc(t.title || TIER[t.kind] || t.kind.replace(/_/g, " "))}${t.mp ? ` (+${t.mp} MP)` : ""}</span>`).join(" ");

  const tabs = curTabs.map(([id, label, e]) => `<button type="button" role="tab" id="tbTab-${id}" class="tb-tab" data-tab="${id}" aria-controls="tbPanel-${id}" aria-selected="false" tabindex="-1">${ico(e)} <span>${label}</span></button>`).join("");
  const panel = (id, inner) => `<div role="tabpanel" id="tbPanel-${id}" data-panel="${id}" aria-labelledby="tbTab-${id}" class="tb-panel" tabindex="0" hidden>${inner}</div>`;

  const how = `<details class="tb-how"><summary>How scoring works</summary>
      <ul class="tb-howlist">
        <li><b>Streams</b> are your plain valid listens this season.</li>
        <li><b>Points</b> are streams with bonuses: normal = 1 point, during a Power Hour (twice a day) = 2 points, the Golden Song on its golden day = 3 points.</li>
        <li><b>Share</b> is your points divided by your whole team's points.</li>
        <li>Members are <b>ranked by points</b>, so someone with fewer streams can rank higher if more of them earned bonuses.</li>
        <li>The battle is won by the higher <b>average per active member</b>. With 4 or more active members, a player above 25% of a team counts half above that line.</li>
        <li>Team rewards need ${s.min_streams}+ streams. Teams are locked for the season. Scores come from the listening data you link.</li>
      </ul></details>`;

  const counting = phase === "counting" ? `<div class="panel tb-counting" role="status"><b>${ico("⏳")} The season is over!</b> The last streams are being counted. Results and rewards show up here by themselves at about <b>${tFmt(finalAt(s))}</b> your time<span id="tbCountdown">${countdownText(s)}</span>.</div>` : "";
  const overview = `${counting}${power}
    <h2 class="tb-h">${final ? "Final result" : phase === "counting" ? "Final standings" : "Who is winning?"}</h2>
    <p class="tb-status" role="status">${leadLine(d)}</p>
    <div class="team-bar tb-bar" role="img" aria-label="Share of total points: ${NAME.angel} ${pa} percent, ${NAME.storm} ${100 - pa} percent">
      <div class="team-fill-angel" style="width:${pa}%"></div><div class="team-fill-storm" style="width:${100 - pa}%"></div></div>
    <div class="tb-barlabels" aria-hidden="true"><span>Angel ${pa}%</span><span>Storm ${100 - pa}%</span></div>
    <div class="tb-heads">${head("angel", A)}${head("storm", S)}</div>
    ${live ? `<h2 class="tb-h">Power Hours</h2>${powerInfo()}` : ""}
    ${mvp ? `<h2 class="tb-h">MVP of yesterday</h2><p>${mvp}</p>` : ""}
    ${how}`;

  const members = `<h2 class="tb-h">Members</h2>
    <div class="tb-controls">
      <div class="tb-seg" role="group" aria-label="Which team to show">
        <button type="button" class="tb-segbtn" data-view="both" aria-pressed="false">Both</button>
        <button type="button" class="tb-segbtn" data-view="angel" aria-pressed="false">Angel</button>
        <button type="button" class="tb-segbtn" data-view="storm" aria-pressed="false">Storm</button>
      </div>
      <label class="tb-search"><span class="sr-only">Search players by name</span>
        <input id="tbSearch" type="search" placeholder="Search a player…" autocomplete="off" enterkeyhint="search"></label>
      ${me ? `<button type="button" class="tb-btn" data-act="jump">${ico("📍")} Jump to my rank</button>` : ""}
    </div>
    <p class="muted tb-small">Ranked by <b>points</b>. Streams are plain listens; points include Power Hour ×2 and Golden Song ×3 bonuses; share is your part of the team's points. “Today” is points earned since midnight KST.</p>
    <div id="tbMembersOut" class="tb-members"></div>
    <p id="tbLive" class="sr-only" aria-live="polite"></p>`;

  const goals = `<h2 class="tb-h">Goals</h2>
    <p class="muted team-glegend">One goal per card. Use <b>Previous</b> / <b>Next</b> to see finished or coming goals. <b class="lg-d">Violet</b> = earlier goals done, <b class="lg-p">lime</b> = progress to this goal.</p>
    <div id="teamGoalCards" class="gc-grid" aria-live="polite"></div>`;

  const activity = `<h2 class="tb-h">Live feed</h2>
    ${feed ? `<ul class="team-list">${feed}</ul>` : `<p class="muted">Nothing yet. The feed fills up as the season moves.</p>`}
    <h2 class="tb-h">Cheers &amp; taunts</h2>${post}
    <ul class="team-list">${banners || `<li class="muted">Nothing posted in the last 24 hours.</li>`}</ul>
    ${rounds ? `<details class="tb-how"><summary>Daily rounds (+10 MP for the winners)</summary><p>${rounds}</p></details>` : ""}
    ${golden ? `<details class="tb-how"><summary>Golden songs (counted ×3, revealed after the day)</summary><ul class="team-list">${golden}</ul></details>` : ""}`;

  const awards = `${champs ? `<h2 class="tb-h">Season champions</h2><p>${champs}</p>` : ""}
    ${roles ? `<h2 class="tb-h">Roles</h2><p>${roles}</p>` : ""}
    <h2 class="tb-h">Your trophy shelf</h2>${troph ? `<p>${troph}</p>` : `<p class="muted">No trophies yet. Finish a season to earn some.</p>`}
    <div id="teamCards"></div><div id="teamHof"></div>`;

  return `<p class="muted tb-season">${esc(s.name)} · ${esc(s.starts_on)} → ${esc(s.ends_on)} · KST${s.finalized ? " · finished" : ""}</p>
    ${mine}
    <div class="tb-tabs" role="tablist" aria-label="Team Battle sections">${tabs}</div>
    ${final ? panel("results", resultsHTML(d, R)) : ""}${panel("overview", overview)}${panel("members", members)}${panel("goals", goals)}${panel("activity", activity)}${panel("awards", awards)}`;
}

// ---- Tabs ---------------------------------------------------------------------------------------------------
function setTab(host, id, focus) {
  if (!curTabs.some(t => t[0] === id)) id = "overview";
  tab = id;
  host.querySelectorAll('[role="tab"]').forEach(b => {
    const on = b.dataset.tab === id;
    b.setAttribute("aria-selected", on ? "true" : "false");
    b.tabIndex = on ? 0 : -1;
    b.classList.toggle("on", on);
  });
  host.querySelectorAll('[role="tabpanel"]').forEach(p => { p.hidden = p.dataset.panel !== id; });
  if (id === "results") maybeReveal(host, host._R);
  if (focus) host.querySelector(`[role="tab"][data-tab="${id}"]`)?.focus();
}

// ---- Members tab ----------------------------------------------------------------------------------------------
function syncSeg(host) {
  host.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-pressed", b.dataset.view === mem.view ? "true" : "false"));
}

function renderMembers(host, d, announce, focus) {
  const out = host.querySelector("#tbMembersOut");
  if (!out) return;
  syncSeg(host);
  const { avatarUri, uid } = ctx;
  const q = mem.q.trim().toLowerCase();
  const teams = mem.view === "both" ? ["angel", "storm"] : [mem.view];
  const spoken = [];
  out.className = `tb-members ${teams.length === 2 ? "two" : "one"}`;
  out.innerHTML = teams.map(team => {
    const all = (d.top || []).filter(p => p.team === team);
    const list = q ? all.filter(p => String(p.name || "").toLowerCase().includes(q)) : all;
    const pages = Math.max(1, Math.ceil(list.length / TEAM_PAGE_SIZE));
    const page = Math.min(teamPages[team] || 0, pages - 1);
    teamPages[team] = page;
    const visible = list.slice(page * TEAM_PAGE_SIZE, (page + 1) * TEAM_PAGE_SIZE);
    const start = list.length ? page * TEAM_PAGE_SIZE + 1 : 0, end = Math.min((page + 1) * TEAM_PAGE_SIZE, list.length);
    const count = q ? `${list.length} of ${all.length} players match` : `${start}–${end} of ${list.length} players`;
    spoken.push(`${NAME[team]}: ${count}, page ${page + 1} of ${pages}.`);
    const rows = visible.map(p => `<tr class="${p.uid === uid ? "me" : ""}" data-uid="${esc(p.uid)}" tabindex="-1"${p.uid === uid ? ' aria-current="true"' : ""}>
        <td class="c-rank">${p.rank}</td>
        <th scope="row" class="c-name"><span class="nm"><img class="chibi-image tb-chibi" src="${esc(avatarUri(p.avatar, p.uid))}" alt="" loading="lazy">
          <span>${esc(p.name)}${p.uid === uid ? ` <b class="tb-you">(you)</b>` : ""}${p.today == null ? "" : `<small class="tb-today${p.today > 0 ? " up" : ""}">+${fmt(p.today)} today</small>`}</span></span></th>
        <td class="c-num">${fmt(p.streams)}</td><td class="c-num">${fmt(p.pts)}</td><td class="c-num">${p.share}%</td></tr>`).join("");
    const empty = `<tr><td colspan="5" class="muted tb-empty">${q ? `No players match “${esc(mem.q.trim())}”.` : "No players yet."}</td></tr>`;
    return `<section class="tb-col ${team}" aria-labelledby="tbColH-${team}">
      <h3 id="tbColH-${team}" class="tb-colh">${teamBadge(team)}${NAME[team]} <small>${fmt(all.length)} players</small></h3>
      <div class="tb-tablewrap"><table class="tb-table">
        <caption class="sr-only">${NAME[team]} members, ranked by points</caption>
        <thead><tr><th scope="col" class="c-rank"><span aria-hidden="true">#</span><span class="sr-only">Rank</span></th><th scope="col">Player</th>
          <th scope="col" class="c-num">Streams</th><th scope="col" class="c-num">Points</th><th scope="col" class="c-num">Share</th></tr></thead>
        <tbody>${rows || empty}</tbody></table></div>
      <div class="team-pagination">
        <span class="muted">${count}</span>
        <div class="team-page-controls">
          <button type="button" class="team-page-btn" data-team-page="${team}" data-page="${page - 1}" data-dir="prev" aria-label="Previous page, ${NAME[team]}" ${page === 0 ? "disabled" : ""}>← Prev</button>
          <span class="team-page-number">${page + 1} / ${pages}</span>
          <button type="button" class="team-page-btn" data-team-page="${team}" data-page="${page + 1}" data-dir="next" aria-label="Next page, ${NAME[team]}" ${page >= pages - 1 ? "disabled" : ""}>Next →</button>
        </div>
      </div></section>`;
  }).join("");
  if (announce) { const live = host.querySelector("#tbLive"); if (live) live.textContent = spoken.join(" "); }
  if (focus) {                               // keep keyboard focus on the same pager button after the list redraws
    const sel = (dir) => out.querySelector(`[data-team-page="${focus.team}"][data-dir="${dir}"]:not([disabled])`);
    (sel(focus.dir) || sel(focus.dir === "next" ? "prev" : "next"))?.focus();
  }
}

function jumpToMe(host, d) {
  const me = d.me, uid = ctx.uid;
  if (!me) return;
  mem.q = "";
  const input = host.querySelector("#tbSearch");
  if (input) input.value = "";
  if (mem.view !== "both" && mem.view !== me.team) mem.view = me.team;
  const idx = (d.top || []).filter(p => p.team === me.team).findIndex(p => p.uid === uid);
  if (idx >= 0) teamPages[me.team] = Math.floor(idx / TEAM_PAGE_SIZE);
  tabChosen = true;
  setTab(host, "members");
  renderMembers(host, d, true);
  const row = [...host.querySelectorAll("tr[data-uid]")].find(r => r.dataset.uid === uid);
  if (row) {
    row.scrollIntoView({ block: "center", behavior: reduceMotion() ? "auto" : "smooth" });
    row.focus({ preventScroll: true });
  }
}

// ---- Goal cards ------------------------------------------------------------------------------------------
// Three blocks: Team Angel, Team Storm and the Boss goal. Each block shows ONE goal at a time as a card with a big bar.
// It opens on the current goal and moves to the next one by itself when the goal is reached.
// Previous / Next (or the dots) browse the finished and the coming goals.
// Bars are cumulative: with 1,500 done and the next goal at 2,000 the bar is 75% full
// (violet = earlier goals already finished, lime = progress toward this goal).
function goalBlocks(d) {
  const A = d.teams?.angel?.streams || 0, S = d.teams?.storm?.streams || 0;
  const gl = [...(d.goals || [])].sort((a, b) => a.target - b.target);
  const mil = gl.filter((g) => g.kind !== "boss"), boss = gl.filter((g) => g.kind === "boss");
  return [
    { key: "angel", title: `😇 ${NAME.angel}`, sub: "counts Team Angel's own streams", list: mil, have: A, hit: "angel", who: "each member who streamed" },
    { key: "storm", title: `⚡ ${NAME.storm}`, sub: "counts Team Storm's own streams", list: mil, have: S, hit: "storm", who: "each member who streamed" },
    { key: "boss", title: "👹 Boss goal", sub: "both teams' streams added together", list: boss, have: A + S, hit: "both", who: "everyone who streamed" },
  ].filter((b) => b.list.length);
}
const goalDone = (b, g) => (g.hit || []).includes(b.hit) || b.have >= g.target;
function goalNow(b) {                       // index of the first goal that is not finished yet (last goal if all are done)
  const i = b.list.findIndex((g) => !goalDone(b, g));
  return i < 0 ? b.list.length - 1 : i;
}

function goalCard(b) {
  const L = b.list, n = L.length, now = goalNow(b), all = L.every((g) => goalDone(b, g));
  const i = goalSel[b.key] == null ? now : Math.max(0, Math.min(n - 1, goalSel[b.key]));
  const g = L[i];
  const st = goalDone(b, g) ? "done" : i === now ? "now" : "next";
  const have = Math.min(b.have, g.target), left = Math.max(0, g.target - b.have);
  const pct = (100 * have) / g.target;
  const prevDone = i === 0 || goalDone(b, L[i - 1]);
  const prevPct = prevDone && i > 0 ? Math.min(pct, (100 * L[i - 1].target) / g.target) : 0;
  const chip = st === "done" ? "✅ Completed" : st === "now" ? "🎯 In progress" : "🔒 Coming up";
  const bar = st === "done"
    ? `<i class="f" style="left:0;width:100%"></i>`
    : `<i class="d" style="left:0;width:${prevPct}%"></i><i class="p" style="left:${prevPct}%;width:${pct - prevPct}%"></i>`;
  const state = (x, k) => goalDone(b, x) ? "completed" : k === now ? "in progress" : "coming up";
  const dots = L.map((x, k) => `<button type="button" class="gc-dot ${goalDone(b, x) ? "done" : k === now ? "now" : ""} ${k === i ? "sel" : ""}" data-gc="go" data-key="${b.key}" data-i="${k}" aria-label="Goal ${k + 1} of ${n}: ${fmt(x.target)} streams, ${state(x, k)}"${k === i ? ' aria-current="true"' : ""}></button>`).join("");
  return `<section class="gc-card ${b.key} ${st}" aria-label="${esc(b.title)} goals">
    <div class="gc-head"><span class="gc-title">${esc(b.title)}</span><span class="gc-chip ${st}">${chip}</span></div>
    <div class="gc-sub">${esc(b.sub)}</div>
    <div class="gc-target">${fmt(g.target)} <small>streams</small></div>
    <div class="gc-reward">🎁 +${g.mp} MP for ${b.who}</div>
    <div class="gc-bar ${st}" role="progressbar" aria-valuemin="0" aria-valuemax="${g.target}" aria-valuenow="${have}" aria-label="${esc(b.title)}: ${fmt(have)} of ${fmt(g.target)} streams">${bar}</div>
    <div class="gc-nums"><span>${fmt(have)} / ${fmt(g.target)}</span><span>${st === "done" ? "Goal reached 🎉" : `${fmt(left)} to go`}</span></div>
    ${all ? `<p class="gc-all">🏆 All ${n} goals reached!</p>` : ""}
    <div class="gc-nav">
      <button type="button" class="gc-btn" data-gc="prev" data-key="${b.key}"${i === 0 ? " disabled" : ""}>‹ Previous</button>
      <span class="gc-pos">Goal ${i + 1} of ${n}</span>
      <button type="button" class="gc-btn" data-gc="next" data-key="${b.key}"${i === n - 1 ? " disabled" : ""}>Next ›</button>
    </div>
    <div class="gc-dots">${dots}</div>
    ${i !== now ? `<button type="button" class="gc-back" data-gc="now" data-key="${b.key}">↩ Back to the current goal</button>` : ""}
  </section>`;
}

function renderGoalCards(host, d, focus) {
  const el = host.querySelector("#teamGoalCards");
  if (!el) return;
  const blocks = goalBlocks(d);
  el.innerHTML = blocks.map(goalCard).join("") || `<p class="muted">No goals yet.</p>`;
  el.onclick = (e) => {
    const btn = e.target.closest("[data-gc]");
    if (!btn || btn.disabled) return;
    const key = btn.dataset.key, b = blocks.find((x) => x.key === key);
    if (!b) return;
    const now = goalNow(b), at = goalSel[key] == null ? now : goalSel[key], act = btn.dataset.gc;
    const to = act === "prev" ? at - 1 : act === "next" ? at + 1 : act === "go" ? Number(btn.dataset.i) : now;
    const clamped = Math.max(0, Math.min(b.list.length - 1, to));
    goalSel[key] = clamped === now ? null : clamped;
    renderGoalCards(host, d, { key, act, i: btn.dataset.i });
  };
  if (focus) {                               // keep keyboard / screen-reader focus on the same control
    const sel = `[data-key="${focus.key}"][data-gc="${focus.act}"]${focus.act === "go" ? `[data-i="${focus.i}"]` : ""}:not([disabled])`;
    (el.querySelector(sel) || el.querySelector(`[data-key="${focus.key}"].gc-btn:not([disabled])`))?.focus();
  }
}

function wire(host, d, R) {
  host._R = R;
  host.onclick = (e) => {
    const t = e.target.closest("[data-tab],[data-view],[data-team-page],[data-act]");
    if (!t || t.disabled || !host.contains(t)) return;
    if (t.dataset.tab) { tabChosen = true; return setTab(host, t.dataset.tab); }
    if (t.dataset.view) { mem.view = t.dataset.view; return renderMembers(host, d, true); }
    if (t.dataset.teamPage) {
      const team = t.dataset.teamPage;
      teamPages[team] = Number(t.dataset.page);
      return renderMembers(host, d, true, { team, dir: t.dataset.dir });
    }
    if (t.dataset.act === "jump") return jumpToMe(host, d);
    if (t.dataset.act && R) return resultAction(host, t.dataset.act, d, R);
  };
  // arrow keys move between tabs (WAI-ARIA tabs pattern)
  host.onkeydown = (e) => {
    const t = e.target.closest?.('[role="tab"]');
    if (!t) return;
    const ids = curTabs.map(x => x[0]);
    let i = ids.indexOf(t.dataset.tab);
    if (e.key === "ArrowRight") i = (i + 1) % ids.length;
    else if (e.key === "ArrowLeft") i = (i - 1 + ids.length) % ids.length;
    else if (e.key === "Home") i = 0;
    else if (e.key === "End") i = ids.length - 1;
    else return;
    e.preventDefault();
    setTab(host, ids[i], true);
  };
  host.oninput = (e) => {
    if (e.target.id !== "tbSearch") return;
    mem.q = e.target.value;
    teamPages = { angel: 0, storm: 0 };
    renderMembers(host, d, true);
  };
  host.onchange = (e) => {
    if (e.target.id !== "tbKind") return;
    const msg = $("tbMsg");
    if (msg) msg.innerHTML = (e.target.value === "cheer" ? CHEER : TAUNT).map((t, i) => `<option value="${i + 1}">${esc(t)}</option>`).join("");
  };
  const kind = $("tbKind"), msg = $("tbMsg"), send = $("tbSend");
  if (send) send.onclick = async () => {
    send.disabled = true;
    const { error } = await supabase.rpc("team_post_banner", { p_kind: kind.value, p_preset: Number(msg.value) });
    if (error) { $("tbNote").textContent = error.message; send.disabled = false; return; }
    tab = "activity";
    showTeam(ctx);
  };
}

function cards(host, c) {
  const own = new Set(c.owned || []), el = host.querySelector("#teamCards");
  if (!el) return;
  el.innerHTML = `<div class="panel"><h3>Storm Cards (${own.size}/${c.catalog.length})</h3><div class="team-cardgrid">${c.catalog.map(k => own.has(k.id)
    ? `<div class="team-tcard ${k.rarity}" title="${esc(k.blurb)}"><span>${k.emoji}</span><b>${esc(k.name)}</b><small>${k.rarity}</small></div>`
    : `<div class="team-tcard locked"><span>❔</span><b>???</b><small>${k.rarity}</small></div>`).join("")}</div>
    <p class="muted">Everyone who plays a season gets a card from the crate. The top players get better odds.</p></div>`;
}

function hof(host, list) {
  const el = host.querySelector("#teamHof");
  if (!el) return;
  el.innerHTML = `<div class="panel"><h3>🏛️ Hall of Fame</h3>${list.map(s => `<p><b>${esc(s.name)}</b> — ${s.winner ? NAME[s.winner] : "?"} won<br>
    ${(s.champions || []).map(c => `${["", "🥇", "🥈", "🥉"][c.rank] || ""} ${esc(c.name)}`).join(" · ")}
    ${(s.mvps || []).length ? `<br><span class="muted">${s.mvps.map(m => `${esc(m.title || "MVP")}: ${esc(m.name)}`).join(" · ")}</span>` : ""}</p>`).join("")}</div>`;
}

// ======================================================================================================
// SEASON RESULTS: the end-of-season screen (reveal animation, podium, "your season", downloads)
// Data comes from get_team_results (supabase-update-v45). If that is not installed yet we rebuild the
// essentials from get_team_battle, so the page still works.
// ======================================================================================================
const TEAM_INFO = {
  angel: { name: "Team Angel", short: "Angel", emoji: "🪽", color: "#F3A9CC", deep: "#8e3a78", tag: "Halos up! The Angels shone the brightest." },
  storm: { name: "Team Storm", short: "Storm", emoji: "⚡", color: "#8D9BFF", deep: "#2f3fc4", tag: "The thunder rolled and the Storm took the crown!" },
};
const RES_CHAMP_MP = { 1: 500, 2: 300, 3: 200 };           // same numbers as team_finalize_core in the SQL
const KIND_LABEL = {
  team_win: "👑 Winning team reward", team_consolation: "🎁 Team reward",
  tier_bronze: "🥉 Bronze streamer", tier_silver: "🥈 Silver streamer", tier_gold: "🥇 Gold streamer",
  top1: "⭐ #1 in your team", top2: "⭐ #2 in your team", top3: "⭐ #3 in your team", top4: "⭐ #4 in your team", top5: "⭐ #5 in your team",
  champion_1: "🏆 Season champion #1", champion_2: "🏆 Season champion #2", champion_3: "🏆 Season champion #3",
};
const KIND_ROLLS = { top1: 3, top2: 2, top3: 2, top4: 1, top5: 1 };
let rv = { timers: [], raf: 0, ran: false };
const slug = (t) => String(t || "season").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "season";

function fallbackResults(d) {
  const s = d.season, A = d.teams.angel || {}, S = d.teams.storm || {};
  const win = Number(A.avg || 0) > Number(S.avg || 0) || (Number(A.avg || 0) === Number(S.avg || 0) && Number(A.total || 0) >= Number(S.total || 0)) ? "angel" : "storm";
  const rounds = { angel: 0, storm: 0, tie: 0 };
  (d.rounds || []).forEach(r => { rounds[r.winner] = (rounds[r.winner] || 0) + 1; });
  const top = [];
  for (const t of ["angel", "storm"]) top.push(...(d.top || []).filter(p => p.team === t && p.streams > 0).slice(0, 5));
  const goals = (d.goals || []).reduce((n, g) => n + (g.hit || []).length, 0);
  const active = (d.top || []).filter(p => p.streams > 0).length;
  return {
    fallback: true, season: { id: s.id, name: s.name, starts_on: s.starts_on, ends_on: s.ends_on },
    results: { winner: win, teams: { angel: { ...A, points: A.total }, storm: { ...S, points: S.total } }, top, champions: d.champions || [],
               roles: d.roles || {}, rounds, goals, players: active, streams: Number(A.streams || 0) + Number(S.streams || 0) },
    me: d.me ? { team: d.me.team, streams: d.me.streams, pts: d.me.pts, rank: d.me.rank, share: d.me.share } : null,
    participated: !!d.me && d.me.streams > 0,
    rewards: (d.trophies || []).filter(t => t.season === s.name && t.kind !== "participant"),
  };
}

function resultsHTML(d, R) {
  const res = R.results, s = R.season, win = res.winner === "storm" ? "storm" : "angel", lose = win === "angel" ? "storm" : "angel";
  const W = TEAM_INFO[win], T = res.teams || {}, av = (c) => esc(ctx.avatarUri(c.avatar, c.uid));
  const chibi = (c, cls) => `<img class="chibi-image ${cls}" src="${av(c)}" alt="" loading="lazy">`;
  const side = (k) => {
    const t = T[k] || {}, I = TEAM_INFO[k];
    return `<div class="rs-side ${k}${k === win ? " won" : ""}">${teamBadge(k)}<b class="rs-sidename">${I.name}</b>
      <span class="rs-score" data-to="${Number(t.avg || 0)}">${Number(t.avg || 0).toFixed(1)}</span>
      <small>average points per active member</small><span class="rs-tot">${fmt(t.total)} total points</span></div>`;
  };
  const champs = (res.champions || []).slice(0, 3).map(c => `<li class="rs-pod p${c.rank} ${c.team}">
      <span class="rs-medal" aria-hidden="true">${["🥇", "🥈", "🥉"][c.rank - 1]}</span>${chibi(c, "rs-pod-img")}
      <b class="rs-pod-name">${esc(c.name)}${c.uid === ctx.uid ? ' <span class="tb-you">(you)</span>' : ""}</b>
      <span class="rs-pod-team">${TEAM_INFO[c.team]?.emoji || ""} ${TEAM_INFO[c.team]?.short || ""}</span>
      <span class="rs-pod-n">${fmt(c.streams)} streams</span><span class="rs-pod-mp">+${RES_CHAMP_MP[c.rank]} MP</span>
      <span class="rs-pod-block" aria-hidden="true">${c.rank}</span></li>`).join("");
  const stars = (k) => (res.top || []).filter(p => p.team === k).slice(0, 5).map(p => `<li class="${p.uid === ctx.uid ? "me" : ""}">
      <span class="rs-rk">${p.rank}</span>${chibi(p, "rs-star-img")}
      <span class="rs-nm">${esc(p.name)}${p.uid === ctx.uid ? ' <b class="tb-you">(you)</b>' : ""}<small>${p.rank === 1 ? (k === "angel" ? "Angel MVP" : "Storm Commander") : p.rank <= 3 ? TEAM_INFO[k].short + " Ace" : "Team star"}</small></span>
      <span class="rs-num">${fmt(p.streams)}<small>streams</small></span></li>`).join("");

  const Rl = res.roles || {}, rn = res.rounds || {};
  const roles = [["🏃", "Marathoner", "most streams", Rl.marathoner], ["🧭", "Explorer", "most different songs", Rl.explorer],
                 ["🌅", "Early Bird", "streams 5 to 11 AM KST", Rl.early], ["🌙", "Night Owl", "streams 10 PM to 4 AM KST", Rl.night]]
    .filter(x => x[3]).map(x => `<li><span class="rs-role-i" aria-hidden="true">${x[0]}</span><span><b>${x[1]}</b> ${esc(x[3].name)}<small>${fmt(x[3].v)} · ${x[2]}</small></span></li>`).join("");
  const facts = `<li><b>${fmt(res.players)}</b><small>players streamed</small></li><li><b>${fmt(res.streams)}</b><small>streams in total</small></li>
      <li><b>${rn.angel || 0}–${rn.storm || 0}${rn.tie ? `–${rn.tie}` : ""}</b><small>daily rounds (Angel–Storm${rn.tie ? "–tie" : ""})</small></li><li><b>${fmt(res.goals)}</b><small>goals unlocked</small></li>`;

  // ---- your season
  const me = R.me, rew = R.rewards || [], total = rew.reduce((a, t) => a + (Number(t.mp) || 0), 0), rolls = rew.reduce((a, t) => a + (KIND_ROLLS[t.kind] || 0), 0);
  let mine;
  if (!me || !(me.streams > 0)) {
    mine = `<div class="rs-me quiet"><h3>Your season</h3><p>You didn't stream this season, so there are no rewards to show. The next battle is your chance! ${ico("💖")}</p></div>`;
  } else {
    const won = me.team === win, I = TEAM_INFO[me.team];
    mine = `<div class="rs-me ${me.team}${won ? " won" : ""}"><h3>Your season</h3>
      <p class="rs-me-head">${won ? `${ico("🎉")} Your team won! You helped ${I.name} take the crown.` : `${ico(I.emoji)} ${I.name} fought hard. Thank you for every stream!`}</p>
      <ul class="rs-facts rs-me-facts"><li><b>#${me.rank}</b><small>in ${I.short}</small></li>${me.overall ? `<li><b>#${me.overall}</b><small>overall</small></li>` : ""}
        <li><b>${fmt(me.streams)}</b><small>streams</small></li><li><b>${me.share}%</b><small>of the team's points</small></li></ul>
      ${rew.length ? `<table class="rs-rewards"><caption class="sr-only">Your rewards</caption><tbody>${rew.map(t => `<tr><th scope="row">${esc(KIND_LABEL[t.kind] || String(t.kind).replace(/_/g, " "))}${t.title ? ` <small>${esc(t.title)}</small>` : ""}</th><td>+${fmt(t.mp)} MP</td></tr>`).join("")}</tbody>
        <tfoot><tr><th scope="row">Total</th><td>+${fmt(total)} MP</td></tr></tfoot></table>
        <p class="muted tb-small">${rolls ? `${ico("🎲")} +${rolls} bonus roll${rolls === 1 ? "" : "s"} · ` : ""}${ico("🃏")} a new Storm Card was added to your collection (see the Awards tab).</p>`
        : `<p class="muted">Rewards are paid automatically. If you don't see them yet, check again in a few minutes.</p>`}
    </div>`;
  }

  const summary = `${W.name} won ${esc(s.name)} with ${Number((T[win] || {}).avg || 0).toFixed(1)} average points per active member, against ${Number((T[lose] || {}).avg || 0).toFixed(1)} for ${TEAM_INFO[lose].name}.`;
  return `<section class="tb-results ${win}" aria-labelledby="tbResH">
    <p class="sr-only">${summary}</p>
    <div class="rs-stage s1 s2 s3 s4 ${win}" id="rsStage">
      <canvas class="rs-confetti" id="rsConfetti" aria-hidden="true"></canvas>
      <div class="rs-sky" aria-hidden="true"></div>
      <p class="rs-kicker">${ico("✨")} SEASON COMPLETE ${ico("✨")}</p>
      <h2 class="rs-title" id="tbResH">${esc(s.name)}</h2>
      <p class="rs-sub rs-s1">Every stream counted. The final scores are in…</p>
      <div class="rs-versus rs-s2" aria-hidden="true">${side("angel")}<div class="rs-vs">VS</div>${side("storm")}</div>
      <div class="rs-winner rs-s3">
        <div class="rs-crown" aria-hidden="true">👑</div>
        <p class="rs-winlabel">AND THE WINNER IS</p>
        <p class="rs-winname ${win}">${teamBadge(win)}${W.name.toUpperCase()}</p>
        <p class="rs-wintag">${ico(W.emoji)} ${W.tag}</p>
      </div>
      <div class="rs-actions"><button type="button" class="tb-btn rs-ghost" data-act="rs-skip">⏭ Skip</button>
        <button type="button" class="tb-btn rs-ghost" data-act="rs-replay">▶ Replay the reveal</button></div>
    </div>

    <div class="rs-rest on" id="rsRest">
      <h2 class="tb-h">${ico("🏆")} Season champions</h2>
      ${champs ? `<ol class="rs-podium">${champs}</ol>` : `<p class="muted">No champions this season.</p>`}

      <h2 class="tb-h">${ico("⭐")} Stars of each team</h2>
      <div class="rs-two"><section class="rs-col angel" aria-label="Team Angel stars"><h3>${teamBadge("angel")}Team Angel</h3><ol class="rs-list">${stars("angel") || '<li class="muted">No streams.</li>'}</ol></section>
        <section class="rs-col storm" aria-label="Team Storm stars"><h3>${teamBadge("storm")}Team Storm</h3><ol class="rs-list">${stars("storm") || '<li class="muted">No streams.</li>'}</ol></section></div>

      <h2 class="tb-h">${ico("🎖️")} Season highlights</h2>
      <ul class="rs-facts">${facts}</ul>
      ${roles ? `<ul class="rs-roles">${roles}</ul>` : ""}

      ${mine}

      <h2 class="tb-h">${ico("💾")} Keep it</h2>
      <p class="muted tb-small">Download a picture to share, or the full table of results.</p>
      <div class="rs-dl">
        ${me && me.streams > 0 ? `<button type="button" class="tb-btn" data-act="dl-card">${ico("🖼️")} My result card (PNG)</button>` : ""}
        <button type="button" class="tb-btn" data-act="dl-recap">${ico("🏆")} Season recap poster (PNG)</button>
        <button type="button" class="tb-btn" data-act="dl-csv">${ico("📊")} All results (CSV)</button>
        <button type="button" class="tb-btn" data-act="copy-tweet">${ico("📋")} Copy share text</button>
      </div>
      <p id="rsNote" class="muted tb-small" role="status" aria-live="polite"></p>
    </div>
  </section>`;
}

// ---- the reveal -----------------------------------------------------------------------------------------
function stopReveal() {
  rv.timers.forEach(clearTimeout); rv.timers = [];
  if (rv.raf) cancelAnimationFrame(rv.raf);
  rv.raf = 0; rv.conf = null;
}
const seenKey = (R) => `tbReveal-${R?.season?.id}`;
function wasSeen(R) { try { return localStorage.getItem(seenKey(R)) === "1"; } catch { return false; } }
function markSeen(R) { try { localStorage.setItem(seenKey(R), "1"); } catch { /* private mode: fine */ } }

function setStage(host, n) {
  const st = host.querySelector("#rsStage");
  if (!st) return;
  for (let i = 1; i <= 4; i++) st.classList.toggle("s" + i, n >= i);
  host.querySelector("#rsRest")?.classList.toggle("on", n >= 4);
}
function showFinalScores(host) {
  host.querySelectorAll(".rs-score").forEach(el => { el.textContent = Number(el.dataset.to || 0).toFixed(1); });
}
function maybeReveal(host, R) {
  if (rv.ran || !R || !host.querySelector("#rsStage")) return;
  rv.ran = true;
  if (reduceMotion() || wasSeen(R)) { setStage(host, 4); showFinalScores(host); return; }
  playReveal(host, R);
}
function countUp(host) {
  const els = [...host.querySelectorAll(".rs-score")], t0 = performance.now(), dur = 2600;
  const tick = (now) => {
    const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    els.forEach(el => { el.textContent = (Number(el.dataset.to || 0) * e).toFixed(1); });
    rv.raf = k < 1 ? requestAnimationFrame(tick) : 0;
  };
  rv.raf = requestAnimationFrame(tick);
}
function playReveal(host, R) {
  stopReveal();
  const win = R.results.winner === "storm" ? "storm" : "angel";
  host.querySelectorAll(".rs-score").forEach(el => { el.textContent = "0.0"; });
  setStage(host, 0);
  const at = (ms, fn) => rv.timers.push(setTimeout(fn, ms));
  at(250, () => setStage(host, 1));
  at(1900, () => { setStage(host, 2); countUp(host); });
  at(5300, () => { setStage(host, 3); confetti(host, win); });
  at(7600, () => { setStage(host, 4); markSeen(R); });
}
function confetti(host, win) {
  const cv = host.querySelector("#rsConfetti"), st = host.querySelector("#rsStage");
  if (!cv || !st) return;
  const box = st.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1), W = box.width, H = box.height;
  cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + "px"; cv.style.height = H + "px";
  const c = cv.getContext("2d");
  c.scale(dpr, dpr);
  const cols = win === "angel" ? ["#F3A9CC", "#ffffff", "#FFE08A", "#D7FF3A", "#C9B6FF"] : ["#8D9BFF", "#ffffff", "#FFE08A", "#D7FF3A", "#6FE3FF"];
  const glyphs = win === "angel" ? ["🪽", "✨", "💖"] : ["⚡", "✨", "💙"];
  const make = (n) => Array.from({ length: n }, () => ({
    x: Math.random() * W, y: -20 - Math.random() * H * 0.6, vx: (Math.random() - 0.5) * 2.2, vy: 2 + Math.random() * 3.2,
    rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.25, s: 6 + Math.random() * 8,
    col: cols[Math.floor(Math.random() * cols.length)], g: Math.random() < 0.14 ? glyphs[Math.floor(Math.random() * glyphs.length)] : null,
  }));
  let ps = make(150);
  const t0 = performance.now();
  let second = false;
  const frame = (now) => {
    const t = now - t0;
    if (!second && t > 1400) { second = true; ps = ps.concat(make(100)); }
    c.clearRect(0, 0, W, H);
    ps.forEach(p => {
      p.x += p.vx + Math.sin((p.y + p.rot * 40) / 40) * 0.6; p.y += p.vy; p.rot += p.vr;
      c.save(); c.translate(p.x, p.y); c.rotate(p.rot);
      c.globalAlpha = Math.max(0, Math.min(1, (8200 - t) / 1500));
      if (p.g) { c.font = `${p.s * 2.2}px serif`; c.fillText(p.g, 0, 0); }
      else { c.fillStyle = p.col; c.fillRect(-p.s / 2, -p.s / 3, p.s, p.s * 0.66); }
      c.restore();
    });
    if (t < 8200) rv.raf = requestAnimationFrame(frame);
    else { c.clearRect(0, 0, W, H); rv.raf = 0; }
  };
  if (rv.raf) cancelAnimationFrame(rv.raf);
  rv.raf = requestAnimationFrame(frame);
}

// ---- downloads --------------------------------------------------------------------------------------------
const loadImg = (src) => new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
function saveBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function fitText(c, text, x, y, maxW, px, weight = 800) {
  let size = px;
  do { c.font = `${weight} ${size}px "Pretendard", "Segoe UI", system-ui, sans-serif`; size -= 2; } while (c.measureText(text).width > maxW && size > 18);
  c.fillText(text, x, y);
}
async function drawPoster(kind, d, R) {
  const W = 1080, H = 1350, res = R.results, win = res.winner === "storm" ? "storm" : "angel", I = TEAM_INFO[win];
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const c = cv.getContext("2d"); c.textAlign = "center";
  const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, "#0d0824"); g.addColorStop(0.55, "#221150"); g.addColorStop(1, I.deep);
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  const rg = c.createRadialGradient(W / 2, 330, 40, W / 2, 330, 640); rg.addColorStop(0, I.color + "88"); rg.addColorStop(1, "transparent");
  c.fillStyle = rg; c.fillRect(0, 0, W, H);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 160; i++) { c.globalAlpha = 0.25 + rnd() * 0.6; c.fillStyle = "#fff"; c.beginPath(); c.arc(rnd() * W, rnd() * H, 0.8 + rnd() * 2.2, 0, 6.3); c.fill(); }
  c.globalAlpha = 1; c.strokeStyle = "#D7FF3A"; c.lineWidth = 6; rr(c, 28, 28, W - 56, H - 56, 36); c.stroke();
  c.fillStyle = "#D7FF3A"; c.font = '800 30px "Segoe UI", system-ui, sans-serif'; c.fillText("B E A T   T H E   A N G E L   B I T E  ·  T E A M   B A T T L E", W / 2, 96);
  c.fillStyle = "#fff"; fitText(c, R.season.name, W / 2, 190, 900, 92);
  const badge = await loadImg(`./assets/team-${win}-badge.png`);
  const own = (d.top || []).find(p => p.uid === ctx.uid);

  if (kind === "recap") {
    c.fillStyle = "#ffffffcc"; c.font = '700 34px "Segoe UI", system-ui, sans-serif'; c.fillText("👑  THE WINNER  👑", W / 2, 290);
    if (badge) c.drawImage(badge, W / 2 - 70, 310, 140, 140);
    c.fillStyle = I.color; fitText(c, I.name.toUpperCase(), W / 2, 530, 900, 120, 900);
    c.fillStyle = "#fff"; c.font = '600 32px "Segoe UI", system-ui, sans-serif'; c.fillText(I.tag, W / 2, 585);
    const T = res.teams || {}; let x = 270;
    for (const k of ["angel", "storm"]) {
      const t = T[k] || {}, K = TEAM_INFO[k];
      c.fillStyle = k === win ? K.color : "#ffffffaa"; fitText(c, Number(t.avg || 0).toFixed(1), x, 700, 360, 92, 900);
      c.fillStyle = "#ffffffcc"; c.font = '600 26px "Segoe UI", system-ui, sans-serif';
      c.fillText(`${K.emoji} ${K.short} · avg per active member`, x, 745); c.fillText(`${fmt(t.total)} total points`, x, 782); x += 540;
    }
    c.fillStyle = "#ffffff55"; c.font = '800 40px "Segoe UI", system-ui, sans-serif'; c.fillText("VS", W / 2, 700);
    c.fillStyle = "#D7FF3A"; c.font = '800 34px "Segoe UI", system-ui, sans-serif'; c.fillText("SEASON CHAMPIONS", W / 2, 880);
    const champs = (res.champions || []).slice(0, 3), xs = [540, 200, 880];
    for (let i = 0; i < champs.length; i++) {
      const ch = champs[i], cx = xs[i], img = await loadImg(ctx.avatarUri(ch.avatar, ch.uid)), cy = i === 0 ? 1010 : 1040;
      c.save(); c.beginPath(); c.arc(cx, cy, i === 0 ? 70 : 56, 0, 6.3); c.clip();
      if (img) c.drawImage(img, cx - (i === 0 ? 70 : 56), cy - (i === 0 ? 70 : 56), (i === 0 ? 140 : 112), (i === 0 ? 140 : 112)); else { c.fillStyle = "#ffffff22"; c.fill(); }
      c.restore();
      c.strokeStyle = TEAM_INFO[ch.team]?.color || "#fff"; c.lineWidth = 5; c.beginPath(); c.arc(cx, cy, i === 0 ? 70 : 56, 0, 6.3); c.stroke();
      c.fillStyle = "#fff"; c.font = '700 40px "Segoe UI", system-ui, sans-serif'; c.fillText(["🥇", "🥈", "🥉"][i], cx, cy - (i === 0 ? 82 : 68));
      c.fillStyle = "#fff"; fitText(c, ch.name, cx, cy + (i === 0 ? 118 : 104), 300, 38);
      c.fillStyle = "#ffffffbb"; c.font = '600 26px "Segoe UI", system-ui, sans-serif'; c.fillText(`${fmt(ch.streams)} streams`, cx, cy + (i === 0 ? 154 : 140));
    }
    c.fillStyle = "#ffffffcc"; c.font = '600 28px "Segoe UI", system-ui, sans-serif';
    c.fillText(`${fmt(res.players)} players · ${fmt(res.streams)} streams · ${fmt(res.goals)} goals unlocked`, W / 2, 1262);
  } else {
    const me = R.me, rew = R.rewards || [], total = rew.reduce((a, t) => a + (Number(t.mp) || 0), 0), MI = TEAM_INFO[me.team], won = me.team === win;
    c.fillStyle = "#ffffffcc"; c.font = '700 32px "Segoe UI", system-ui, sans-serif';
    c.fillText(won ? `${I.emoji}  ${I.name} WON THE SEASON  ${I.emoji}` : `${I.name} won · ${MI.name} fought hard`, W / 2, 275);
    const img = own ? await loadImg(ctx.avatarUri(own.avatar, own.uid)) : null;
    c.save(); c.beginPath(); c.arc(W / 2, 430, 120, 0, 6.3); c.clip();
    if (img) c.drawImage(img, W / 2 - 120, 310, 240, 240); else { c.fillStyle = "#ffffff22"; c.fill(); }
    c.restore(); c.strokeStyle = MI.color; c.lineWidth = 8; c.beginPath(); c.arc(W / 2, 430, 120, 0, 6.3); c.stroke();
    c.fillStyle = "#fff"; fitText(c, own?.name || "My season", W / 2, 625, 900, 84);
    c.fillStyle = MI.color; c.font = '800 40px "Segoe UI", system-ui, sans-serif'; c.fillText(`${MI.emoji} ${MI.name.toUpperCase()}`, W / 2, 685);
    const stats = [[`#${me.rank}`, `in ${MI.short}`], [fmt(me.streams), "streams"], [`${me.share}%`, "of team points"]];
    stats.forEach((s, i) => {
      const x = 220 + i * 320; rr(c, x - 135, 735, 270, 170, 26); c.fillStyle = "#ffffff18"; c.fill();
      c.fillStyle = "#fff"; fitText(c, s[0], x, 825, 240, 74, 900); c.fillStyle = "#ffffffbb"; c.font = '600 26px "Segoe UI", system-ui, sans-serif'; c.fillText(s[1], x, 872);
    });
    c.fillStyle = "#D7FF3A"; c.font = '900 76px "Segoe UI", system-ui, sans-serif'; c.fillText(`+${fmt(total)} MP`, W / 2, 1010);
    c.fillStyle = "#ffffffcc"; c.font = '600 28px "Segoe UI", system-ui, sans-serif';
    rew.slice(0, 4).forEach((t, i) => c.fillText(`${KIND_LABEL[t.kind] || t.kind}  ·  +${fmt(t.mp)} MP`, W / 2, 1070 + i * 42));
    if (me.overall) { c.fillStyle = "#ffffffaa"; c.font = '600 28px "Segoe UI", system-ui, sans-serif'; c.fillText(`Overall rank #${me.overall}`, W / 2, 1262); }
  }
  c.fillStyle = "#ffffff88"; c.font = '600 22px "Segoe UI", system-ui, sans-serif'; c.fillText("Fan-made · unofficial", W / 2, 1306);
  return cv;
}
function csvCell(v) { let t = String(v ?? ""); if (/^[=+\-@]/.test(t)) t = "'" + t; return `"${t.replace(/"/g, '""')}"`; }
function downloadCsv(d, R) {
  const rows = [["team", "rank_in_team", "player", "streams", "points", "share_percent"]];
  (d.top || []).forEach(p => rows.push([p.team, p.rank, p.name, p.streams, p.pts, p.share]));
  saveBlob(new Blob(["\ufeff" + rows.map(r => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }), `${slug(R.season.name)}-results.csv`);
}
function shareText(d, R) {
  const res = R.results, win = res.winner === "storm" ? "storm" : "angel", W = TEAM_INFO[win], me = R.me;
  const mine = me && me.streams > 0 ? ` I finished #${me.rank} on ${TEAM_INFO[me.team].name} with ${fmt(me.streams)} streams ${TEAM_INFO[me.team].emoji}` : "";
  return `${W.emoji} ${W.name} won ${R.season.name} of Beat The Angel Bite!${mine}\n#TXT #MOA #BeatTheAngelBite`;
}
async function resultAction(host, act, d, R) {
  const note = (t) => { const el = host.querySelector("#rsNote"); if (el) el.textContent = t; };
  try {
    if (act === "rs-skip") { stopReveal(); setStage(host, 4); showFinalScores(host); markSeen(R); return; }
    if (act === "rs-replay") { rv.ran = true; playReveal(host, R); host.querySelector("#rsStage")?.scrollIntoView({ block: "start", behavior: reduceMotion() ? "auto" : "smooth" }); return; }
    if (act === "dl-csv") { downloadCsv(d, R); note("Saved the results table."); return; }
    if (act === "copy-tweet") {
      const txt = shareText(d, R);
      try { await navigator.clipboard.writeText(txt); note("Copied! Paste it into your post."); } catch { note(txt); }
      return;
    }
    if (act === "dl-card" || act === "dl-recap") {
      note("Making your picture…");
      const cv = await drawPoster(act === "dl-card" ? "me" : "recap", d, R);
      cv.toBlob(b => { if (!b) { note("Sorry, the picture could not be made on this device."); return; }
        saveBlob(b, `${slug(R.season.name)}-${act === "dl-card" ? "my-result" : "recap"}.png`); note("Saved to your downloads."); }, "image/png");
    }
  } catch (e) { console.error("Result action:", e); note("Something went wrong. Please try again."); }
}

// ---- season over, results not ready yet ------------------------------------------------------------------
function countdownText(s) {
  const left = finalAt(s) - Date.now();
  if (left <= 0) return " (any moment now)";
  const h = Math.floor(left / 3600000), m = Math.floor((left % 3600000) / 60000);
  return ` (in ${h ? h + " h " : ""}${m} min)`;
}
async function watchForResults(host, d) {
  if (!document.body.contains(host) || host.offsetParent === null || document.visibilityState !== "visible") return;
  const cd = host.querySelector("#tbCountdown");
  if (cd) cd.textContent = countdownText(d.season);
  try {
    const { data } = await supabase.rpc("get_team_battle");
    if (data?.season?.finalized) { clearInterval(phaseTimer); showTeam(ctx); }
  } catch { /* try again next minute */ }
}
