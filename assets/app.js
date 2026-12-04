/* NBL — ligové statistiky (sezóna podle ?s=, výchozí aktuální). Statický frontend nad JSONy v data/<sezóna>/ a živou větví „live“. */
(function () {
'use strict';

const REPO = 'sturcjan-rgb/nbl2627';
// sezóna: ?s=2025-26 v adrese, jinak aktuální podle data (od července nová sezóna)
const CURRENT_SEASON = (() => { const d = new Date(), y = d.getMonth() >= 6 ? d.getFullYear() : d.getFullYear() - 1; return y + '-' + String(y + 1).slice(-2); })();
const SEASON = (() => { const q = new URLSearchParams(location.search).get('s'); return q && /^\d{4}-\d{2}$/.test(q) ? q : CURRENT_SEASON; })();
const IS_CURRENT = SEASON === CURRENT_SEASON;
const SEASON_LABEL = SEASON.replace('-', '/');
const SEASON_SHORT = SEASON.slice(2).replace('-', '/');
const DATA_REL = 'data/' + SEASON + '/';
// větev s daty = výchozí větev repa; při otevření z GitHub Pages se čte relativně
const DATA_ROOT_RAW = 'https://raw.githubusercontent.com/' + REPO + '/HEAD/data/';
const DATA_RAW = DATA_ROOT_RAW + SEASON + '/';
const LIVE_RAW = 'https://raw.githubusercontent.com/' + REPO + '/live/';
const LIVE_POLL_MS = 5000;

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const f1 = x => x == null || isNaN(x) ? '—' : (Math.round(x * 10) / 10).toFixed(1);
const f0 = x => x == null || isNaN(x) ? '—' : String(Math.round(x));
const pctS = x => x == null ? '—' : f1(x);
const signed = x => x == null || isNaN(x) ? '—' : (x > 0 ? '+' : '') + (Number.isInteger(x) ? x : f1(x));
const cls = x => x > 0 ? 'pos' : x < 0 ? 'neg' : '';
const fmtDate = iso => { if (!iso) return ''; const d = new Date(iso); return d.toLocaleDateString('cs-CZ', {day: 'numeric', month: 'numeric', timeZone: 'Europe/Prague'}) + ' ' + d.toLocaleTimeString('cs-CZ', {hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Prague'}); };
const fmtDay = iso => iso ? new Date(iso).toLocaleDateString('cs-CZ', {weekday: 'short', day: 'numeric', month: 'numeric', timeZone: 'Europe/Prague'}) : '';

/* ---------------- data ---------------- */
const cache = {};
async function getJSON(path) {
  if (cache[path]) return cache[path];
  const tries = location.protocol.startsWith('http') && !location.hostname.endsWith('githubusercontent.com')
    ? [DATA_REL + path, DATA_RAW + path] : [DATA_RAW + path];
  let err;
  for (const u of tries) {
    try {
      const r = await fetch(u, {cache: 'no-cache'});
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      cache[path] = j;
      return j;
    } catch (e) { err = e; }
  }
  throw new Error('Nepodařilo se načíst ' + path + ' (' + (err && err.message) + ')');
}
async function getLive(name) {
  if (!IS_CURRENT) return null; // živá data jen pro běžící sezónu
  // raw.githubusercontent drží soubory 5 min v cache → soubory po 5s oknech (jako srsni-data)
  const b = Math.floor(Date.now() / 5000);
  const urls = [2, 3, 4, 5].map(k => LIVE_RAW + name + '/' + (b - k) + '.json').concat(LIVE_RAW + name + '.json');
  for (const u of urls) {
    try { const r = await fetch(u, {cache: 'no-store'}); if (r.ok) return await r.json(); } catch (e) { /* další */ }
  }
  return null;
}

/* ---------------- přepínač sezóny ---------------- */
async function seasonSwitcher() {
  const el = $('#season');
  if (!el || el.dataset.ready) return;
  el.dataset.ready = '1';
  let list = [{key: SEASON, label: SEASON_LABEL}];
  for (const u of (location.protocol.startsWith('http') ? ['data/seasons.json'] : []).concat(DATA_ROOT_RAW + 'seasons.json')) {
    try { const r = await fetch(u, {cache: 'no-cache'}); if (r.ok) { list = (await r.json()).seasons || list; break; } } catch (e) { /* další */ }
  }
  if (!list.some(x => x.key === SEASON)) list.push({key: SEASON, label: SEASON_LABEL});
  el.innerHTML = list.map(x => `<option value="${esc(x.key)}"${x.key === SEASON ? ' selected' : ''}>${esc(x.label)}</option>`).join('');
  el.onchange = () => {
    const k = el.value;
    // detail týmu má smysl i v jiné sezóně, ostatní detaily (zápas) ne
    const h = /^#\/(tym\/[\w-]+|scouting(\/[\w-]+)?|zapasy|liga|hraci|zebricky)$/.test(location.hash) ? location.hash : '#/';
    location.href = location.pathname + (k === CURRENT_SEASON ? '' : '?s=' + k) + h;
  };
}

let TEAMS = {};   // slug -> {name,label,logo}
async function base() {
  const idx = await getJSON('index.json');
  TEAMS = {};
  for (const t of idx.teams || []) TEAMS[t.slug] = t;
  $('#stamp').textContent = 'data ' + new Date(idx.generatedAt).toLocaleString('cs-CZ');
  return idx;
}
const logo = slug => TEAMS[slug] && TEAMS[slug].logo ? `<img class="tlogo" src="${esc(TEAMS[slug].logo)}" alt="" loading="lazy" onerror="this.remove()">` : '';
const teamA = (slug, name) => `<a class="team-link" href="#/tym/${esc(slug)}">${logo(slug)}${esc(name || (TEAMS[slug] || {}).name || slug)}</a>`;
const label = slug => (TEAMS[slug] || {}).label || slug;

/* ---------------- tabulka s řazením ---------------- */
// cols: [{k, t, get(row), fmt(v,row), l (vlevo), s (řaditelné), desc (výchozí sestupně), title}]
function sortTable(el, cols, rows, opts = {}) {
  let key = opts.sort || null, dir = opts.dir || -1;
  function draw() {
    const c = cols.find(x => x.k === key);
    const data = rows.slice();
    if (c) data.sort((a, b) => {
      const va = c.get(a), vb = c.get(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      return (typeof va === 'string' ? va.localeCompare(vb, 'cs') : va - vb) * dir;
    });
    const head = cols.map((x, i) => `<th class="${x.l ? 'l' : ''} ${x.s !== false ? 's' : ''} ${x.k === key ? 'on' : ''} ${i === 0 && opts.stickyFirst ? 'sticky' : ''}" data-k="${x.k}" title="${esc(x.title || '')}">${x.t}${x.k === key ? (dir < 0 ? ' ▾' : ' ▴') : ''}</th>`).join('');
    const body = data.map((r, ri) => `<tr${opts.rowClass ? ` class="${opts.rowClass(r)}"` : ''}>` + cols.map((x, i) => {
      const v = x.get(r);
      return `<td class="${x.l ? 'l' : ''} ${x.cls ? x.cls(v, r) : ''} ${i === 0 && opts.stickyFirst ? 'sticky' : ''}">${x.fmt ? x.fmt(v, r, ri) : (v == null ? '—' : esc(v))}</td>`;
    }).join('') + '</tr>').join('');
    el.innerHTML = `<div class="tw"><table><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td class="l muted" colspan="${cols.length}">Zatím žádná data.</td></tr>`}</tbody>${opts.foot || ''}</table></div>`;
    el.querySelectorAll('th.s').forEach(th => th.onclick = () => {
      const k = th.dataset.k, c2 = cols.find(x => x.k === k);
      if (key === k) dir = -dir; else { key = k; dir = c2.asc ? 1 : -1; }
      draw();
    });
  }
  draw();
}
const rk = (ranks, k) => {
  if (!ranks || ranks[k] == null) return '';
  const r = ranks[k], of = ranks.of || 12;
  return `<span class="rk ${r <= 3 ? 'top' : r > of - 3 ? 'bot' : ''}">${r}.</span>`;
};

/* ---------------- routing ---------------- */
const routes = [
  [/^#?\/?$/, viewHome, 'home'],
  [/^#\/zapasy$/, viewGames, 'zapasy'],
  [/^#\/liga$/, viewLeague, 'liga'],
  [/^#\/hraci$/, viewPlayers, 'hraci'],
  [/^#\/zebricky$/, viewLeaders, 'zebricky'],
  [/^#\/tym\/([\w-]+)$/, viewTeam, 'tym'],
  [/^#\/scouting$/, viewScoutIndex, 'scouting'],
  [/^#\/scouting\/([\w-]+)$/, viewScout, 'scouting'],
  [/^#\/zapas\/(\d+)$/, viewMatch, 'zapas'],
];
let liveTimer = null;
async function route() {
  if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
  const h = location.hash || '#/';
  const app = $('#app');
  for (const [re, fn, nav] of routes) {
    const m = h.match(re);
    if (!m) continue;
    document.querySelectorAll('nav.main a').forEach(a => a.classList.toggle('active', a.dataset.nav === nav));
    app.innerHTML = '<div class="loading">Načítám…</div>';
    try {
      seasonSwitcher();
      await base();
      await fn(app, ...m.slice(1));
    } catch (e) {
      console.error(e);
      app.innerHTML = `<div class="err">${esc(e.message)}</div>`;
    }
    window.scrollTo(0, 0);
    return;
  }
  location.hash = '#/';
}
window.addEventListener('hashchange', route);

/* ---------------- karty zápasů ---------------- */
function gameCard(f, live) {
  const st = live ? live.status : f.status;
  const sc = live && live.score ? {home: live.score[0], away: live.score[1]} : f.score;
  const hw = sc && st === 'final' && sc.home > sc.away, aw = sc && st === 'final' && sc.away > sc.home;
  const meta = st === 'live' ? `<span class="badge live">živě</span> ${esc(live && live.period || '')} ${esc(live && live.clock || '')}`
    : st === 'final' ? 'konec' : fmtDate(f.datetime);
  const href = f.fibaId && (f.hasStats || st === 'live' || live) ? `#/zapas/${f.fibaId}` : null;
  const inner = `<div class="meta"><span>${esc(f.round || '')}</span><span>${meta}</span></div>
    <div class="row ${hw ? 'win' : ''}"><span class="t">${logo(f.homeSlug)}${esc(label(f.homeSlug) || f.home)}</span><span class="s">${sc ? sc.home : ''}</span></div>
    <div class="row ${aw ? 'win' : ''}"><span class="t">${logo(f.awaySlug)}${esc(label(f.awaySlug) || f.away)}</span><span class="s">${sc ? sc.away : ''}</span></div>`;
  return href ? `<a class="game ${st === 'live' ? 'is-live' : ''}" href="${href}">${inner}</a>` : `<div class="game">${inner}</div>`;
}

function standingsTable(el, table, compact) {
  const cols = [
    {k: 'pos', t: '#', get: r => r.pos, asc: true},
    {k: 'team', t: 'Tým', l: true, get: r => r.name, fmt: (v, r) => teamA(r.slug, compact ? r.label : r.name), asc: true},
    {k: 'gp', t: 'Z', get: r => r.gp},
    {k: 'w', t: 'V', get: r => r.w},
    {k: 'l', t: 'P', get: r => r.l, asc: true},
    {k: 'pct', t: '%', get: r => r.pct, fmt: v => f0(v * 100)},
    {k: 'score', t: 'Skóre', get: r => r.pf, fmt: (v, r) => r.pf + ':' + r.pa},
    {k: 'diff', t: '+/−', get: r => r.diff, fmt: signed, cls: cls},
  ];
  if (!compact) cols.push(
    {k: 'ppg', t: 'Body', get: r => r.ppg, fmt: f1},
    {k: 'oppg', t: 'Obdr.', get: r => r.oppg, fmt: f1, asc: true},
    {k: 'home', t: 'Doma', get: r => r.home, s: false},
    {k: 'away', t: 'Venku', get: r => r.away, s: false},
    {k: 'close', t: 'Těsné', get: r => r.close, s: false, title: 'zápasy rozhodnuté o 5 a méně bodů'},
    {k: 'streak', t: 'Série', get: r => r.streak, s: false});
  cols.push({k: 'last5', t: 'Forma', get: r => r.last5, s: false, fmt: v => `<span class="form">${(v || '').split('').map(x => `<span class="${x}">${x === 'W' ? 'V' : 'P'}</span>`).join('')}</span>`});
  sortTable(el, cols, table, {sort: 'pos', dir: 1});
}

/* ---------------- PŘEHLED ---------------- */
async function viewHome(app) {
  const [st, sch, lead] = await Promise.all([getJSON('standings.json'), getJSON('schedule.json'), getJSON('leaders.json')]);
  const fx = sch.fixtures;
  const now = Date.now();
  const played = fx.filter(f => f.status === 'final').sort((a, b) => b.datetime.localeCompare(a.datetime));
  const upcoming = fx.filter(f => f.status !== 'final' && new Date(f.datetime).getTime() > now - 3 * 3600e3).sort((a, b) => a.datetime.localeCompare(b.datetime));
  const lastRound = played[0] && played[0].round;
  app.innerHTML = `
    <section id="live-sec" class="hidden"><h2><span class="badge live">živě</span> Dnes</h2><div class="games" id="live-games"></div></section>
    <div class="grid g2">
      <section><h2>Tabulka${st.phase ? ' · ' + esc(st.phase.toLowerCase()) : ''}</h2><div id="tbl"></div><div class="caption">Při shodě rozhodují vzájemné zápasy, pak celkový rozdíl skóre. Klikni na záhlaví pro řazení.</div></section>
      <section>
        <h2>Nejbližší zápasy</h2><div class="games">${upcoming.slice(0, 6).map(f => gameCard(f)).join('') || '<div class="muted">Sezóna dohraná.</div>'}</div>
        <h2 style="margin-top:22px">Poslední výsledky${lastRound ? ' · ' + esc(lastRound) : ''}</h2><div class="games">${played.slice(0, 6).map(f => gameCard(f)).join('')}</div>
        <div class="caption"><a href="#/zapasy">Všechny zápasy →</a></div>
      </section>
    </div>
    <section><h2>Lídři ligy</h2><div class="grid g4">${['pts', 'reb', 'ast', 'eff'].map(k => leaderCard(lead[k], 5)).join('')}</div>
      <div class="caption"><a href="#/zebricky">Všechny žebříčky →</a> · min. ${lead.minGames} zápasů</div></section>`;
  standingsTable($('#tbl'), st.table, true);
  // dnešní zápasy živě
  const pollToday = async () => {
    const idx = await getLive('index');
    const sec = $('#live-sec');
    if (!sec) return;
    const today = new Date().toDateString();
    const rows = idx && new Date(idx.updatedAt).toDateString() === today ? idx.today : [];
    if (!rows.length) { sec.classList.add('hidden'); return; }
    sec.classList.remove('hidden');
    $('#live-games').innerHTML = rows.map(r => gameCard({...r, status: r.status}, r)).join('');
  };
  if (IS_CURRENT) { pollToday(); liveTimer = setInterval(pollToday, 15000); }
}

function leaderCard(L, n) {
  if (!L) return '';
  return `<div class="panel"><h3>${esc(L.label)}</h3><div class="tx"><table class="lead">${L.rows.slice(0, n).map((r, i) =>
    `<tr><td class="l muted">${i + 1}.</td><td class="l name">${esc(r.name)} <span class="muted">${esc(r.teamLabel)}</span></td><td><b>${f1(r.value)}</b></td></tr>`).join('')}</table></div></div>`;
}

/* ---------------- ZÁPASY ---------------- */
async function viewGames(app) {
  const sch = await getJSON('schedule.json');
  const fx = sch.fixtures;
  const teams = Object.keys(TEAMS).sort((a, b) => label(a).localeCompare(label(b), 'cs'));
  app.innerHTML = `<h1>Zápasy</h1><div class="toolbar" style="margin-top:14px">
    <select id="fTeam"><option value="">Všechny týmy</option>${teams.map(s => `<option value="${s}">${esc(TEAMS[s].name)}</option>`).join('')}</select>
    <select id="fState"><option value="">Vše</option><option value="final">Odehrané</option><option value="scheduled">Budoucí</option></select></div>
    <div id="rounds"></div>`;
  const draw = () => {
    const t = $('#fTeam').value, s = $('#fState').value;
    const list = fx.filter(f => (!t || f.homeSlug === t || f.awaySlug === t) && (!s || (s === 'final' ? f.status === 'final' : f.status !== 'final')));
    // skupiny podle fáze (základní část, nadstavba, play-off…) a kola, v pořadí prvního zápasu
    const groups = [];
    const byKey = {};
    const regular = ph => !ph || /z[aá]klad/i.test(ph);
    for (const f of list.slice().sort((a, b) => (a.datetime || '').localeCompare(b.datetime || ''))) {
      const ph = regular(f.phase) ? '' : f.phase;
      const key = ph ? ph : '|' + (f.roundNum || 0);  // nadstavba/play-off jako jeden blok podle data
      if (!byKey[key]) { byKey[key] = {ph, f0: f, rows: []}; groups.push(byKey[key]); }
      byKey[key].rows.push(f);
    }
    if (!groups.some(g => g.ph)) groups.sort((a, b) => (a.f0.roundNum || 0) - (b.f0.roundNum || 0));
    $('#rounds').innerHTML = groups.map(g => {
      const title = g.ph ? esc(g.ph) : (g.f0.roundNum ? g.f0.roundNum + '. kolo' : 'Ostatní');
      return `<section><h2>${title} <span class="muted" style="text-transform:none">${fmtDay(g.f0.datetime)}</span></h2><div class="games">${g.rows.map(f => gameCard(f)).join('')}</div></section>`;
    }).join('') || '<div class="muted">Nic.</div>';
  };
  $('#fTeam').onchange = draw; $('#fState').onchange = draw;
  draw();
}

/* ---------------- LIGA (srovnání týmů) ---------------- */
async function viewLeague(app) {
  const lg = await getJSON('league.json');
  const avg = lg.averages || {};
  let mode = 'adv';
  const cards = (await getJSON('standings.json')).table.map(r => `<a class="game" href="#/tym/${r.slug}">
      <div class="meta"><span>${r.pos}. místo</span><span>${r.w}-${r.l}</span></div>
      <div class="row"><span class="t">${logo(r.slug)}${esc(r.name)}</span></div>
      <div class="meta"><span>skóre ${r.pf}:${r.pa}</span><span class="${cls(r.diff)}">${signed(r.diff)}</span></div></a>`).join('');
  app.innerHTML = `<h1>Týmy</h1><p class="muted">Klikni na tým pro celosezónní rozbor (zápasy, mapa střel, hráči, kdo s kým, metriky, průběh, silné a slabé stránky).</p>
    <div class="games" style="margin-bottom:28px">${cards}</div>
    <h2>Srovnání týmů</h2><p class="muted">Pokročilé metriky ze součtů celé sezóny. Malé číslo za hodnotou = pořadí v lize (zelená top 3, červená poslední 3).</p>
    <div class="tabs" id="modes"><button data-m="adv" class="on">Útok & obrana</button><button data-m="ff">Four factors</button><button data-m="shoot">Střelba</button><button data-m="box">Na zápas</button><button data-m="misc">Clutch & čas útoku</button></div>
    <div id="lt"></div><div class="caption" id="lnote"></div>`;
  const T = lg.teams;
  const team = {k: 'team', t: 'Tým', l: true, get: r => r.label, fmt: (v, r) => teamA(r.slug, r.label), asc: true};
  const A = (k, t, opt = {}) => ({k, t, get: r => (opt.src ? opt.src(r) : r.adv)[k], fmt: (v, r) => (opt.f || f1)(v) + rk(r.ranks, opt.rk || k), asc: opt.asc, title: opt.title});
  const sets = {
    adv: [team, {k: 'wl', t: 'V-P', get: r => r.w, fmt: (v, r) => r.w + '-' + r.l},
      A('ortg', 'ORtg', {title: 'body na 100 držení'}), A('drtg', 'DRtg', {asc: true, title: 'obdržené body na 100 držení'}),
      {k: 'net', t: 'Net', get: r => r.adv.net, fmt: (v, r) => `<b class="${cls(v)}">${signed(v)}</b>` + rk(r.ranks, 'net')},
      A('pace', 'Pace', {title: 'držení na 40 minut'}), A('ts', 'TS%'), A('efg', 'eFG%'),
      {k: 'ppg', t: 'Body', get: r => r.perGame.ppg, fmt: (v, r) => f1(v) + rk(r.ranks, 'ppg')},
      {k: 'oppg', t: 'Obdr.', get: r => r.perGame.oppg, fmt: (v, r) => f1(v) + rk(r.ranks, 'oppg'), asc: true}],
    ff: [team, A('efg', 'eFG%'), A('tov', 'TOV%', {asc: true}), A('orb', 'ORB%'), A('ftr', 'FT rate'),
      {k: 'opp_efg', t: 'Soup. eFG%', get: r => r.oppAdv.opp_efg, fmt: (v, r) => f1(v) + rk(r.ranks, 'opp_efg'), asc: true},
      {k: 'opp_tov', t: 'Soup. TOV%', get: r => r.oppAdv.opp_tov, fmt: (v, r) => f1(v) + rk(r.ranks, 'opp_tov')},
      A('drb', 'DRB%'),
      {k: 'opp_ftr', t: 'Soup. FT rate', get: r => r.oppAdv.opp_ftr, fmt: (v, r) => f1(v) + rk(r.ranks, 'opp_ftr'), asc: true}],
    shoot: [team, A('fg', 'FG%', {rk: '-'}), A('two', '2P%'), A('three', '3P%'), A('ft', 'TH%'), A('three_par', '3PA podíl'),
      {k: 'fta_rate', t: 'FTA/FGA', get: r => r.adv.fta_rate, fmt: f1}, A('ast_pct', 'AST%'), A('ast_to', 'AST/TO', {f: v => v == null ? '—' : v.toFixed(2)}),
      A('stl_pct', 'STL%'), A('blk_pct', 'BLK%'),
      {k: 'opp_three', t: 'Soup. 3P%', get: r => r.oppAdv.opp_three, fmt: (v, r) => f1(v) + rk(r.ranks, 'opp_three'), asc: true}],
    box: [team].concat(['pts', 'reb', 'oreb', 'ast', 'to', 'stl', 'blk', 'paint', 'fast', 'second', 'bench', 'offto'].map(k =>
      ({k, t: {pts: 'Body', reb: 'Doskoky', oreb: 'Útoč. d.', ast: 'Asist.', to: 'Ztráty', stl: 'Zisky', blk: 'Bloky', paint: 'Paint', fast: 'Protiút.', second: '2. šance', bench: 'Lavička', offto: 'Po ztrátách'}[k],
        get: r => r.perGame[k], fmt: f1, asc: k === 'to'}))),
    misc: [team,
      {k: 'cnet', t: 'Clutch +/−', get: r => r.clutch.net, fmt: signed, cls: cls, title: 'posledních 5 min, rozdíl ≤ 5'},
      {k: 'cwl', t: 'Clutch V-P', get: r => r.clutch.w, fmt: (v, r) => r.clutch.w + '-' + r.clutch.l},
      {k: 'cfg', t: 'Clutch FG%', get: r => r.clutch.fgPct, fmt: f1},
      {k: 'avgSec', t: 'Ø s útoku', get: r => r.attack.avgSec, fmt: f1, asc: true, title: 'průměrná sekunda útoku, ve které tým skóroval'},
      {k: 'ppp', t: 'Body/útok', get: r => r.attack.ptsPerPoss, fmt: v => v == null ? '—' : v.toFixed(2)}]
      .concat(['0-5', '5-10', '10-15', '15-20', '20+'].map((b, i) => ({k: 'b' + i, t: b + ' s', get: r => {
        const tot = r.attack.pts.reduce((x, y) => x + y, 0); return tot ? 100 * r.attack.pts[i] / tot : null; }, fmt: v => f0(v) + ' %', title: 'podíl bodů'}))),
  };
  const notes = {
    adv: 'ORtg/DRtg = body na 100 držení, držení = FGA − ORB + TO + 0,44·FTA. Pace = držení na 40 minut.',
    ff: 'Four factors (Dean Oliver): eFG% = (FGM + 0,5·3PM)/FGA, TOV% = TO/(FGA + 0,44·FTA + TO), ORB% = ORB/(ORB + DRB soupeře), FT rate = FTM/FGA.',
    shoot: 'AST% = podíl asistovaných košů, STL% = zisky na 100 držení soupeře, BLK% = bloky na 100 dvojkových pokusů soupeře.',
    box: 'Průměry na zápas.',
    misc: 'Clutch = posledních 5 minut 4. čtvrtiny / prodloužení při rozdílu nejvýš 5 bodů. Čas útoku = rekonstrukce držení z play-by-play (odhad, hodiny mají rozlišení 1 s).',
  };
  const draw = () => {
    const a = avg.adv || {}, pg = avg.perGame || {};
    const foot = `<tfoot><tr class="avg">${sets[mode].map((c, i) => {
      if (i === 0) return '<td class="l">Průměr ligy</td>';
      const v = mode === 'box' ? pg[c.k] : a[c.k];
      return `<td>${v == null ? '' : (c.k === 'ast_to' ? v.toFixed(2) : f1(v))}</td>`;
    }).join('')}</tr></tfoot>`;
    sortTable($('#lt'), sets[mode], T, {sort: mode === 'adv' ? 'net' : null, stickyFirst: true, foot});
    $('#lnote').textContent = notes[mode];
  };
  $('#modes').querySelectorAll('button').forEach(b => b.onclick = () => {
    mode = b.dataset.m; $('#modes').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); draw();
  });
  draw();
}

/* ---------------- HRÁČI ---------------- */
async function viewPlayers(app) {
  const pl = (await getJSON('players.json')).players;
  const teams = Object.keys(TEAMS).sort((a, b) => label(a).localeCompare(label(b), 'cs'));
  let mode = 'pg';
  app.innerHTML = `<h1>Hráči</h1><div class="toolbar" style="margin-top:14px">
    <input type="search" id="q" placeholder="Hledat hráče…">
    <select id="team"><option value="">Všechny týmy</option>${teams.map(s => `<option value="${s}">${esc(TEAMS[s].name)}</option>`).join('')}</select>
    <select id="minmin"><option value="0">Všichni</option><option value="10" selected>≥ 10 min/zápas</option><option value="20">≥ 20 min/zápas</option></select></div>
    <div class="tabs" id="modes"><button data-m="pg" class="on">Na zápas</button><button data-m="adv">Pokročilé</button><button data-m="tot">Součty</button><button data-m="p40">Na 40 min</button></div>
    <div id="pt"></div><div class="caption">TS% = body / (2·(FGA + 0,44·FTA)), USG% = podíl akcí týmu zakončených hráčem, když hrál. On/off = net rating týmu s hráčem na hřišti minus bez něj. EFF = body + doskoky + asistence + zisky + bloky − neproměněné střely − ztráty.</div>`;
  const name = {k: 'name', t: 'Hráč', l: true, get: r => r.name, fmt: (v, r) => `<span class="name">${esc(v)}</span> <a class="muted" href="#/tym/${r.team}">${esc(r.teamLabel)}</a>`, asc: true};
  const gp = {k: 'gp', t: 'Z', get: r => r.gp};
  const P = (k, t, o = {}) => ({k, t, get: r => r.perGame[k], fmt: f1, ...o});
  const sets = {
    pg: [name, gp, P('min', 'Min'), P('pts', 'Body'), P('reb', 'Dosk.'), P('oreb', 'Út.d.'), P('ast', 'Asist.'), P('stl', 'Zisky'), P('blk', 'Bloky'), P('to', 'Ztráty', {asc: true}),
      P('tpm', '3PM'), {k: 'fg', t: 'FG%', get: r => r.fg, fmt: f1}, {k: 'three', t: '3P%', get: r => r.three, fmt: f1}, {k: 'ft', t: 'TH%', get: r => r.ft, fmt: f1}, P('eff', 'EFF')],
    adv: [name, gp, P('min', 'Min'), {k: 'ts', t: 'TS%', get: r => r.ts, fmt: f1}, {k: 'efg', t: 'eFG%', get: r => r.efg, fmt: f1},
      {k: 'usg', t: 'USG%', get: r => r.usg, fmt: f1}, {k: 'astTo', t: 'AST/TO', get: r => r.astTo, fmt: v => v == null ? '—' : v.toFixed(2)},
      P('gmsc', 'GmSc'), {k: 'pm', t: '+/−', get: r => r.pm, fmt: signed, cls: cls}, {k: 'pm40', t: '±/40', get: r => r.pm40, fmt: signed, cls: cls},
      {k: 'onnet', t: 'Net s ním', get: r => r.on.net, fmt: signed, cls: cls}, {k: 'offnet', t: 'Net bez', get: r => r.off.net, fmt: signed, cls: cls},
      {k: 'onOff', t: 'On/off', get: r => r.onOff, fmt: v => `<b>${signed(v)}</b>`, cls: cls}, {k: 'dd', t: 'DD', get: r => r.dd}, {k: 'high', t: 'Max', get: r => r.high}],
    tot: [name, gp, {k: 'gs', t: 'Start', get: r => r.gs}, {k: 'min', t: 'Min', get: r => r.min, fmt: f0}].concat(
      ['pts', 'reb', 'ast', 'stl', 'blk', 'to', 'pf', 'foulon', 'paint', 'fast'].map(k => ({k: 't' + k, t: {pts: 'Body', reb: 'Dosk.', ast: 'Asist.', stl: 'Zisky', blk: 'Bloky', to: 'Ztráty', pf: 'Fauly', foulon: 'Fauly na', paint: 'Paint', fast: 'Protiút.'}[k], get: r => r.totals[k]})),
      [{k: 'fgt', t: 'FG', get: r => r.totals.fga, fmt: (v, r) => r.totals.fgm + '/' + r.totals.fga}, {k: 'tpt', t: '3P', get: r => r.totals.tpa, fmt: (v, r) => r.totals.tpm + '/' + r.totals.tpa},
        {k: 'ftt', t: 'TH', get: r => r.totals.fta, fmt: (v, r) => r.totals.ftm + '/' + r.totals.fta}]),
    p40: [name, gp, P('min', 'Min')].concat(['pts', 'reb', 'ast', 'stl', 'blk', 'to'].map(k => ({k: 'x' + k, t: {pts: 'Body', reb: 'Dosk.', ast: 'Asist.', stl: 'Zisky', blk: 'Bloky', to: 'Ztráty'}[k] + '/40', get: r => r.per40[k], fmt: f1}))),
  };
  const sortKey = {pg: 'pts', adv: 'ts', tot: 'tpts', p40: 'xpts'};
  const draw = () => {
    const q = $('#q').value.trim().toLowerCase(), t = $('#team').value, mm = +$('#minmin').value;
    const rows = pl.filter(p => (!q || p.name.toLowerCase().includes(q)) && (!t || p.team === t) && (p.perGame.min || 0) >= mm);
    sortTable($('#pt'), sets[mode], rows, {sort: sortKey[mode], stickyFirst: true});
  };
  $('#q').oninput = draw; $('#team').onchange = draw; $('#minmin').onchange = draw;
  $('#modes').querySelectorAll('button').forEach(b => b.onclick = () => {
    mode = b.dataset.m; $('#modes').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); draw();
  });
  draw();
}

/* ---------------- ŽEBŘÍČKY ---------------- */
async function viewLeaders(app) {
  const L = await getJSON('leaders.json');
  const keys = Object.keys(L).filter(k => L[k] && L[k].rows);
  app.innerHTML = `<h1>Žebříčky</h1><p class="muted">Průměry vyžadují aspoň ${L.minGames} odehraných zápasů; procenta navíc minimální počet pokusů na zápas (TS/eFG 5 FGA, 3P% 2 pokusy, TH% 2 pokusy), USG a on/off 15 minut na zápas.</p>
    <div class="grid g3">${keys.map(k => leaderCard(L[k], 10)).join('')}</div>`;
}

/* ---------------- TÝM — celosezónní rozbor (po vzoru srsni-data/rozbory) ---------------- */
const METRIC_LABELS = {
  ppg: ['Body na zápas', 'perGame'], oppg: ['Obdržené body', 'perGame'], ortg: ['Útočný rating', 'adv'], drtg: ['Obranný rating', 'adv'],
  net: ['Net rating', 'adv'], pace: ['Tempo (pace)', 'adv'], efg: ['eFG %', 'adv'], ts: ['TS %', 'adv'], tov: ['Ztrátovost (TOV %)', 'adv'],
  orb: ['Útočný doskok (ORB %)', 'adv'], drb: ['Obranný doskok (DRB %)', 'adv'], ftr: ['Chození na čáru (FTM/FGA)', 'adv'],
  three_par: ['Podíl trojek', 'adv'], three: ['Trojky %', 'adv'], two: ['Dvojky %', 'adv'], ft: ['Trestné hody %', 'adv'],
  ast_pct: ['Asistované koše %', 'adv'], ast_to: ['Asistence / ztráty', 'adv'], stl_pct: ['Zisky na 100 držení soupeře', 'adv'],
  blk_pct: ['Bloky %', 'adv'], opp_efg: ['eFG % soupeřů', 'oppAdv'], opp_tov: ['Vynucené ztráty soupeřů', 'oppAdv'],
  opp_ftr: ['FT rate soupeřů (méně = lépe)', 'oppAdv'], opp_three: ['Trojky % soupeřů', 'oppAdv'],
};
const tShort = n => { const p = String(n).split(' '); return p.length > 1 ? p[0][0] + '. ' + p.slice(1).join(' ') : n; };
const pair = (a, b) => `${a}:${b}`;
const pct0 = (m, a) => a ? f0(100 * m / a) + ' %' : '—';

// jemnější zóny jako v rozboru srsni-data: u koše do 1,8 m, krátká do 4,5 m, střední, roh, trojka mimo roh
function zoneFine(x, y, three) {
  const d = Math.hypot((x - 5.2) / 100 * 28, (y - 50) / 100 * 15);
  if (three) return (x < 13 && Math.abs(y - 50) > 32) ? 'corner' : 'arc';
  return d < 1.8 ? 'rim' : d < 4.5 ? 'short' : 'mid';
}
const ZF = [['rim', 'U koše (do 1,8 m)'], ['short', 'Krátká (do 4,5 m)'], ['mid', 'Střední dvojka'], ['corner', 'Trojka z rohu'], ['arc', 'Trojka mimo roh']];

// grafy valuace hráčů po zápasech
const VAL_METRICS = [
  ['eff', 'EFF', 'EFF = body + doskoky + asistence + zisky + bloky − neproměněné střely − ztráty.'],
  ['pts', 'Body', ''],
  ['min', 'Minuty', ''],
  ['pm', '+/−', '+/− = rozdíl skóre za dobu, kdy byl hráč na hřišti.'],
  ['ts', 'TS %', 'TS % = body / (2·(FGA + 0,44·FTA)); jen zápasy s alespoň 3 střeleckými pokusy.']];
const splitMA = v => { const [m, a] = String(v || '0/0').split('/').map(Number); return [m || 0, a || 0]; };
function valOf(g, m) {
  if (m === 'ts') { const fga = splitMA(g.fg)[1], fta = splitMA(g.ft)[1]; return fga + 0.44 * fta >= 3 && g.ts != null ? g.ts : null; }
  return g[m] == null ? null : +g[m];
}
let valTip;
function valTooltip() {
  if (valTip && document.body.contains(valTip)) return valTip;
  valTip = document.createElement('div'); valTip.className = 'val-tip'; valTip.setAttribute('role', 'status'); document.body.appendChild(valTip);
  return valTip;
}
// jeden multigraf: řádek na hráče, společná osa x (zápasy) i y; najetí na zápas ho označí u všech hráčů
function playerCharts(box, t, m) {
  const games = [...t.log].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const idx = new Map(games.map((g, i) => [g.fibaId, i]));
  const unit = {eff: ' EFF', pts: ' bodů', min: ' min', pm: ' +/−', ts: ' % TS'}[m];
  const fmt = v => v == null ? '—' : m === 'min' || m === 'ts' ? f1(v) : m === 'pm' ? signed(Math.round(v)) : f0(v);
  const pls = t.players.filter(p => p.gp >= 2 && p.min >= 20).sort((a, b) => b.min - a.min).map(p => {
    const slots = games.map(() => null);
    (p.log || []).forEach(g => { if (idx.has(g.fibaId)) slots[idx.get(g.fibaId)] = g; });
    const vals = slots.map(g => g && valOf(g, m));
    const got = vals.filter(v => v != null);
    return {p, slots, vals, avg: got.length ? got.reduce((a, b) => a + b, 0) / got.length : null};
  });
  const all = pls.flatMap(x => x.vals.filter(v => v != null));
  if (!pls.length || !all.length) { box.innerHTML = '<p class="muted">Zatím žádná data.</p>'; return; }
  let lo = Math.min(0, ...all), hi = Math.max(0, ...all);
  const raw = (hi - lo || 1) / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(k => k >= raw);
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const cs = getComputedStyle(box), W = Math.max(300, (box.clientWidth || 320) - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)), narrow = W < 640, n = games.length;
  const NW = narrow ? 96 : 190, AX = 26, PR = 6, LH = narrow ? 56 : 66, LP = 12;
  const iw = W - NW - AX - PR, bw = iw / n, barW = Math.max(2, Math.min(24, bw - 2)), X0 = NW + AX;
  const vert = bw < 30, HT = vert ? 40 : 34;
  const H = HT + pls.length * LH + 18;
  const cx = i => X0 + (i + .5) * bw;
  const d = s => (s || '').slice(8, 10).replace(/^0/, '') + '.' + (s || '').slice(5, 7).replace(/^0/, '') + '.';
  const opp = g => (g.venue === 'home' ? '' : '@') + (g.opponentLabel || g.opponent || '').replace(/^Ústí.*/, 'Ústí').slice(0, narrow || bw < 46 ? 3 : 9);
  // hlavička se soupeři (označí každý zápas pro všechny hráče)
  let out = games.map((g, i) => vert
    ? `<text class="val-ax val-gx" data-i="${i}" transform="translate(${cx(i) + 3},${HT - 6}) rotate(-90)">${esc(opp(g))}</text>`
    : `<text class="val-ax val-gx" data-i="${i}" x="${cx(i)}" y="${HT - 18}" text-anchor="middle">${esc(opp(g))}</text><text class="val-ax val-gr ${g.result === 'W' ? 'w' : 'l'}" x="${cx(i)}" y="${HT - 6}" text-anchor="middle">${g.result === 'W' ? 'V' : 'P'}</text>`).join('');
  out += `<rect class="val-col" x="0" y="0" width="${bw}" height="${H - 14}" visibility="hidden"/>`;
  pls.forEach(({p, slots, vals, avg}, r) => {
    const top = HT + r * LH, y = v => top + LP / 2 + (LH - LP) * (hi - v) / (hi - lo), z = y(0);
    const nm = narrow ? tShort(p.name).replace(/^(.)\. /, '$1.') : p.name;
    out += `<line class="val-sep" x1="0" x2="${W}" y1="${top}" y2="${top}"/>`;
    out += `<text class="val-nm${narrow ? ' sm' : ''}" x="0" y="${top + 20}">${esc(nm)}</text><text class="val-ax" x="0" y="${top + 36}">Ø ${fmt(avg)} · ${p.gp} z.</text>`;
    out += `<text class="val-ax" x="${X0 - 5}" y="${y(hi) + 4}" text-anchor="end">${hi}</text><text class="val-ax" x="${X0 - 5}" y="${z + 3.5}" text-anchor="end">0</text>${lo < 0 ? `<text class="val-ax" x="${X0 - 5}" y="${y(lo)}" text-anchor="end">${lo}</text>` : ''}`;
    out += `<line class="val-zero" x1="${X0}" x2="${W - PR}" y1="${z}" y2="${z}"/>`;
    vals.forEach((v, i) => {
      const x = X0 + i * bw + (bw - barW) / 2;
      if (slots[i] == null) out += `<circle class="val-dnp" cx="${cx(i)}" cy="${z}" r="1.8"/>`;
      else if (v == null || v === 0) out += `<rect class="val-bar" x="${x}" y="${z - 1}" width="${barW}" height="2"/>`;
      else out += `<rect class="val-bar" x="${x}" y="${Math.min(y(v), z)}" width="${barW}" height="${Math.abs(y(v) - z)}"/>`;
    });
    if (avg != null) out += `<line class="val-avg" x1="${X0}" x2="${W - PR}" y1="${y(avg)}" y2="${y(avg)}"/>`;
    // hodnota u všech hráčů pro označený zápas
    out += `<text class="val-hv" data-r="${r}" visibility="hidden"></text>`;
  });
  out += `<line class="val-sep" x1="0" x2="${W}" y1="${HT + pls.length * LH}" y2="${HT + pls.length * LH}"/>`;
  out += `<text class="val-ax" x="${X0}" y="${H - 4}">${d(games[0].date)}</text><text class="val-ax" x="${W - PR}" y="${H - 4}" text-anchor="end">${d(games[n - 1].date)}</text>`;
  out += games.map((g, i) => `<rect class="val-hit" data-i="${i}" x="${X0 + i * bw}" y="0" width="${bw}" height="${H - 14}"/>`).join('');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', W); svg.setAttribute('height', H);
  svg.setAttribute('class', 'val-svg'); svg.setAttribute('tabindex', '0');
  svg.setAttribute('aria-label', `${VAL_METRICS.find(x => x[0] === m)[1]} hráčů po zápasech. Šipkami vlevo a vpravo projdeš zápasy, hodnoty se ukážou u všech hráčů.`);
  svg.innerHTML = out;
  box.replaceChildren(svg);
  const col = svg.querySelector('.val-col'), hv = [...svg.querySelectorAll('.val-hv')], gx = [...svg.querySelectorAll('.val-gx')];
  let cur = -1;
  const show = (i, ev) => {
    cur = i; const g = games[i];
    col.setAttribute('x', X0 + i * bw); col.setAttribute('visibility', 'visible');
    gx.forEach((el, k) => el.classList.toggle('on', k === i));
    pls.forEach(({slots, vals}, r) => {
      const el = hv[r], top = HT + r * LH, v = vals[i];
      el.textContent = slots[i] == null ? 'nehrál' : fmt(v);
      const yv = v == null ? 0 : v, y = top + LP / 2 + (LH - LP) * (hi - yv) / (hi - lo);
      const tx = Math.min(W - PR - 2, Math.max(X0 + 2, cx(i)));
      el.setAttribute('x', tx); el.setAttribute('text-anchor', cx(i) > W - 30 ? 'end' : cx(i) < X0 + 30 ? 'start' : 'middle');
      el.setAttribute('y', yv >= 0 ? Math.max(top + 11, y - 4) : Math.min(top + LH - 2, y + 12));
      el.setAttribute('visibility', 'visible');
    });
    const tip = valTooltip(); tip.replaceChildren();
    const a = document.createElement('div'); a.className = 'val-tip-v';
    a.textContent = `${g.venue === 'home' ? 'vs' : '@'} ${g.opponentLabel || g.opponent}`;
    const b = document.createElement('div');
    b.textContent = `${d(g.date)} · ${g.result === 'W' ? 'výhra' : 'prohra'} ${g.score[0]}:${g.score[1]}${g.ot ? ' pp' : ''}`;
    const c = document.createElement('div'); c.className = 'muted'; c.textContent = 'Klikni pro detail zápasu';
    tip.append(a, b, c); tip.style.display = 'block';
    const rc = svg.getBoundingClientRect(), tw = tip.offsetWidth;
    const px = rc.left + cx(i) * rc.width / W;
    tip.style.left = (px + 14 + tw > innerWidth - 8 ? px - tw - 14 : px + 14) + 'px';
    tip.style.top = Math.max(8, Math.min(innerHeight - tip.offsetHeight - 8, ev && ev.clientY != null ? ev.clientY - 20 : rc.top + 8)) + 'px';
  };
  const hide = () => { cur = -1; col.setAttribute('visibility', 'hidden'); hv.forEach(el => el.setAttribute('visibility', 'hidden')); gx.forEach(el => el.classList.remove('on')); if (valTip) valTip.style.display = 'none'; };
  svg.addEventListener('pointermove', e => { const h = e.target.closest('.val-hit'); if (h) show(+h.dataset.i, e); });
  svg.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hide(); });
  svg.addEventListener('blur', hide);
  svg.addEventListener('focus', () => show(cur < 0 ? n - 1 : cur));
  svg.addEventListener('keydown', e => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); show(Math.max(0, Math.min(n - 1, (cur < 0 ? n - 1 : cur) + (e.key === 'ArrowRight' ? 1 : -1)))); }
    else if (e.key === 'Enter' && cur >= 0) location.hash = '#/zapas/' + games[cur].fibaId;
    else if (e.key === 'Escape') hide();
  });
  // myš: klik = detail zápasu; dotyk: první ťuk označí, druhý na stejný zápas otevře detail
  svg.addEventListener('click', e => {
    const h = e.target.closest('.val-hit'); if (!h) return; const i = +h.dataset.i;
    if (e.pointerType === 'mouse' || cur === i) location.hash = '#/zapas/' + games[i].fibaId; else show(i, e);
  });
}

