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
  const host = $("teamBody");
  if (!host) return;
  host.innerHTML = `<p class="muted" role="status">Loading the battle…</p>`;
  try {
    await supabase.rpc("team_join");
    const { data: d, error } = await supabase.rpc("get_team_battle");
    if (error) throw error;
    if (!d?.season) { host.innerHTML = `<p class="muted">No season yet. Check back soon!</p>`; return; }
    // phones: open on your own team; wider screens: both teams side by side
    mem.view = d.me && window.matchMedia?.("(max-width: 899px)").matches ? d.me.team : "both";
    host.innerHTML = render(d);
    renderMembers(host, d);
    renderGoalCards(host, d);
    wire(host, d);
    setTab(host, tab);
    supabase.rpc("get_team_cards").then(({ data }) => data && cards(host, data));
    supabase.rpc("get_team_hof").then(({ data }) => data?.length && hof(host, data));
  } catch (e) {
    host.innerHTML = `<p class="muted">Team Battle isn't set up yet (run supabase-update-v31 and v32).</p>`;
  }
}

// ---- Page layout --------------------------------------------------------------------------------------------
function leadLine(d) {
  const A = d.teams.angel || {}, S = d.teams.storm || {};
  const a = Number(A.avg || 0), b = Number(S.avg || 0), done = d.season.finalized;
  if (a === b) return `${done ? "Final result: a tie." : "The teams are tied"} (${a} average points per active member).`;
  const lead = a > b ? "angel" : "storm", hi = Math.max(a, b), lo = Math.min(a, b);
  return `${done ? "Final result: " : ""}<b>${NAME[lead]}</b> ${done ? "won" : "leads"} with ${hi} average points per active member, against ${lo}.`;
}