async function viewTeam(app, slug) {
  const [t, lg] = await Promise.all([getJSON('teams/' + slug + '.json'), getJSON('league.json')]);
  const avg = (lg.averages || {}).adv || {};
  const s = t.standing || {};
  const R = t.ranks || {};
  const L = t.label;
  const stat = (v, cap, k, c) => `<div class="stat"><b class="${c || ''}">${v}${k ? rk(R, k) : ''}</b><span>${cap}</span></div>`;
  const secs = [['t-zap', 'Zápasy'], ['t-str', 'Mapa střel'], ['t-hr', 'Hráči'], ['t-val', 'Valuace'], ['t-ses', 'Kdo s kým'], ['t-met', 'Metriky'], ['t-utok', 'Čas útoku'], ['t-pr', 'Průběh'], ['t-sil', 'Silné a slabé stránky']];
  app.innerHTML = `
    <div class="team-hero">${t.logo ? `<img src="${esc(t.logo)}" alt="" onerror="this.remove()">` : ''}<div>
      <div class="eyebrow">Maxa NBL ${SEASON_LABEL} · trenér ${esc(t.coach || '—')} · ${t.games} ${t.games === 1 ? 'zápas' : t.games < 5 ? 'zápasy' : 'zápasů'}</div>
      <h1>${esc(t.name)}</h1>
      <div class="muted">${s.pos ? s.pos + '. místo · ' : ''}${s.w}-${s.l} · skóre ${s.pf}:${s.pa} · doma ${s.home} · venku ${s.away} · série ${s.streak || '—'} · <a href="#/scouting/${esc(slug)}">scouting →</a></div></div>
      <div style="margin-left:auto"><select id="teamPick">${Object.keys(TEAMS).sort((a, b) => label(a).localeCompare(label(b), 'cs')).map(x => `<option value="${x}" ${x === slug ? 'selected' : ''}>${esc(TEAMS[x].name)}</option>`).join('')}</select></div></div>
    <nav class="tabs jump">${secs.map(([id, l]) => `<button data-to="${id}">${l}</button>`).join('')}</nav>
    <section><div class="stats">
      ${stat(f1(t.adv.ortg), 'Útočný rating (ORtg)', 'ortg')}${stat(f1(t.adv.drtg), 'Obranný rating (DRtg)', 'drtg')}
      ${stat(signed(t.adv.net), 'Net rating', 'net', cls(t.adv.net))}${stat(f1(t.adv.pace), 'Pace (držení/40 min)', 'pace')}
      ${stat(f1(t.perGame.ppg), 'Body na zápas', 'ppg')}${stat(f1(t.perGame.oppg), 'Obdržené na zápas', 'oppg')}
      ${stat(f1(t.adv.ts), 'TS%', 'ts')}${stat(signed(t.clutch.net), `Clutch +/− (${t.clutch.w}-${t.clutch.l})`, null, cls(t.clutch.net))}
    </div></section>

    <section id="t-zap"><h2>Zápasy</h2><div id="games"></div>
      <div class="caption">Skóre a hodnoty z pohledu týmu ${esc(L)}. Držení = FGA + 0,44·FTA − OREB + TO. Druhá šance, lavička a body z výmalby: ${esc(L)} : soupeř. Ve vedení: minuty ${esc(L)} : soupeř.</div>
      <h3 style="margin-top:18px">Čtvrtiny: ${esc(L)} : soupeř</h3><div id="qgames"></div>
      <div class="grid g2" style="margin-top:16px">
        <div class="panel"><h3>Four factors vs. průměr ligy</h3><div class="cmp" id="ff"></div></div>
        <div class="panel"><h3>Čtvrtiny — průměr na zápas</h3><div id="qt"></div></div>
      </div></section>

    <section id="t-str"><h2>Mapa střel</h2><div class="grid g2">
      <div class="panel"><div class="toolbar"><select id="shotPl"><option value="">Celý tým</option>${t.shots.players.map((n, i) => `<option value="${i}">${esc(n)}</option>`).join('')}</select></div><div id="shotmap"></div></div>
      <div class="panel"><h3>Zóny</h3><div id="zf"></div>
        <h3 style="margin-top:16px">Zóny soupeřů</h3><div id="zopp"></div>
        <div class="caption">Všechny střely jsou překlopené na jeden koš. U koše = do 1,8 m od koše, krátká = do 4,5 m, roh = trojka z úseku u základní čáry.</div></div>
    </div></section>

    <section id="t-hr"><h2>Hráči</h2><div id="pl"></div>
      <div class="caption">Součty za sezónu. Z = odehrané zápasy (v závorce v základní sestavě). Ø = body na zápas. EFF = body + doskoky + asistence + zisky + bloky − neproměněné střely − ztráty.</div></section>

    <section id="t-val"><h2>Valuace hráčů po zápasech</h2>
      <div class="tabs" id="valMode">${VAL_METRICS.map(([k, l], i) => `<button data-m="${k}" class="${i ? '' : 'on'}">${l}</button>`).join('')}</div>
      <div class="val-wrap" id="val"></div>
      <div class="caption" id="valNote"></div></section>

    <section id="t-ses"><h2>Kdo s kým</h2>
      <p class="muted">Z play-by-play je zrekonstruováno, kdo byl kdy na hřišti. Hodnoty jsou skutečný rozdíl skóre (+/−) za dobu, kdy byl hráč nebo sestava na hřišti, bez přepočtu. Malé vzorky berte orientačně.</p>
      <div class="grid g3" id="finds"></div>
      <h3 style="margin-top:18px">On/off: tým s hráčem a bez něj</h3><div id="onoff"></div><div class="caption">Skóre a +/− týmu, když hráč hrál a když seděl (bez něj = zbytek odehraných zápasů týmu). Seřazeno podle +/− s ním.</div>
      <h3 style="margin-top:18px">Dvojice</h3><div class="tabs" id="mxMode"><button data-m="pm" class="on">Skutečné +/−</button><button data-m="rtg">Na 100 držení</button></div>
      <div class="tx"><div class="matrix" id="matrix"></div></div><div class="caption" id="mxNote"></div>
      <div class="grid g2" style="margin-top:16px"><div><h3>Nejlepší trojice</h3><div id="tbest"></div></div><div><h3>Nejhorší trojice</h3><div id="tworst"></div></div></div>
      <div class="caption">Trojice s alespoň 10 odehranými minutami.</div>
      <h3 style="margin-top:18px">Pětky</h3><div id="fives"></div><div class="caption">Pětky s alespoň 2,5 minuty, seřazené podle minut. Malé vzorky, berte je orientačně.</div>
      <h3 style="margin-top:18px">Asistenční dvojice</h3><div id="ast"></div></section>

    <section id="t-met"><h2>Individuální metriky</h2><div id="met"></div>
      <div class="caption">Hráči s alespoň 10 minutami. TS % = body / (2·(FGA + 0,44·FTA)), USG % = podíl akcí týmu zakončených hráčem, body/akci = body / (FGA + 0,44·FTA + TO), 3PA % = podíl trojek ze střel, FTr = FTA/FGA. Najeď na záhlaví sloupce pro vysvětlení.</div></section>

    <section id="t-utok"><h2>Body podle času útoku <span class="badge">experiment</span></h2><div id="att"></div></section>

    <section id="t-pr"><h2>Průběh zápasů</h2><div id="flow"></div><div class="caption">Skóre je vždy ${esc(L)} : soupeř.</div>
      <h3 style="margin-top:18px">Začátky a konce čtvrtin</h3><div id="seg"></div>
      <div class="caption">Body v prvních 3 a v posledních 3 minutách čtvrtin (součet všech čtvrtin) a v posledních 5 minutách zápasu.</div>
      ${t.clutch.games ? `<div class="caption">Clutch (posledních 5 min, rozdíl ≤ 5): ${t.clutch.games} zápasů, bilance ${t.clutch.w}-${t.clutch.l}, body ${t.clutch.pts}:${t.clutch.opp}, střelba ${t.clutch.fgm}/${t.clutch.fga}, TH ${t.clutch.ftm}/${t.clutch.fta}, ztráty ${t.clutch.to}.</div>` : ''}</section>

    <section id="t-sil"><h2>Silné a slabé stránky</h2><div class="grid g2" id="sw"></div>
      <div class="caption">Automaticky podle pořadí v lize (top 3 / poslední 3 z ${R.of || 12} týmů) a srovnání s ligovým průměrem.</div></section>`;

  $('#teamPick').onchange = e => { location.hash = '#/tym/' + e.target.value; };
  app.querySelectorAll('.jump button').forEach(b => b.onclick = () => {
    const el = document.getElementById(b.dataset.to); window.scrollTo({top: window.scrollY + el.getBoundingClientRect().top - 70, behavior: 'smooth'});
  });

  const log = t.log;
  const oppCell = r => `<a href="#/zapas/${r.fibaId}">${r.venue === 'home' ? 'vs ' : '@ '}${esc(r.opponentLabel)}</a> <span class="muted">${esc((r.round || '').replace(' kolo', ''))}</span>`;
  const res = r => `<span class="badge ${r.result === 'W' ? 'w' : 'l'}">${r.result === 'W' ? 'V' : 'P'}</span>`;
  // zápasy
  sortTable($('#games'), [
    {k: 'd', t: 'Soupeř', l: true, get: r => r.date, fmt: (v, r) => oppCell(r), asc: true},
    {k: 'sc', t: 'Skóre', get: r => r.score[0] - r.score[1], fmt: (v, r) => res(r) + ' ' + pair(...r.score) + (r.ot ? ' pp' : '')},
    {k: 'ortg', t: 'Body/100', get: r => r.ortg, fmt: f1}, {k: 'drtg', t: 'Soupeř/100', get: r => r.drtg, fmt: f1, asc: true},
    {k: 'efg', t: 'eFG %', get: r => r.efg, fmt: f1}, {k: 'oefg', t: 'eFG soupeře', get: r => r.oppEfg, fmt: f1, asc: true},
    {k: 'tp', t: '3P', get: r => r.tp[1] ? r.tp[0] / r.tp[1] : null, fmt: (v, r) => r.tp.join('/')},
    {k: 'ft', t: 'TH', get: r => r.ft[1] ? r.ft[0] / r.ft[1] : null, fmt: (v, r) => r.ft.join('/')},
    {k: 'tov', t: 'TO %', get: r => r.tov, fmt: f1, asc: true}, {k: 'orb', t: 'OREB %', get: r => r.orb, fmt: f1}, {k: 'oorb', t: 'OREB % soup.', get: r => r.oppOrb, fmt: f1, asc: true},
    {k: 'sec', t: 'Druhá šance', get: r => r.second[0] - r.second[1], fmt: (v, r) => pair(...r.second)},
    {k: 'pnt', t: 'Výmalba', get: r => r.paint[0] - r.paint[1], fmt: (v, r) => pair(...r.paint)},
    {k: 'ben', t: 'Lavička', get: r => r.bench[0] - r.bench[1], fmt: (v, r) => pair(...r.bench)},
    {k: 'lead', t: 'Ve vedení', get: r => r.leading[0] - r.leading[1], fmt: (v, r) => f0(r.leading[0]) + ':' + f0(r.leading[1])}],
    log, {sort: 'd', dir: 1, stickyFirst: true,
      foot: (() => { const tot = (f, i) => log.reduce((a, r) => a + r[f][i], 0); return `<tfoot><tr class="tot"><td class="l sticky">Celkem</td><td>${s.w}-${s.l} · ${t.totals.pts}:${t.oppTotals.pts}</td><td>${f1(t.adv.ortg)}</td><td>${f1(t.adv.drtg)}</td><td>${f1(t.adv.efg)}</td><td>${f1(t.oppAdv.opp_efg)}</td><td>${t.totals.tpm}/${t.totals.tpa}</td><td>${t.totals.ftm}/${t.totals.fta}</td><td>${f1(t.adv.tov)}</td><td>${f1(t.adv.orb)}</td><td>${f1(100 - t.adv.drb)}</td><td>${pair(tot('second', 0), tot('second', 1))}</td><td>${pair(tot('paint', 0), tot('paint', 1))}</td><td>${pair(tot('bench', 0), tot('bench', 1))}</td><td>${f0(tot('leading', 0))}:${f0(tot('leading', 1))}</td></tr></tfoot>`; })()});
  // čtvrtiny po zápasech
  const nq = Math.max(4, ...log.map(r => r.quarters.length));
  sortTable($('#qgames'), [{k: 'd', t: 'Soupeř', l: true, get: r => r.date, fmt: (v, r) => oppCell(r), s: false}]
    .concat([...Array(nq).keys()].map(i => ({k: 'q' + i, t: i < 4 ? 'Q' + (i + 1) : 'PP' + (i > 4 ? i - 3 : ''), s: false, get: r => r.quarters[i] ? r.quarters[i][0] - r.quarters[i][1] : null,
      fmt: (v, r) => r.quarters[i] ? `<span class="${cls(v)}">${pair(...r.quarters[i])}</span>` : ''}))),
    log);
  sortTable($('#qt'), [{k: 'label', t: 'Perioda', l: true, get: r => r.label, s: false}, {k: 'ppg', t: esc(L), get: r => r.ppg, fmt: f1, s: false},
    {k: 'oppg', t: 'Soupeř', get: r => r.oppg, fmt: f1, s: false}, {k: 'diff', t: '+/−', get: r => r.diff, fmt: signed, cls: cls, s: false}, {k: 'n', t: 'Zápasů', get: r => r.n, s: false}], t.quarters);
  // four factors
  const ff = [['eFG%', t.adv.efg, avg.efg, true], ['TOV%', t.adv.tov, avg.tov, false], ['ORB%', t.adv.orb, avg.orb, true], ['FT rate', t.adv.ftr, avg.ftr, true],
    ['Soupeř eFG%', t.oppAdv.opp_efg, avg.efg, false], ['Soupeř TOV%', t.oppAdv.opp_tov, avg.tov, true], ['DRB%', t.adv.drb, avg.drb, true], ['Soupeř FT rate', t.oppAdv.opp_ftr, avg.ftr, false]];
  $('#ff').innerHTML = ff.map(([l, v, a, hi]) => {
    const mx = Math.max(v || 0, a || 0, 1), good = hi ? v >= a : v <= a;
    return `<div><div class="lbl"><span>${l}</span><span class="${good ? 'pos' : 'neg'}">${signed(v != null && a != null ? Math.round((v - a) * 10) / 10 : null)}</span></div>
      <div class="row"><span class="who">${esc(L)}</span><div class="track"><div class="fill h" style="width:${100 * (v || 0) / mx}%"></div></div><span class="v">${f1(v)}</span></div>
      <div class="row"><span class="who">liga</span><div class="track"><div class="fill lg" style="width:${100 * (a || 0) / mx}%"></div></div><span class="v">${f1(a)}</span></div></div>`;
  }).join('');

  // mapa střel + zóny
  const drawShots = () => {
    const pi = $('#shotPl').value;
    const list = t.shots.list.filter(x => pi === '' || x[4] === +pi);
    $('#shotmap').innerHTML = shotChart(list, 'var(--home)');
    const z = {}; ZF.forEach(([k]) => z[k] = {m: 0, a: 0, three: k === 'corner' || k === 'arc'});
    list.forEach(x => { const k = zoneFine(x[0], x[1], x[3]); z[k].a++; if (x[2]) z[k].m++; });
    const all = list.length;
    $('#zf').innerHTML = `<div class="tx"><table><thead><tr><th class="l">Zóna</th><th>Trefa</th><th>%</th><th>eFG %</th><th>Podíl střel</th></tr></thead><tbody>${ZF.map(([k, n]) =>
      `<tr><td class="l">${n}</td><td>${z[k].m}/${z[k].a}</td><td>${pct0(z[k].m, z[k].a)}</td><td>${z[k].a ? f0(100 * z[k].m * (z[k].three ? 1.5 : 1) / z[k].a) + ' %' : '—'}</td><td>${pct0(z[k].a, all)}</td></tr>`).join('')}</tbody></table></div>`;
  };
  $('#shotPl').onchange = drawShots;
  drawShots();
  const ZL = {paint: 'Dvojka v paintu', mid: 'Střední dvojka', corner3: 'Trojka z rohu', above3: 'Trojka z oblouku'};
  $('#zopp').innerHTML = `<div class="tx"><table><thead><tr><th class="l">Zóna</th><th>Trefa</th><th>%</th></tr></thead><tbody>${Object.keys(ZL).map(k => { const o = t.oppZones[k]; return `<tr><td class="l">${ZL[k]}</td><td>${o.m}/${o.a}</td><td>${pct0(o.m, o.a)}</td></tr>`; }).join('')}</tbody></table></div>`;

  // hráči (součty)
  const P = t.players;
  sortTable($('#pl'), [
    {k: 'shirt', t: '#', get: r => +r.shirt || 0, asc: true}, {k: 'name', t: 'Hráč', l: true, get: r => r.name, fmt: v => `<span class="name">${esc(v)}</span>`, asc: true},
    {k: 'gp', t: 'Z', get: r => r.gp, fmt: (v, r) => `${v} <span class="muted">(${r.gs})</span>`}, {k: 'min', t: 'Min', get: r => r.min, fmt: f0},
    {k: 'pts', t: 'Body', get: r => r.totals.pts, fmt: v => `<b>${v}</b>`}, {k: 'ppg', t: 'Ø', get: r => r.perGame.pts, fmt: f1},
    {k: 'fg', t: 'Ze hry', get: r => r.fg, fmt: (v, r) => `${r.totals.fgm}/${r.totals.fga} <span class="muted">${f0(v)}</span>`},
    {k: 'tp', t: '3P', get: r => r.three, fmt: (v, r) => `${r.totals.tpm}/${r.totals.tpa} <span class="muted">${f0(v)}</span>`},
    {k: 'ft', t: 'TH', get: r => r.ft, fmt: (v, r) => `${r.totals.ftm}/${r.totals.fta} <span class="muted">${f0(v)}</span>`},
    {k: 'reb', t: 'Dosk. (útoč.)', get: r => r.totals.reb, fmt: (v, r) => `${v} <span class="muted">(${r.totals.oreb})</span>`},
    {k: 'ast', t: 'As.', get: r => r.totals.ast}, {k: 'to', t: 'Ztr.', get: r => r.totals.to, asc: true}, {k: 'stl', t: 'Zisky', get: r => r.totals.stl},
    {k: 'blk', t: 'Bloky', get: r => r.totals.blk}, {k: 'pm', t: '+/−', get: r => r.pm, fmt: signed, cls: cls},
    {k: 'eff', t: 'Efekt.', get: r => Math.round(r.perGame.eff * r.gp)}], P, {sort: 'pts', stickyFirst: false});

  // valuace po zápasech
  const drawVal = m => {
    app.querySelectorAll('#valMode button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
    valM = m; playerCharts($('#val'), t, m);
    const [, lab, note] = VAL_METRICS.find(x => x[0] === m);
    $('#valNote').textContent = `${lab} v každém zápase týmu (sloupce podle data, prázdné místo s tečkou = hráč nehrál). Všichni hráči mají stejnou osu. Najetím na zápas se jeho hodnota ukáže u všech hráčů najednou, kliknutím otevřeš detail. Přerušovaná čára = průměr ze zápasů, které hráč odehrál. ${note} Hráči s alespoň 2 zápasy a 20 minutami, seřazeni podle odehraných minut.`;
  };
  $('#valMode').onclick = e => { const b = e.target.closest('button'); if (b) drawVal(b.dataset.m); };
  let valM = 'eff', valW = 0;
  drawVal('eff');
  valW = $('#val').clientWidth;
  new ResizeObserver(() => { const w = $('#val') && $('#val').clientWidth; if (w && Math.abs(w - valW) > 20) { valW = w; drawVal(valM); } }).observe($('#val'));

  // kdo s kým — nálezy
  const sh = n => tShort(n);
  // skutečné +/−: s hráčem = on.pf/on.pa, bez něj = sezónní skóre týmu minus úseky s ním
  const TP = t.totals.pts, TO = t.oppTotals.pts;
  const onoff = P.filter(p => p.on.min >= 10).map(p => {
    const offPf = TP - p.on.pf, offPa = TO - p.on.pa;
    return {...p, onPm: p.on.pf - p.on.pa, offPf, offPa, offPm: offPf - offPa};
  }).sort((a, b) => b.onPm - a.onPm);
  const prs = t.lineups.pairs.filter(r => r.min >= 8).sort((a, b) => b.pm - a.pm);
  const trios = t.lineups.trios.filter(r => r.min >= 10);
  const fv = t.lineups.fives;
  const find = (lab, cls2, big, body) => `<div class="panel find ${cls2}"><span class="eyebrow">${lab}</span><b class="big ${cls2 === 'good' ? 'pos' : cls2 === 'bad' ? 'neg' : ''}">${big}</b><div style="font-size:.88rem">${body}</div></div>`;
  const F = [];
  const tone = v => v >= 0 ? 'good' : 'bad';
  if (onoff.length) { const k = onoff[0]; F.push(find('Nejlepší +/− na hřišti', tone(k.onPm), signed(k.onPm), `<b>${esc(sh(k.name))}</b>: s ním ${pair(k.on.pf, k.on.pa)} za ${f0(k.on.min)} min, bez něj ${pair(k.offPf, k.offPa)} (${signed(k.offPm)}).`)); }
  if (prs.length) { const b = prs[0]; F.push(find('Nejlepší dvojice', tone(b.pm), signed(b.pm), `<b>${b.players.map(sh).join(' + ')}</b>: ${f0(b.min)} minut, ${pair(b.pf, b.pa)}.`)); }
  if (prs.length > 1) { const w = prs[prs.length - 1]; F.push(find('Nejhorší dvojice', tone(w.pm), signed(w.pm), `<b>${w.players.map(sh).join(' + ')}</b>: ${f0(w.min)} minut, ${pair(w.pf, w.pa)}.`)); }
  if (fv.length) { const u = fv[0]; F.push(find(u.pm >= 0 ? 'Nejpoužívanější pětka vyhrává' : 'Nejpoužívanější pětka prohrává', u.pm >= 0 ? 'good' : 'bad', pair(u.pf, u.pa), `${u.players.map(sh).join(', ')}: ${f1(u.min)} minut v ${u.games} zápasech, vlastní eFG ${f0(u.efg)} %.`)); }
  if (trios.length) { const b = trios.slice().sort((a, c) => c.pm - a.pm)[0]; F.push(find('Nejlepší trojice', tone(b.pm), signed(b.pm), `<b>${b.players.map(sh).join(' – ')}</b>: ${f0(b.min)} minut, ${pair(b.pf, b.pa)}.`)); }
  if (onoff.length > 1) { const k = onoff[onoff.length - 1]; F.push(find('Nejhorší +/− na hřišti', tone(k.onPm), signed(k.onPm), `<b>${esc(sh(k.name))}</b>: s ním ${pair(k.on.pf, k.on.pa)} za ${f0(k.on.min)} min, bez něj ${pair(k.offPf, k.offPa)} (${signed(k.offPm)}).`)); }
  $('#finds').innerHTML = F.join('');
  sortTable($('#onoff'), [
    {k: 'name', t: 'Hráč', l: true, get: r => r.name, fmt: v => `<span class="name">${esc(v)}</span>`, asc: true},
    {k: 'min', t: 'Min s ním', get: r => r.on.min, fmt: f0}, {k: 'sc', t: 'Skóre s ním', get: r => r.on.pf, fmt: (v, r) => pair(r.on.pf, r.on.pa)},
    {k: 'onPm', t: '+/− s ním', get: r => r.onPm, fmt: v => `<b>${signed(v)}</b>`, cls: cls},
    {k: 'offMin', t: 'Min bez něj', get: r => r.off.min, fmt: f0}, {k: 'osc', t: 'Skóre bez něj', get: r => r.offPf, fmt: (v, r) => pair(r.offPf, r.offPa)},
    {k: 'offPm', t: '+/− bez něj', get: r => r.offPm, fmt: signed, cls: cls}], onoff, {sort: 'onPm'});
  // matice dvojic
  let mxMode = 'pm';
  const drawMx = () => {
    const pairs = {}; t.lineups.pairs.forEach(r => pairs[r.players.slice().sort().join('|')] = r);
    const pl = P.filter(p => p.on.min >= 5).sort((a, b) => b.on.min - a.on.min).map(p => p.name);
    const tint = (v, min, cap) => `color-mix(in srgb, var(${v >= 0 ? '--good' : '--bad'}) ${(Math.min(1, Math.abs(v) / cap) * Math.min(1, min / 15) * 60 + 6).toFixed(0)}%, var(--panel))`;
    const m = $('#matrix'); m.style.gridTemplateColumns = `max-content repeat(${pl.length}, minmax(50px, 1fr))`;
    let h = '<div></div>' + pl.map(n => `<div class="hd">${esc(sh(n))}</div>`).join('');
    pl.forEach(a => {
      h += `<div class="rh">${esc(sh(a))}</div>`;
      pl.forEach(b => {
        if (a === b) { h += '<div class="cell self"></div>'; return; }
        const r = pairs[[a, b].sort().join('|')];
        if (!r) { h += '<div class="cell empty" title="spolu méně než 3 minuty">·</div>'; return; }
        const v = mxMode === 'rtg' ? (r.net || 0) : r.pm;
        h += `<div class="cell" title="${esc(sh(a))} + ${esc(sh(b))}: ${f1(r.min)} min, ${pair(r.pf, r.pa)}, net ${signed(Math.round(r.net))}" style="background:${mxMode === 'rtg' ? tint(v, r.min, 60) : tint(v, 15, 15)}"><b>${mxMode === 'rtg' ? (r.net == null ? '—' : signed(Math.round(r.net))) : signed(v)}</b><small>${mxMode === 'rtg' ? f0(r.min) + ' min' : pair(r.pf, r.pa)}</small></div>`;
      });
    });
    m.innerHTML = h;
    $('#mxNote').textContent = mxMode === 'rtg'
      ? 'Net rating dvojice: rozdíl skóre přepočtený na 100 držení, takže se dají srovnat dvojice s různými minutami. U krátkých úseků jeden koš pohne číslem o 10 i víc bodů. Prázdné pole = spolu méně než 3 minuty.'
      : 'Skutečný rozdíl skóre, když byla dvojice spolu na hřišti, bez přepočtu. Malé vzorky nezveličuje.';
  };
  $('#mxMode').querySelectorAll('button').forEach(b => b.onclick = () => { mxMode = b.dataset.m; $('#mxMode').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); drawMx(); });
  drawMx();
  const unitCols = (lab, extra = []) => [
    {k: 'players', t: lab, l: true, get: r => r.players.join(', '), fmt: (v, r) => `<span style="white-space:normal">${esc(r.players.map(sh).join(', '))}</span>`, s: false}]
    .concat(extra, [{k: 'min', t: 'Min', get: r => r.min, fmt: f1}, {k: 'sc', t: 'Skóre', get: r => r.pf - r.pa, fmt: (v, r) => pair(r.pf, r.pa)},
      {k: 'pm', t: '+/−', get: r => r.pm, fmt: v => `<b>${signed(v)}</b>`, cls: cls},
      {k: 'efg', t: 'eFG my/soup.', get: r => r.efg, fmt: (v, r) => f0(r.efg) + ' / ' + f0(r.oefg)}]);
  const tSorted = trios.slice().sort((a, b) => b.pm - a.pm);
  sortTable($('#tbest'), unitCols('Trojice'), tSorted.slice(0, 6), {sort: 'pm'});
  sortTable($('#tworst'), unitCols('Trojice'), tSorted.slice(-6).reverse(), {sort: 'pm', dir: 1});
  sortTable($('#fives'), unitCols('Pětka', [{k: 'games', t: 'Zápasy', get: r => r.games}]), fv, {sort: 'min'});
  sortTable($('#ast'), [{k: 'p', t: 'Nahrávač → střelec', l: true, get: r => r.passer, fmt: (v, r) => esc(r.passer) + ' → ' + esc(r.scorer), s: false},
    {k: 'ast', t: 'Asist.', get: r => r.ast}, {k: 'pts', t: 'Body', get: r => r.pts}], t.assistPairs.slice(0, 15), {sort: 'ast'});

  // individuální metriky
  const per40 = (r, k) => r.min ? 40 * r.totals[k] / r.min : null;
  sortTable($('#met'), [
    {k: 'name', t: 'Hráč', l: true, get: r => r.name, fmt: v => `<span class="name">${esc(v)}</span>`, asc: true},
    {k: 'min', t: 'Min', get: r => r.min, fmt: f0}, {k: 'ts', t: 'TS %', get: r => r.ts, fmt: f1, title: 'pravá střelecká úspěšnost'},
    {k: 'efg', t: 'eFG %', get: r => r.efg, fmt: f1, title: 'trojka se počítá 1,5×'}, {k: 'usg', t: 'USG %', get: r => r.usg, fmt: f1, title: 'podíl akcí týmu zakončených hráčem'},
    {k: 'ppa', t: 'Body/akci', get: r => { const a = r.totals.fga + 0.44 * r.totals.fta + r.totals.to; return a ? r.totals.pts / a : null; }, fmt: v => v == null ? '—' : v.toFixed(2), title: 'body / (FGA + 0,44·FTA + TO)'},
    {k: 'ato', t: 'As/Ztr', get: r => r.astTo, fmt: v => v == null ? '—' : v.toFixed(1)},
    {k: 'p40', t: 'Body/40', get: r => per40(r, 'pts'), fmt: f1}, {k: 'r40', t: 'Dosk/40', get: r => per40(r, 'reb'), fmt: f1},
    {k: 'a40', t: 'As/40', get: r => per40(r, 'ast'), fmt: f1}, {k: 't40', t: 'Ztr/40', get: r => per40(r, 'to'), fmt: f1, asc: true},
    {k: 's40', t: 'Zisky/40', get: r => per40(r, 'stl'), fmt: f1}, {k: 'f40', t: 'Fauly/40', get: r => per40(r, 'pf'), fmt: f1, asc: true},
    {k: 'tpar', t: '3PA %', get: r => r.totals.fga ? 100 * r.totals.tpa / r.totals.fga : null, fmt: f0, title: 'podíl trojek ze střel ze hry'},
    {k: 'ftr', t: 'FTr', get: r => r.totals.fga ? 100 * r.totals.fta / r.totals.fga : null, fmt: f0, title: 'trestné hody na 100 střel ze hry'}],
    P.filter(p => p.min >= 10), {sort: 'ts', stickyFirst: true});

  // čas útoku po hráčích
  attackTable($('#att'), t.attack.bands, t.attackPlayers.map(p => ({name: p.name, bands: p.bands})).concat([{name: 'Tým', bands: t.attack.pts}]),
    `Kdo dal kolik bodů v kterém pásmu útoku. Útoků ~${t.attack.possessions}, ${t.attack.ptsPerPoss == null ? '—' : t.attack.ptsPerPoss.toFixed(2)} bodu na útok, Ø sekunda skórování ${f1(t.attack.avgSec)} s. Odhad z play-by-play (hodiny mají rozlišení 1 s); doskok v útoku pokračuje v témže útoku.`);

  // průběh
  sortTable($('#flow'), [
    {k: 'd', t: 'Soupeř', l: true, get: r => r.date, fmt: (v, r) => oppCell(r), asc: true},
    {k: 'sc', t: 'Skóre', get: r => r.score[0] - r.score[1], fmt: (v, r) => res(r) + ' ' + pair(...r.score)},
    {k: 'lead', t: 'Ve vedení (min)', get: r => r.leading[0] - r.leading[1], fmt: (v, r) => f0(r.leading[0]) + ':' + f0(r.leading[1])},
    {k: 'lc', t: 'Změny vedení', get: r => r.leadChanges},
    {k: 'ml', t: 'Největší vedení', get: r => r.maxLead[0] - r.maxLead[1], fmt: (v, r) => '+' + r.maxLead[0] + ' / +' + r.maxLead[1]},
    {k: 'r0', t: 'Náš nejdelší běh', get: r => r.maxRun[0], fmt: v => v + ':0'}, {k: 'r1', t: 'Jejich nejdelší běh', get: r => r.maxRun[1], fmt: v => v + ':0', asc: true},
    {k: 'af', t: 'Asistované koše', get: r => r.astFg[0][1] ? r.astFg[0][0] / r.astFg[0][1] : null, fmt: (v, r) => `${r.astFg[0][0]}/${r.astFg[0][1]} : ${r.astFg[1][0]}/${r.astFg[1][1]}`}],
    log, {sort: 'd', dir: 1});
  const segTot = t.segments;
  sortTable($('#seg'), [
    {k: 'd', t: 'Soupeř', l: true, get: r => r.date, fmt: (v, r) => oppCell(r), asc: true},
    {k: 'f3', t: 'První 3 min čtvrtin', get: r => r.segments.first3[0] - r.segments.first3[1], fmt: (v, r) => `<span class="${cls(v)}">${pair(...r.segments.first3)}</span>`},
    {k: 'l3', t: 'Posledních 3 min čtvrtin', get: r => r.segments.last3[0] - r.segments.last3[1], fmt: (v, r) => `<span class="${cls(v)}">${pair(...r.segments.last3)}</span>`},
    {k: 'l5', t: 'Posledních 5 min zápasu', get: r => r.segments.last5[0] - r.segments.last5[1], fmt: (v, r) => `<span class="${cls(v)}">${pair(...r.segments.last5)}</span>`}],
    log, {sort: 'd', dir: 1, foot: `<tfoot><tr class="tot"><td class="l">Celkem</td><td>${pair(...segTot.first3)}</td><td>${pair(...segTot.last3)}</td><td>${pair(...segTot.last5)}</td></tr></tfoot>`});

  // silné a slabé stránky
  const of = R.of || 12;
  const leagueVal = (k, where) => where === 'perGame' ? ((lg.averages || {}).perGame || {})[k === 'ppg' || k === 'oppg' ? 'pts' : k] : avg[k.replace('opp_', '')];
  const item = k => {
    const [lab, where] = METRIC_LABELS[k] || [k, 'adv'];
    const v = t[where] && t[where][k];
    const a = k === 'net' || k === 'diff' ? 0 : leagueVal(k, where);
    return `<li><b>${lab}</b> — ${k === 'ast_to' ? (v == null ? '—' : v.toFixed(2)) : f1(v)} <span class="muted">(${R[k]}. v lize${a != null ? ', průměr ' + (k === 'ast_to' ? a.toFixed(2) : f1(a)) : ''})</span></li>`;
  };
  const ks = Object.keys(METRIC_LABELS).filter(k => R[k] != null && k !== 'pace');  // tempo není dobré ani špatné
  const strong = ks.filter(k => R[k] <= 3).sort((a, b) => R[a] - R[b]);
  const weak = ks.filter(k => R[k] > of - 3).sort((a, b) => R[b] - R[a]);
  const extra = [];
  const zb = t.zones;
  if (zb.corner3 && zb.corner3.a >= 10) extra.push(`Trojky z rohu ${zb.corner3.m}/${zb.corner3.a} (${f0(zb.corner3.pct)} %), mimo roh ${zb.above3.m}/${zb.above3.a} (${f0(zb.above3.pct)} %).`);
  extra.push(`Body z výmalby ${t.totals.paint}:${t.oppTotals.paint}, z lavičky ${t.totals.bench}:${t.oppTotals.bench}, z druhé šance ${t.totals.second}:${t.oppTotals.second}, po ztrátách soupeře ${t.totals.offto}:${t.oppTotals.offto}.`);
  extra.push(`Konce čtvrtin ${pair(...segTot.last3)}, začátky čtvrtin ${pair(...segTot.first3)}, posledních 5 minut zápasů ${pair(...segTot.last5)}.`);
  $('#sw').innerHTML = `<div class="panel"><h3 class="pos">Na čem ${esc(L)} stojí</h3><ul>${strong.map(item).join('') || '<li class="muted">Žádná metrika v top 3 ligy.</li>'}</ul></div>
    <div class="panel"><h3 class="neg">Na čem pracovat</h3><ul>${weak.map(item).join('') || '<li class="muted">Žádná metrika mezi posledními třemi.</li>'}</ul></div>
    <div class="panel" style="grid-column:1/-1"><h3>Další čísla</h3><ul>${extra.map(x => `<li>${x}</li>`).join('')}</ul></div>`;
}

/* ---------------- scouting „Jak na <tým>“ ---------------- */
// text plánu přichází z dat (nbl/scouting.py) s tučným písmem <b>; vše ostatní se escapuje
const rich = s => esc(s).replace(/&lt;(\/?)b&gt;/g, '<$1b>');
const TONE = {good: 'příležitost', bad: 'nebezpečí', warn: 'pozor'};
const venueTxt = v => v === 'home' ? 'doma' : 'venku';
const gamesWord = n => n === 1 ? 'zápas' : n >= 2 && n <= 4 ? 'zápasy' : 'zápasů';

async function viewScoutIndex(app) {
  const idx = await getJSON('scouting/index.json');
  const nextLine = n => n ? `${venueTxt(n.venue)} proti ${esc(label(n.opponentSlug) || n.opponent)} · ${fmtDay(n.datetime)}` : 'bez dalšího zápasu v rozpisu';
  app.innerHTML = `<section><h1>Scouting</h1>
    <p class="muted" style="max-width:72ch">Automatický herní plán na každý klub ligy: na co si dát pozor, co využít, klíčoví hráči, koho faulovat a koho ne, sestavy, forma a změny v kádru. Počítá se ze všech odehraných zápasů sezóny a přepočítává se po každém zápase.</p>
    <div class="games scout-list">${idx.teams.map(t => `<a class="game scout-card" href="#/scouting/${esc(t.slug)}">
      <div class="meta"><span>${t.record.pos ? t.record.pos + '. místo' : ''}</span><span>${t.record.w}-${t.record.l} · net ${signed(t.net)}</span></div>
      <div class="row"><span class="t">${logo(t.slug)}${esc(t.name)}</span></div>
      <div class="muted" style="font-size:.78rem">Příště: ${nextLine(t.next)}</div>
      <ul class="tone-list">${t.headline.map(h => `<li class="${h.tone}">${esc(h.title)}</li>`).join('')}</ul></a>`).join('')}</div>
    <div class="caption">Data ${new Date(idx.generatedAt).toLocaleString('cs-CZ')}. Plán je generovaný automaticky z čísel, ne od trenéra.</div></section>`;
}