function render(d) {
  const A = d.teams.angel || {}, S = d.teams.storm || {}, s = d.season, me = d.me;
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
      <p class="tb-me-note">${me.eligible ? `${ico("✅")} Team reward unlocked.` : `${need} more stream${need === 1 ? "" : "s"} to unlock team rewards (${fmt(me.streams)} / ${s.min_streams}).`}</p>
      <p class="muted tb-small">${rank} · ${fmt(d.lifetime)} lifetime team streams${d.seasons_played >= 3 ? " · " + ico("🎖️") + " Veteran" : ""} · ${ico("🃏")} ${d.cards} cards</p>
      <button type="button" class="tb-btn" data-act="jump">${ico("📍")} Find me in the member list</button>
    </section>`;
  }

  const power = d.power ? `<div class="panel team-power" role="status">${ico("⚡")} POWER HOUR! Streams count double until ${new Date(d.power.ends_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</div>` : "";

  const mvp = (d.mvp || []).map(m => `<span class="team-pill ${m.team}">${ico("⭐")} ${esc(m.name)} (${NAME[m.team]})</span>`).join(" ");
  const R = d.roles || {};
  const roles = [["🏃", "Marathoner", R.marathoner], ["🧭", "Explorer", R.explorer], ["🌅", "Early Bird", R.early], ["🌙", "Night Owl", R.night]]
    .filter(x => x[2]).map(x => `<span class="team-pill">${ico(x[0])} ${x[1]}: ${esc(x[2].name)} (${fmt(x[2].v)})</span>`).join(" ");

  const feed = (d.feed || []).map(e => `<li class="team-ev ${e.team || ""}">${ico(ICON[e.kind] || "•")} ${esc(e.msg)}</li>`).join("");
  const winTxt = { angel: "Angel won", storm: "Storm won", tie: "Tie" };
  const rounds = (d.rounds || []).slice(0, 14).map(r => `<span class="team-pill ${r.winner}">${esc(String(r.day).slice(5))} · ${ico(r.winner === "tie" ? "🤝" : r.winner === "angel" ? "🪽" : "⚡")} ${winTxt[r.winner] || esc(r.winner)}<span class="sr-only"> (Angel ${r.a}, Storm ${r.s})</span></span>`).join(" ");
  const golden = (d.golden || []).slice(0, 5).map(g => `<li>${esc(String(g.day).slice(5))}: <b>${esc(g.title)}</b></li>`).join("");

  const banners = (d.banners || []).map(b => `<li class="team-ev ${b.team}">${ico(b.kind === "cheer" ? "📣" : "😜")} <b>${esc(b.name)}</b> (${NAME[b.team] || b.team}): ${esc((b.kind === "cheer" ? CHEER : TAUNT)[b.preset - 1] || "")}</li>`).join("");
  const opts = (arr) => arr.map((t, i) => `<option value="${i + 1}">${esc(t)}</option>`).join("");
  const post = me && !s.finalized ? `<div class="team-post">
      <label class="tb-field">Type<select id="tbKind"><option value="cheer">Cheer</option><option value="taunt">Light taunt</option></select></label>
      <label class="tb-field">Message<select id="tbMsg">${opts(CHEER)}</select></label>
      <button id="tbSend" type="button" class="tb-btn">Post (visible for 24h)</button><span id="tbNote" class="muted" role="status"></span></div>` : "";

  const champs = (d.champions || []).map((c, i) => `<span class="team-pill">${ico(["🥇", "🥈", "🥉"][i])} ${["1st", "2nd", "3rd"][i]}: ${esc(c.name)} (${fmt(c.streams)} streams)</span>`).join(" ");
  const troph = (d.trophies || []).filter(t => t.kind !== "participant").map(t =>
    `<span class="team-pill">${esc(t.season)}: ${esc(t.title || TIER[t.kind] || t.kind.replace(/_/g, " "))}${t.mp ? ` (+${t.mp} MP)` : ""}</span>`).join(" ");

  const tabs = TABS.map(([id, label, e]) => `<button type="button" role="tab" id="tbTab-${id}" class="tb-tab" data-tab="${id}" aria-controls="tbPanel-${id}" aria-selected="false" tabindex="-1">${ico(e)} <span>${label}</span></button>`).join("");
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

  const overview = `${power}
    <h2 class="tb-h">Who is winning?</h2>
    <p class="tb-status" role="status">${leadLine(d)}</p>
    <div class="team-bar tb-bar" role="img" aria-label="Share of total points: ${NAME.angel} ${pa} percent, ${NAME.storm} ${100 - pa} percent">
      <div class="team-fill-angel" style="width:${pa}%"></div><div class="team-fill-storm" style="width:${100 - pa}%"></div></div>
    <div class="tb-barlabels" aria-hidden="true"><span>Angel ${pa}%</span><span>Storm ${100 - pa}%</span></div>
    <div class="tb-heads">${head("angel", A)}${head("storm", S)}</div>
    <h2 class="tb-h">Power Hours</h2>${powerInfo()}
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
    ${panel("overview", overview)}${panel("members", members)}${panel("goals", goals)}${panel("activity", activity)}${panel("awards", awards)}`;
}

// ---- Tabs ---------------------------------------------------------------------------------------------------
function setTab(host, id, focus) {
  if (!TABS.some(t => t[0] === id)) id = "overview";
  tab = id;
  host.querySelectorAll('[role="tab"]').forEach(b => {
    const on = b.dataset.tab === id;
    b.setAttribute("aria-selected", on ? "true" : "false");
    b.tabIndex = on ? 0 : -1;
    b.classList.toggle("on", on);
  });
  host.querySelectorAll('[role="tabpanel"]').forEach(p => { p.hidden = p.dataset.panel !== id; });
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

function wire(host, d) {
  host.onclick = (e) => {
    const t = e.target.closest("[data-tab],[data-view],[data-team-page],[data-act]");
    if (!t || t.disabled || !host.contains(t)) return;
    if (t.dataset.tab) return setTab(host, t.dataset.tab);
    if (t.dataset.view) { mem.view = t.dataset.view; return renderMembers(host, d, true); }
    if (t.dataset.teamPage) {
      const team = t.dataset.teamPage;
      teamPages[team] = Number(t.dataset.page);
      return renderMembers(host, d, true, { team, dir: t.dataset.dir });
    }
    if (t.dataset.act === "jump") return jumpToMe(host, d);
  };
  // arrow keys move between tabs (WAI-ARIA tabs pattern)
  host.onkeydown = (e) => {
    const t = e.target.closest?.('[role="tab"]');
    if (!t) return;
    const ids = TABS.map(x => x[0]);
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