async function viewScout(app, slug) {
  const s = await getJSON('scouting/' + slug + '.json');
  const r = s.record, rt = s.ratings, C = s.cases, nx = s.next;
  const rkS = k => { const v = rt.ranks[k]; if (v == null) return ''; return `<span class="rk ${v <= 3 ? 'top' : v > rt.of - 3 ? 'bot' : ''}">${v}.</span>`; };
  const stat = (v, cap, c) => `<div class="stat"><b class="${c || ''}">${v}</b><span>${cap}</span></div>`;
  const pairTxt = p => p ? `${pair(p.pf, p.pa)} <span class="muted">(${signed(p.pm)}, ${f0(p.min)} min)</span>` : '—';
  const L = s.lineups;
  const finds = [];
  const fnd = (lab, tone, big, body) => `<div class="panel find ${tone}"><span class="eyebrow">${lab}</span><b class="big ${tone === 'good' ? 'pos' : tone === 'bad' ? 'neg' : ''}">${big}</b><div style="font-size:.88rem">${body}</div></div>`;
  if (L.impact) finds.push(fnd('Největší dopad', 'warn', esc(L.impact.short), `S ním ${signed(L.impact.on)} na 100 držení (${f0(L.impact.min)} min), bez něj ${signed(L.impact.off)} (${f0(L.impact.offMin)} min).`));
  if (L.topFive) finds.push(fnd('Nejpoužívanější pětka', L.topFive.pm >= 0 ? 'bad' : 'good', pair(L.topFive.pf, L.topFive.pa), `${esc(L.topFive.short.join(', '))}: ${f1(L.topFive.min)} min${L.topFive.games ? ' v ' + L.topFive.games + ' ' + gamesWord(L.topFive.games) : ''}.`));
  if (L.bestPair) finds.push(fnd('Nejlepší dvojice', 'bad', signed(L.bestPair.pm), `${esc(L.bestPair.short.join(' + '))}: ${f0(L.bestPair.min)} min, ${pair(L.bestPair.pf, L.bestPair.pa)}.`));
  if (L.worstPair) finds.push(fnd('Nejslabší dvojice', 'good', signed(L.worstPair.pm), `${esc(L.worstPair.short.join(' + '))}: ${f0(L.worstPair.min)} min, ${pair(L.worstPair.pf, L.worstPair.pa)}.`));
  const tbl = (head, rows) => `<div class="tw"><table><thead><tr>${head.map((h, i) => `<th class="${i ? '' : 'l'}">${h}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(c => `<tr>${c.map((v, i) => `<td class="${i ? '' : 'l'}">${v}</td>`).join('')}</tr>`).join('') : `<tr><td class="l muted" colspan="${head.length}">Nikdo nesplňuje podmínky.</td></tr>`}</tbody></table></div>`;
  const ftRows = l => l.map(x => [`<span class="name">${esc(x.short)}</span>`, `${x.ftm}/${x.fta}`, f0(x.pct) + ' %', f1(x.ftaPer40)]);
  const tpRows = l => l.map(x => [`<span class="name">${esc(x.short)}</span>`, `${x.tpm}/${x.tpa}`, f0(x.pct) + ' %', x.share == null ? '—' : x.share + ' %', x.corner[1] ? `${x.corner[0]}/${x.corner[1]}` : '—']);
  const rot = s.rotation;
  app.innerHTML = `
    <div class="team-hero">${s.logo ? `<img src="${esc(s.logo)}" alt="" onerror="this.remove()">` : ''}<div>
      <div class="eyebrow">Scouting soupeře · Maxa NBL ${SEASON_LABEL} · trenér ${esc(s.coach || '—')} · ${s.games} ${gamesWord(s.games)}</div>
      <h1>Jak na ${esc(C.acc)}</h1>
      <div class="muted">${esc(s.name)} · ${r.pos ? r.pos + '. místo · ' : ''}${r.w}-${r.l} · doma ${esc(r.home || '—')} · venku ${esc(r.away || '—')} · série ${esc(r.streak || '—')} · <a href="#/tym/${esc(slug)}">kompletní rozbor týmu →</a></div></div>
      <div style="margin-left:auto"><select id="scoutPick" aria-label="Tým">${Object.keys(TEAMS).sort((a, b) => label(a).localeCompare(label(b), 'cs')).map(x => `<option value="${x}" ${x === slug ? 'selected' : ''}>${esc(TEAMS[x].name)}</option>`).join('')}</select></div></div>
    ${nx ? `<div class="panel next-game"><span class="eyebrow">Příští zápas</span><div>${esc(fmtDate(nx.datetime))} · ${esc(nx.round || '')} · ${venueTxt(nx.venue)} proti ${nx.opponentSlug && TEAMS[nx.opponentSlug] ? `<a href="#/scouting/${esc(nx.opponentSlug)}">${esc(TEAMS[nx.opponentSlug].name)}</a>` : esc(nx.opponent)}</div></div>` : ''}
    <section><div class="stats">
      ${stat(f1(rt.ortg) + rkS('ortg'), 'Útočný rating (ORtg)')}${stat(f1(rt.drtg) + rkS('drtg'), 'Obranný rating (DRtg)')}
      ${stat(signed(rt.net) + rkS('net'), 'Net rating', cls(rt.net))}${stat(f1(rt.pace) + rkS('pace'), 'Tempo (držení/40 min)')}
      ${stat(pair(s.form.pf, s.form.pa), `Posledních ${s.form.games.length} zápasů`, cls(s.form.pf - s.form.pa))}
    </div></section>

    <section><h2>Jak na ${esc(C.acc)}</h2>
      <div class="grid g3">${s.plan.map((x, i) => `<div class="panel find ${x.tone}"><span class="eyebrow">${i + 1}. ${TONE[x.tone]}</span><b>${esc(x.title)}</b><div style="font-size:.9rem">${rich(x.text)}</div></div>`).join('') || '<div class="muted">Zatím málo dat.</div>'}</div>
      <div class="caption">Zelená = příležitost pro soupeře, červená = nebezpečí, žlutá = na co si dát pozor. Body jsou seřazené podle síly signálu v datech (pořadí v lize, odchylka od průměru, velikost vzorku).</div></section>

    <section><h2>Klíčoví hráči</h2>
      <div class="grid g3">${s.keyPlayers.map(p => `<div class="panel kp"><div class="kp-h"><b>${p.shirt ? '#' + esc(p.shirt) + ' ' : ''}${esc(p.name)}</b><span class="badge">${esc(p.role)}</span>${p.active ? '' : '<span class="badge l">poslední zápasy nehrál</span>'}</div>
        <div class="muted" style="font-size:.8rem">${p.gp} ${gamesWord(p.gp)} (${p.gs}× v základu) · ${f1(p.mpg)} min · ${f1(p.ppg)} b. · ${f1(p.rpg)} dosk. · ${f1(p.apg)} as.</div>
        <ul>${p.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>`).join('')}</div></section>

    <section><h2>Fauly, střelba, výmalba</h2><div class="grid g2">
      <div class="panel"><h3 class="pos">Koho faulovat</h3>${tbl(['Hráč', 'TH', '%', 'TH/40'], ftRows(s.foulTargets))}
        <h3 class="neg" style="margin-top:14px">Koho nefaulovat</h3>${tbl(['Hráč', 'TH', '%', 'TH/40'], ftRows(s.dontFoul))}</div>
      <div class="panel"><h3 class="neg">Střelci, které hlídat</h3>${tbl(['Hráč', '3P', '%', 'Podíl trojek', 'Z rohu'], tpRows(s.shooters.guard))}
        <h3 class="pos" style="margin-top:14px">Nechat střílet z dálky</h3>${tbl(['Hráč', '3P', '%', 'Podíl trojek', 'Z rohu'], tpRows(s.shooters.leave))}
        <h3 class="neg" style="margin-top:14px">Pod košem</h3>${tbl(['Hráč', 'Výmalba', '%', 'Útoč. dosk.'], s.rim.map(x => [`<span class="name">${esc(x.short)}</span>`, `${x.m}/${x.a}`, f0(x.pct) + ' %', x.oreb]))}</div>
    </div><div class="caption">Trestné hody: hráči s aspoň 8 pokusy a 40 minutami. Střelci: aspoň 15 trojek a 60 minut. Výmalba: aspoň 15 pokusů a úspěšnost od 55 %.</div></section>

    <section><h2>Sestavy</h2><div class="grid g2">${finds.join('')}</div>
      <div class="caption">Skutečné skóre, když byl hráč nebo dvojice na hřišti. Dvojice s aspoň 30 minutami. Detail (matice dvojic, trojice, pětky) je v <a href="#/tym/${esc(slug)}">kompletním rozboru týmu</a>.</div></section>

    <section><h2>Forma a kádr</h2><div class="grid g2">
      <div class="panel"><h3>Posledních ${s.form.games.length} zápasů</h3>${tbl(['Soupeř', 'Skóre', 'Net'], s.form.games.slice().reverse().map(g => [`<a href="#/zapas/${g.fibaId}">${g.venue === 'home' ? 'vs ' : '@ '}${esc(g.opponent)}</a> <span class="muted">${esc(fmtDay(g.date))}</span>`, `<span class="badge ${g.result === 'W' ? 'w' : 'l'}">${g.result === 'W' ? 'V' : 'P'}</span> ${pair(...g.score)}`, `<span class="${cls(g.net)}">${signed(g.net)}</span>`]))}</div>
      <div class="panel"><h3>Změny v kádru</h3>
        ${rot.out.length ? `<p style="margin:0 0 6px"><b>Nehráli posledních ${rot.recent.length} zápasy:</b></p><ul>${rot.out.map(x => `<li>${esc(x.short)} <span class="muted">— ${x.gp} ${gamesWord(x.gp)}, ${f1(x.mpg)} min, ${f1(x.ppg)} b., naposledy ${esc(fmtDay(x.last))}</span></li>`).join('')}</ul>` : ''}
        ${rot.new.length ? `<p style="margin:10px 0 6px"><b>Noví v posledních zápasech:</b></p><ul>${rot.new.map(x => `<li>${esc(x.short)} <span class="muted">— od ${esc(fmtDay(x.first))}, ${f1(x.mpg)} min, ${f1(x.ppg)} b.</span></li>`).join('')}</ul>` : ''}
        ${!rot.out.length && !rot.new.length ? '<p class="muted" style="margin:0">Bez výrazných změn v posledních zápasech.</p>' : ''}
        <div class="caption">Hráči s aspoň 10 minutami na zápas. Sestavu před zápasem ověřit, data nezachytí zranění.</div></div>
    </div></section>

    <section><h2>Čtvrtiny a koncovky</h2><div class="grid g2">
      <div class="panel">${tbl(['Čtvrtina', 'Skóre', 'Na zápas', 'Vyhrané'], s.quarters.map(q => [q.q + '. čtvrtina', pair(q.pf, q.pa), `<span class="${cls(q.perGame)}">${signed(q.perGame)}</span>`, `${q.won}/${s.games}`]))}</div>
      <div class="panel">${tbl(['Úsek', 'Skóre'], [['První 3 min čtvrtin', pair(...(s.closing.first3 || [0, 0]))], ['Posledních 3 min čtvrtin', pair(...(s.closing.last3 || [0, 0]))], ['Posledních 5 min zápasu', pair(...s.closing.last5)]]
        .concat(s.closing.clutch && s.closing.clutch.games ? [['Vyrovnané koncovky (≤ 5 b.)', `${s.closing.clutch.w}-${s.closing.clutch.l}, ${pair(s.closing.clutch.pts, s.closing.clutch.opp)}`]] : []))}</div>
    </div><div class="caption">Skóre vždy ${esc(C.nom)} : soupeř.</div></section>
    <div class="caption">Vygenerováno ${new Date(s.generatedAt).toLocaleString('cs-CZ')} z ${s.games} ${gamesWord(s.games)}. Přepočítává se automaticky po každém zápase.</div>`;
  $('#scoutPick').onchange = e => { location.hash = '#/scouting/' + e.target.value; };
}

function attackTable(el, bands, rows, note) {
  const mx = Math.max(1, ...rows.flatMap(r => r.bands));
  el.innerHTML = `<div class="tx"><table class="heat"><thead><tr><th class="l"></th>${bands.map(b => `<th>${b} s</th>`).join('')}<th>Celkem</th></tr></thead><tbody>${rows.map(r =>
    `<tr><td class="l name">${esc(r.name)}</td>${r.bands.map(v => `<td class="h" style="background:color-mix(in srgb,var(--home) ${Math.round(8 + 60 * v / mx)}%,var(--panel));${v / mx > .55 ? 'color:#2b2b2b;font-weight:600' : ''}">${v}</td>`).join('')}<td><b>${r.bands.reduce((a, b) => a + b, 0)}</b></td></tr>`).join('')}</tbody></table></div>
    <div class="caption">${note}</div>`;
}

/* ---------------- ZÁPAS ---------------- */
async function viewMatch(app, fid) {
  const sch = await getJSON('schedule.json');
  const fx = sch.fixtures.find(f => String(f.fibaId) === fid) || {};
  let g = null;
  try { g = await getJSON('matches/' + fid + '.json'); } catch (e) { /* zatím jen živě */ }
  const start = fx.datetime ? new Date(fx.datetime).getTime() : 0;
  const maybeLive = (!g || g.status !== 'final') && Date.now() > start - 30 * 60e3 && Date.now() < start + 4 * 3600e3;
  if (maybeLive) {
    const lg = await getLive(fid);
    if (lg) g = lg;
  }
  if (!g) { app.innerHTML = `<div class="err">Zápas ${esc(fid)} zatím nemá statistiky${fx.datetime ? ' (začátek ' + fmtDate(fx.datetime) + ')' : ''}.</div>`; return; }
  renderMatch(app, g, fx);
  if (g.status !== 'final' && maybeLive) {
    liveTimer = setInterval(async () => {
      const lg = await getLive(fid);
      if (lg && lg.updatedAt !== g.updatedAt) { g = lg; renderMatch(app, g, fx, true); }
    }, LIVE_POLL_MS);
  }
}

let MT = {side: 'home', lu: 'fives'};
function renderMatch(app, g, fx, keepScroll) {
  const H = g.home, A = g.away;
  const live = g.status === 'live';
  const st = live ? `<span class="badge live">živě</span> ${esc(g.periodLabel)} · ${esc(g.clock)}${g.updatedAt ? ' · aktualizace ' + new Date(g.updatedAt).toLocaleTimeString('cs-CZ') : ''}`
    : g.status === 'final' ? 'Konec' + (g.period > 4 ? ' po prodloužení' : '') : 'Před zápasem';
  const y = window.scrollY;
  app.innerHTML = `
    <div class="score-hero">
      <div class="side"><img src="${esc(H.logo || '')}" alt="" onerror="this.remove()"><div><div class="nm"><a class="team-link" href="#/tym/${H.slug}">${esc(H.name)}</a></div><div class="muted">${esc(H.coach || '')}</div></div></div>
      <div><div class="sc"><span class="h">${H.score}</span> : <span class="a">${A.score}</span></div><div class="st">${st}</div>
        <div class="st">${esc((g.fixture || fx || {}).round || '')} · ${fmtDate((g.fixture || fx || {}).datetime)}${g.attendance ? ' · ' + g.attendance + ' diváků' : ''}</div></div>
      <div class="side r"><div><div class="nm"><a class="team-link" href="#/tym/${A.slug}">${esc(A.name)}</a></div><div class="muted">${esc(A.coach || '')}</div></div><img src="${esc(A.logo || '')}" alt="" onerror="this.remove()"></div>
    </div>
    ${live && g.live ? liveBlock(g) : ''}
    <section style="margin-top:16px"><div class="grid g2">
      <div class="panel"><h2>Skóre po čtvrtinách</h2><div id="qt"></div></div>
      <div class="panel"><h2>Průběh zápasu</h2>${leadChart(g)}<div class="caption">Rozdíl skóre (nad osou vede ${esc(H.label)}). ${g.flow.leadChanges}× střídání vedení, ${g.flow.ties}× vyrovnáno. Největší vedení ${esc(H.label)} +${H.lead.max}, ${esc(A.label)} +${A.lead.max}.</div></div>
    </div></section>
    <section><div class="grid g2">
      <div class="panel"><h2>Four factors & ratingy</h2><div class="cmp">${cmpRows(g)}</div><div class="caption">Držení ${f1(H.adv.poss)} / ${f1(A.adv.poss)}, pace ${f1(g.pace)}. ORtg = body na 100 držení.</div></div>
      <div class="panel"><h2>Body podle typu</h2><div class="cmp">${cmpBox(g)}</div>
        ${g.flow.runs.length ? `<h3 style="margin-top:16px">Série bez odpovědi</h3><div style="font-size:.85rem">${g.flow.runs.map(r => `<div><span class="dot ${r.team === 'home' ? 'h' : 'a'}"></span><b>${r.pts}:0</b> ${esc(g[r.team].label)} · ${esc(r.start)} – ${esc(r.end)} <span class="muted">(${r.from.join(':')} → ${r.to.join(':')})</span></div>`).join('')}</div>` : ''}
        ${clutchLine(g)}</div>
    </div></section>
    <section><div class="tabs" id="side"><button data-s="home" class="${MT.side === 'home' ? 'on' : ''}">${esc(H.label)}</button><button data-s="away" class="${MT.side === 'away' ? 'on away' : ''}">${esc(A.label)}</button></div>
      <h2>Box score</h2><div id="box"></div>
      <div class="grid g2" style="margin-top:16px">
        <div class="panel"><h2>Střely</h2><div id="shots"></div></div>
        <div class="panel"><h2>Body podle času útoku</h2><div id="att"></div></div>
      </div>
      <h2 style="margin-top:16px">Sestavy</h2><div class="tabs" id="lu"><button data-s="fives">Pětky</button><button data-s="trios">Trojice</button><button data-s="pairs">Dvojice</button></div><div id="lut"></div>
      <h2 style="margin-top:16px">Asistenční dvojice</h2><div id="ast"></div>
    </section>`;
  sortTable($('#qt'), [{k: 't', t: '', l: true, get: r => r.t, s: false}].concat(g.quarters.map((q, i) => ({k: 'q' + i, t: q.label, get: r => r.q[i], s: false})),
    [{k: 'tot', t: 'Celkem', get: r => r.tot, s: false, fmt: v => `<b>${v}</b>`}]),
    [{t: H.label, q: g.quarters.map(q => q.home), tot: H.score}, {t: A.label, q: g.quarters.map(q => q.away), tot: A.score}]);
  const sideBtns = $('#side').querySelectorAll('button');
  sideBtns.forEach(b => b.onclick = () => { MT.side = b.dataset.s; sideBtns.forEach(x => x.classList.remove('on', 'away')); b.classList.add('on'); if (MT.side === 'away') b.classList.add('away'); drawSide(g); });
  $('#lu').querySelectorAll('button').forEach(b => { b.classList.toggle('on', b.dataset.s === MT.lu); b.onclick = () => { MT.lu = b.dataset.s; $('#lu').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); drawLineups(g); }; });
  drawSide(g);
  if (keepScroll) window.scrollTo(0, y);
}

function liveBlock(g) {
  const L = g.live;
  const oc = s => (L.onCourt[s] || []).map(p => `<span>#${esc(p.shirt)} ${esc(p.name)}</span>`).join('');
  const ft = s => (L.foulTrouble[s] || []).map(p => `${esc(p.name)} (${p.pf})`).join(', ') || '—';
  return `<section class="panel" style="margin-top:16px;border-color:var(--bad)"><h2><span class="badge live">živě</span> Teď na hřišti</h2>
    <div class="grid g2">
      <div><div class="eyebrow"><span class="dot h"></span>${esc(g.home.label)} · týmové fauly ${L.teamFoulsPeriod.home} · oddechy ${L.timeoutsUsed.home}</div><div class="oncourt" style="margin-top:6px">${oc('home')}</div><div class="caption">Faulové potíže: ${ft('home')}</div></div>
      <div><div class="eyebrow"><span class="dot a"></span>${esc(g.away.label)} · týmové fauly ${L.teamFoulsPeriod.away} · oddechy ${L.timeoutsUsed.away}</div><div class="oncourt" style="margin-top:6px">${oc('away')}</div><div class="caption">Faulové potíže: ${ft('away')}</div></div>
    </div>
    <div class="caption">${L.currentRun ? `Aktuální série: <b>${esc(g[L.currentRun.team].label)} ${L.currentRun.pts}:0</b> od ${esc(L.currentRun.since)}. ` : ''}Posledních 5 minut: ${signed(L.last5min.margin)} pro ${esc(L.last5min.margin >= 0 ? g.home.label : g.away.label)}.</div></section>`;
}

function cmpBar(lbl, hv, av, hi, fmt = f1) {
  const mx = Math.max(Math.abs(hv || 0), Math.abs(av || 0), 1e-9);
  const hB = hi ? hv >= av : hv <= av;
  return `<div><div class="lbl"><span>${lbl}</span></div>
    <div class="row"><span class="who"><span class="dot h"></span></span><div class="track"><div class="fill h" style="width:${100 * Math.max(0, hv || 0) / mx}%"></div></div><span class="v ${hB ? 'pos' : ''}">${fmt(hv)}</span></div>
    <div class="row"><span class="who"><span class="dot a"></span></span><div class="track"><div class="fill a" style="width:${100 * Math.max(0, av || 0) / mx}%"></div></div><span class="v ${!hB ? 'pos' : ''}">${fmt(av)}</span></div></div>`;
}
function cmpRows(g) {
  const h = g.home.adv, a = g.away.adv;
  return [['ORtg (body na 100 držení)', 'ortg', true], ['eFG %', 'efg', true], ['TOV % (ztrátovost)', 'tov', false], ['ORB % (útočné doskoky)', 'orb', true], ['FT rate (FTM/FGA)', 'ftr', true], ['TS %', 'ts', true]]
    .map(([l, k, hi]) => cmpBar(l, h[k], a[k], hi)).join('');
}
function cmpBox(g) {
  const h = g.home.box, a = g.away.box;
  return [['Body v paintu', 'paint'], ['Rychlé protiútoky', 'fast'], ['Druhé šance', 'second'], ['Po ztrátách soupeře', 'offto'], ['Lavička', 'bench'], ['Asistence', 'ast']]
    .map(([l, k]) => cmpBar(l, h[k], a[k], true, f0)).join('');
}
function clutchLine(g) {
  const h = g.home.clutch, a = g.away.clutch;
  if (!(h.fga + h.fta + a.fga + a.fta)) return '';
  const who = c => c.players.slice(0, 3).map(p => esc(p.name) + ' ' + p.pts).join(', ');
  return `<h3 style="margin-top:16px">Clutch (posl. 5 min, rozdíl ≤ 5)</h3><div style="font-size:.85rem">
    <div><span class="dot h"></span>${h.pts} b. · FG ${h.fgm}/${h.fga} · TH ${h.ftm}/${h.fta} · ztráty ${h.to} ${h.players.length ? '· ' + who(h) : ''}</div>
    <div><span class="dot a"></span>${a.pts} b. · FG ${a.fgm}/${a.fga} · TH ${a.ftm}/${a.fta} · ztráty ${a.to} ${a.players.length ? '· ' + who(a) : ''}</div></div>`;
}

function leadChart(g) {
  const tl = g.flow.timeline, W = 600, Hh = 170, pl = 30, pr = 6, pt = 8, pb = 18;
  const total = Math.max(g.minutes * 60, tl.length ? tl[tl.length - 1][0] : 1, 1);
  let m = 6; tl.forEach(p => m = Math.max(m, Math.abs(p[1])));
  const X = el => pl + (W - pl - pr) * el / total, Y = v => pt + (Hh - pt - pb) * (0.5 - 0.5 * v / m);
  let path = `M${X(0)},${Y(0)}`, py = Y(0);
  for (const [el, v] of tl) { path += ` L${X(el).toFixed(1)},${py.toFixed(1)} L${X(el).toFixed(1)},${Y(v).toFixed(1)}`; py = Y(v); }
  path += ` L${X(total)},${py.toFixed(1)}`;
  const area = (sign) => { let d = `M${X(0)},${Y(0)}`, yy = Y(0); for (const [el, v] of tl) { const vv = sign > 0 ? Math.max(0, v) : Math.min(0, v); d += ` L${X(el).toFixed(1)},${yy.toFixed(1)} L${X(el).toFixed(1)},${Y(vv).toFixed(1)}`; yy = Y(vv); } return d + ` L${X(total)},${yy.toFixed(1)} L${X(total)},${Y(0)} Z`; };
  const qs = []; for (let s = 600, i = 1; s < total; s += (i < 4 ? 600 : 300), i++) qs.push(s);
  return `<svg class="chart" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Průběh rozdílu skóre">
    ${qs.map(s => `<line x1="${X(s)}" x2="${X(s)}" y1="${pt}" y2="${Hh - pb}" stroke="#525048"/>`).join('')}
    <line x1="${pl}" x2="${W - pr}" y1="${Y(0)}" y2="${Y(0)}" stroke="#6f6e66"/>
    <path d="${area(1)}" fill="rgba(255,211,26,.28)"/><path d="${area(-1)}" fill="rgba(159,180,199,.28)"/>
    <path d="${path}" fill="none" stroke="#f5f5f2" stroke-width="1.4"/>
    <text x="2" y="${Y(m) + 8}">+${m}</text><text x="2" y="${Y(-m)}">−${m}</text>
    ${g.quarters.map((q, i) => { const s0 = i < 4 ? i * 600 : 2400 + (i - 4) * 300, s1 = i < 4 ? s0 + 600 : s0 + 300; return `<text x="${(X(s0) + X(Math.min(s1, total))) / 2 - 8}" y="${Hh - 4}">${q.label}</text>`; }).join('')}
  </svg>`;
}

function drawSide(g) {
  const T = g[MT.side];
  const col = MT.side === 'home' ? 'var(--home)' : 'var(--away)';
  const tot = T.box;
  sortTable($('#box'), [
    {k: 'name', t: 'Hráč', l: true, get: r => r.name, asc: true, fmt: (v, r) => `<span class="muted">${esc(r.shirt)}</span> <span class="name">${esc(v)}</span>${r.starter ? ' <span class="badge">S</span>' : ''}`},
    {k: 'min', t: 'Min', get: r => r.min, fmt: f1}, {k: 'pts', t: 'Body', get: r => r.pts, fmt: v => `<b>${v}</b>`},
    {k: 'fg', t: 'FG', get: r => r.fga, fmt: (v, r) => r.fgm + '/' + r.fga}, {k: 'tp', t: '3P', get: r => r.tpa, fmt: (v, r) => r.tpm + '/' + r.tpa},
    {k: 'ft', t: 'TH', get: r => r.fta, fmt: (v, r) => r.ftm + '/' + r.fta},
    {k: 'reb', t: 'Dosk.', get: r => r.reb, fmt: (v, r) => v + ` <span class="muted">${r.oreb}/${r.dreb}</span>`},
    {k: 'ast', t: 'As', get: r => r.ast}, {k: 'stl', t: 'Zi', get: r => r.stl}, {k: 'blk', t: 'Bl', get: r => r.blk}, {k: 'to', t: 'Zt', get: r => r.to, asc: true},
    {k: 'pf', t: 'Fa', get: r => r.pf}, {k: 'ts', t: 'TS%', get: r => r.ts, fmt: f0}, {k: 'usg', t: 'USG%', get: r => r.usg, fmt: f0},
    {k: 'eff', t: 'EFF', get: r => r.eff}, {k: 'gmsc', t: 'GmSc', get: r => r.gmsc, fmt: f1},
    {k: 'pm', t: '+/−', get: r => r.pm, fmt: signed, cls: cls}, {k: 'onOff', t: 'On/off', get: r => r.onOff, fmt: signed, cls: cls, title: 'net rating s hráčem minus bez něj'}],
    T.players, {sort: 'pts', stickyFirst: true,
      foot: `<tfoot><tr class="tot"><td class="l sticky">Tým</td><td></td><td>${tot.pts}</td><td>${tot.fgm}/${tot.fga}</td><td>${tot.tpm}/${tot.tpa}</td><td>${tot.ftm}/${tot.fta}</td><td>${tot.reb} <span class="muted">${tot.oreb}/${tot.dreb}</span></td><td>${tot.ast}</td><td>${tot.stl}</td><td>${tot.blk}</td><td>${tot.to}</td><td>${tot.pf}</td><td>${f0(T.adv.ts)}</td><td></td><td></td><td></td><td></td><td></td></tr></tfoot>`});
  // střely
  const ZL = {paint: 'Dvojka v paintu', mid: 'Střední dvojka', corner3: 'Trojka z rohu', above3: 'Trojka z oblouku'};
  $('#shots').innerHTML = shotChart(T.shots, col) + `<div class="tx"><table style="margin-top:8px">${Object.keys(ZL).map(z => {
    const v = T.zones[z]; return `<tr><td class="l">${ZL[z]}</td><td>${v.m}/${v.a}</td><td>${f0(v.pct)} %</td></tr>`; }).join('')}</table></div>`;
  attackTable($('#att'), T.attack.bands, T.attack.players.map(p => ({name: p.name, bands: p.bands})).concat([{name: 'Tým', bands: T.attack.team}]),
    `Útoků ~${T.attack.possessions}, ${T.attack.ptsPerPoss == null ? '—' : T.attack.ptsPerPoss.toFixed(2)} bodu na útok, Ø sekunda skórování ${f1(T.attack.avgSec)} s. Odhad z play-by-play.`);
  drawLineups(g);
  sortTable($('#ast'), [{k: 'p', t: 'Nahrávač → střelec', l: true, get: r => r.passer, fmt: (v, r) => esc(r.passer) + ' → ' + esc(r.scorer), s: false},
    {k: 'ast', t: 'Asist.', get: r => r.ast}, {k: 'pts', t: 'Body', get: r => r.pts}], T.assistPairs, {sort: 'ast'});
}
function drawLineups(g) {
  const T = g[MT.side];
  sortTable($('#lut'), [
    {k: 'players', t: 'Hráči', l: true, get: r => r.players.join(', '), fmt: v => `<span style="white-space:normal">${esc(v)}</span>`, s: false},
    {k: 'min', t: 'Min', get: r => r.min, fmt: f1}, {k: 'sc', t: 'Skóre', get: r => r.pf, fmt: (v, r) => r.pf + ':' + r.pa},
    {k: 'pm', t: '+/−', get: r => r.pm, fmt: signed, cls: cls}, {k: 'ortg', t: 'ORtg', get: r => r.ortg, fmt: f1}, {k: 'drtg', t: 'DRtg', get: r => r.drtg, fmt: f1, asc: true},
    {k: 'net', t: 'Net', get: r => r.net, fmt: v => `<b>${signed(v)}</b>`, cls: cls}, {k: 'efg', t: 'eFG my/soup.', get: r => r.efg, fmt: (v, r) => f0(r.efg) + ' / ' + f0(r.oefg)}],
    T.lineups[MT.lu], {sort: 'min'});
}

function shotChart(shots, col) {
  // polovina hřiště 14 × 15 m, koš vlevo (souřadnice FIBA v % délky 28 m a šířky 15 m)
  const W = 420, H = 450, sx = W / 14, sy = H / 15;
  const mx = x => x / 100 * 28 * sx, my = y => y / 100 * 15 * sy;
  const hx = mx(5.2), hy = H / 2, r3 = 6.75 * sx, keyW = 4.9 * sy, keyL = 5.8 * sx;
  const cornerY = 6.6 * sy, ang = Math.asin(cornerY / r3), cx = hx + r3 * Math.cos(ang);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" style="max-width:420px;margin:0 auto;background:var(--court)">
    <g fill="none" stroke="#6f6e66" stroke-width="2">
      <rect x="1" y="1" width="${W - 2}" height="${H - 2}"/>
      <rect x="1" y="${(H - keyW) / 2}" width="${keyL}" height="${keyW}"/>
      <path d="M${1 + keyL},${H / 2 - 1.8 * sy} A${1.8 * sy},${1.8 * sy} 0 0 1 ${1 + keyL},${H / 2 + 1.8 * sy}"/>
      <line x1="1" y1="${hy - cornerY}" x2="${cx}" y2="${hy - cornerY}"/><line x1="1" y1="${hy + cornerY}" x2="${cx}" y2="${hy + cornerY}"/>
      <path d="M${cx},${hy - cornerY} A${r3},${r3} 0 0 1 ${cx},${hy + cornerY}"/>
      <circle cx="${hx}" cy="${hy}" r="${0.23 * sx}" stroke="${col}"/>
    </g>
    ${shots.map(s => s[2]
      ? `<circle cx="${mx(s[0]).toFixed(1)}" cy="${my(s[1]).toFixed(1)}" r="5" fill="${col}" stroke="#2d2d2d" stroke-width="1.5"/>`
      : `<g stroke="#a3a29a" stroke-width="1.8"><line x1="${mx(s[0]) - 4}" y1="${my(s[1]) - 4}" x2="${mx(s[0]) + 4}" y2="${my(s[1]) + 4}"/><line x1="${mx(s[0]) - 4}" y1="${my(s[1]) + 4}" x2="${mx(s[0]) + 4}" y2="${my(s[1]) - 4}"/></g>`).join('')}
  </svg><div class="caption" style="text-align:center">● proměněná · × minutá</div>`;
}

route();
})();
