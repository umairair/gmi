/*
 * GMI · Runner dashboard: one vanilla ES module, no build step, no dependencies.
 * Data contract: scripts/agent/dashboard/api.ts (Snapshot, TranscriptChunk, ControlAction ...) and
 * scripts/agent/runner-control.ts (RunnerState, SessionRecord, SteerView, RunnerConfig).
 *
 * Security: everything the server sends (transcripts, STATUS, the log, commit subjects) is untrusted
 * text. The DOM is built with createElement + textContent only; nothing is ever assigned to innerHTML,
 * and the light markdown renderer below produces nodes, never HTML strings.
 */

// ==== constants and state ==========================================================================

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const TOKEN = $('meta[name="dashboard-token"]')?.getAttribute('content') ?? '';
const TOKEN_OK = Boolean(TOKEN) && !TOKEN.includes('%%');
const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const MOD = IS_MAC ? '⌘' : 'Ctrl';

const TABS = ['live', 'feedback', 'analytics', 'roadmap', 'system', 'settings'];
const TAB_LABEL = { live: 'Live', feedback: 'Feedback', analytics: 'Analytics', roadmap: 'Roadmap', system: 'System', settings: 'Settings' };
const TAB_ICON = { live: 'pulse', feedback: 'inbox', analytics: 'chart', roadmap: 'map', system: 'server', settings: 'sliders' };
const STEER_MAX = 4000; // runner-control.ts STEER_MAX
const MISSIONS_MAX = 100; // server.ts startRunner accepts 0-100
// runner-control.ts RANGES (the server validates again; these only bound the steppers)
const RANGES = { sessionTimeoutMin: [10, 720], idleTimeoutMin: [5, 240], reviewEvery: [0, 50], stuckThreshold: [2, 20], maxFailures: [1, 10], quietFrom: [0, 23], quietTo: [0, 23], dailyBudgetUsd: [0, 10000], maxSessionsPerDay: [0, 500], codexSharePct: [0, 50], codexReservePct: [0, 90], codexMaxPerDay: [0, 20], codexTimeoutMin: [10, 240] };
const LIVE_TAIL = 400;
const DRAWER_TAIL = 1500;
const TAIL_MAX = 2000; // server.ts clamps ?tail= to 2000, and its transcript readers keep the last 2000 items
const TL_MAX = 4000;

const store = {
  get(k, d) { try { const v = localStorage.getItem(`runner-dash:${k}`); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`runner-dash:${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
};

/** The one state object. `snap` is the last Snapshot; everything else is view state. */
const S = {
  snap: null,
  conn: 'connecting',          // connecting | live | reconnecting | offline
  lastMsgAt: 0,
  retryAt: 0,
  tab: TABS.includes(store.get('tab', 'live')) ? store.get('tab', 'live') : 'live',
  theme: store.get('theme', 'system'),
  notify: store.get('notify', false),
  tlFilters: { text: true, tools: true, results: true, thinking: true, system: true, ...store.get('tlFilters', {}) },
  steerTarget: store.get('steerTarget', 'now'),
  perDayMetric: store.get('perDayMetric', 'sessions'),
  historyFilter: 'all', historyQuery: '', historyLimit: 25,
  expanded: new Set(),         // session ids open in the history table
  tables: new Set(),           // chart ids showing their table view
  charts: {},                  // chart id -> columnChart handle, for in-place updates
  logQuery: '', logAlertsOnly: false, logFollow: true,
  hideMet: store.get('hideMet', false),
  alertsAll: false, steerAll: false,
  form: null, formDirty: false, configUpdate: null,
  bannerMsg: null,
  integrityOpen: false,        // the integrity warning's details are open (kept across rebuilds)
  answering: null,             // { kind, text } of the founder item whose composer is open (follows an edited item)
  answerNote: null,            // null | 'changed' (a session rewrote the item) | 'gone' (it left STATUS)
  composer: null,              // the open composer's elements (composerEl)
  answerTarget: 'now',
  drafts: store.get('answerDrafts', {}),
  answered: store.get('answered', {}),
  live: { file: null, isLive: false, loading: false, session: null },
  drawer: { file: null, tail: DRAWER_TAIL, session: null },
  busy: new Set(),
  keys: {},                    // section -> last render key
  tickers: new Map(),          // name -> fn, run every second
};

// ==== DOM helpers ==================================================================================

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) setProps(el, props);
  add(el, kids);
  return el;
}
function setProps(el, props) {
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'data') { for (const [dk, dv] of Object.entries(v)) if (dv !== undefined && dv !== null) el.dataset[dk] = String(dv); }
    else if (k === 'style') for (const [p, sv] of Object.entries(v)) el.style.setProperty(p, String(sv));
    else if (['value', 'checked', 'disabled', 'hidden', 'open', 'selected', 'indeterminate'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
}
/**
 * replaceChildren that skips null/false like h() does (replaceChildren(null) would print "null").
 * Focus inside `el` on an element with a `data-fk` key moves to the rebuilt element with the same key.
 */
function put(el, ...kids) {
  const a = document.activeElement;
  const fk = a && a !== el && el.contains(a) ? a.getAttribute('data-fk') : null;
  el.replaceChildren(); add(el, kids);
  if (fk) el.querySelector(`[data-fk="${CSS.escape(fk)}"]`)?.focus({ preventScroll: true });
}
function add(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false || k === '') continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
const SVGNS = 'http://www.w3.org/2000/svg';
function sv(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'text') el.textContent = String(v);
    else el.setAttribute(k, String(v));
  }
  add(el, kids);
  return el;
}

const ICONS = {
  play: 'M7.5 5.2v13.6a.6.6 0 0 0 .9.5l10.8-6.8a.6.6 0 0 0 0-1L8.4 4.7a.6.6 0 0 0-.9.5z',
  pause: 'M8.5 5.5v13M15.5 5.5v13',
  stop: 'M7 6.5h10a.5.5 0 0 1 .5.5v10a.5.5 0 0 1-.5.5H7a.5.5 0 0 1-.5-.5V7a.5.5 0 0 1 .5-.5z',
  x: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  send: 'M20.5 3.5 10 14M20.5 3.5 14 20.5l-4-6.5-6.5-4z',
  bolt: 'M13 3 5 13.5h6L10 21l8-10.5h-6z',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.3a2.7 2.7 0 1 0 0 5.4 2.7 2.7 0 0 0 0-5.4z',
  ban: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM6 6l12 12',
  power: 'M12 3.5v8M7.2 6.4a7.5 7.5 0 1 0 9.6 0',
  refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4',
  eraser: 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4',
  search: 'M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l4.5 4.5',
  sun: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1.1 1.1M17.3 17.3l1.1 1.1M5.6 18.4l1.1-1.1M17.3 6.7l1.1-1.1',
  moon: 'M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z',
  monitor: 'M4 5h16a.5.5 0 0 1 .5.5v10a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5v-10A.5.5 0 0 1 4 5zM8.5 20h7M12 16v4',
  branch: 'M6.5 4v11M6.5 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM17.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM17.5 9c0 4.5-5 4.5-10.5 7',
  commit: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM3.5 12H9M15 12h5.5',
  terminal: 'M5 7.5l4.5 4.5L5 16.5M12 17h7',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2',
  inbox: 'M3.5 13.5h5l1.5 2.5h4l1.5-2.5h5M6.2 5.5h11.6l2.7 8V19a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5v-5.5z',
  chevDown: 'M6.5 9.5 12 15l5.5-5.5',
  chevRight: 'M9.5 6.5 15 12l-5.5 5.5',
  arrowDown: 'M12 5v14M6.5 13.5 12 19l5.5-5.5',
  arrowRight: 'M5 12h14M13.5 6.5 19 12l-5.5 5.5',
  bell: 'M6.5 16.5V11a5.5 5.5 0 1 1 11 0v5.5l1.5 1.5h-14zM10 20.5h4',
  file: 'M7 3.5h7.5l4 4V20a.5.5 0 0 1-.5.5H7a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5zM14 3.5V8h4.5',
  alert: 'M12 4 3 19.5h18zM12 10v4.5M12 17.2v.1',
  compass: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM15.5 8.5l-2 5-5 2 2-5z',
  external: 'M14 4.5h5.5V10M19.5 4.5 11 13M18 13.5V19a.5.5 0 0 1-.5.5h-12A.5.5 0 0 1 5 19V7a.5.5 0 0 1 .5-.5H11',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M21.5 20a6.5 6.5 0 0 0-4-6',
  server: 'M4.5 4.5h15a.5.5 0 0 1 .5.5v5a.5.5 0 0 1-.5.5h-15A.5.5 0 0 1 4 10V5a.5.5 0 0 1 .5-.5zM4.5 13.5h15a.5.5 0 0 1 .5.5v5a.5.5 0 0 1-.5.5h-15A.5.5 0 0 1 4 19v-5a.5.5 0 0 1 .5-.5zM7.5 7.5h.01M7.5 16.5h.01',
  copy: 'M9.5 9h10a.5.5 0 0 1 .5.5v10a.5.5 0 0 1-.5.5h-10a.5.5 0 0 1-.5-.5v-10a.5.5 0 0 1 .5-.5zM5 15h-.5a.5.5 0 0 1-.5-.5v-10a.5.5 0 0 1 .5-.5h10a.5.5 0 0 1 .5.5V5',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  chart: 'M4 20h16M7 16.5v-5M12 16.5V6.5M17 16.5v-8',
  map: 'M9 4.5 3.5 6.5v13l5.5-2 6 2 5.5-2v-13l-5.5 2zM9 4.5v13M15 6.5v13',
  pulse: 'M3 12h4l2.5-6 5 12 2.5-6h4',
  minus: 'M6 12h12',
  plus: 'M12 6v12M6 12h12',
  table: 'M4.5 5h15a.5.5 0 0 1 .5.5v13a.5.5 0 0 1-.5.5h-15a.5.5 0 0 1-.5-.5v-13a.5.5 0 0 1 .5-.5zM4 10h16M4 14.5h16M10 5v14',
  flag: 'M5.5 21V4.5M5.5 4.5h11l-2 4 2 4h-11',
  sparkle: 'M12 4l1.6 4.8L18.5 10.5l-4.9 1.7L12 17l-1.6-4.8-4.9-1.7 4.9-1.7z',
};
function icon(name, cls = '') {
  return sv('svg', { viewBox: '0 0 24 24', class: `ico ${cls}`.trim(), 'aria-hidden': 'true', focusable: 'false' }, sv('path', { d: ICONS[name] ?? '' }));
}

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
/** Re-run `fn` only when `key` changed since the last call for `name`. */
function section(name, key, fn) {
  const k = JSON.stringify(key);
  if (S.keys[name] === k) return;
  S.keys[name] = k;
  fn();
}
const invalidate = (...names) => { for (const n of names) delete S.keys[n]; };

/** Replace a scroll container's children, keeping its scroll position (or pinning it to the bottom). */
function keepScroll(el, build, { bottom = false } = {}) {
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
  const top = el.scrollTop;
  build();
  el.scrollTop = bottom && atBottom ? el.scrollHeight : top;
}

// ==== formatting ===================================================================================

const pad2 = (n) => String(n).padStart(2, '0');
const toMs = (ts) => (typeof ts === 'number' ? ts : Date.parse(ts ?? ''));
const valid = (ts) => Number.isFinite(toMs(ts));
function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}:${pad2(mm)}:${pad2(ss)}` : `${mm}:${pad2(ss)}`;
}
function dur(min) {
  if (min === undefined || min === null || !Number.isFinite(min)) return '—';
  if (min < 1) return `${Math.max(0, Math.round(min * 60))}s`;
  const m = Math.round(min);
  if (m < 60) return `${m}m`;
  const hh = Math.floor(m / 60), r = m % 60;
  return r ? `${hh}h ${r}m` : `${hh}h`;
}
const durMs = (ms) => dur(ms / 60_000);
function ago(ts) {
  const d = Date.now() - toMs(ts);
  if (!Number.isFinite(d)) return '—';
  if (d < -5_000) return `in ${durMs(-d)}`;
  if (d < 10_000) return 'just now';
  if (d < 60_000) return `${Math.floor(d / 1000)}s ago`;
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  const days = Math.floor(d / 86_400_000);
  return days === 1 ? 'yesterday' : days < 7 ? `${days}d ago` : dateShort(ts);
}
const fmtDate = (ts, o) => (valid(ts) ? new Date(toMs(ts)).toLocaleString([], o) : '—');
const hm = (ts) => fmtDate(ts, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hms = (ts) => fmtDate(ts, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const dateShort = (ts) => fmtDate(ts, { month: 'short', day: 'numeric' });
const absTime = (ts) => fmtDate(ts, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const dayKey = (ts) => { const d = new Date(toMs(ts)); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
function whenShort(ts) {
  if (!valid(ts)) return '—';
  const today = dayKey(Date.now()), yest = dayKey(Date.now() - 86_400_000), k = dayKey(ts);
  return k === today ? `Today ${hm(ts)}` : k === yest ? `Yesterday ${hm(ts)}` : `${dateShort(ts)} ${hm(ts)}`;
}
const money = (x, d = 2) => (x === undefined || x === null || !Number.isFinite(x) ? '—' : `$${x >= 1000 ? Math.round(x).toLocaleString() : x.toFixed(x >= 100 ? 0 : d)}`);
const int = (n) => (n === undefined || n === null || !Number.isFinite(n) ? '—' : Math.round(n).toLocaleString());
function compact(n) {
  if (n === undefined || n === null || !Number.isFinite(n)) return '—';
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e4) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}k`;
  return Math.round(n).toLocaleString();
}
const pct = (x) => (x === undefined || x === null || !Number.isFinite(x) ? '—' : `${Math.round(x * 100)}%`);
const plural = (n, w, pl = `${w}s`) => `${int(n)} ${n === 1 ? w : pl}`;
const basename = (p) => String(p ?? '').split('/').pop() ?? '';
const shortHash = (x) => String(x ?? '').slice(0, 7);
function oneLine(t, n = 140) { const x = String(t ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; }
const firstLine = (t) => String(t ?? '').split('\n').find((l) => l.trim()) ?? '';
function modelLabel(id) {
  const m = String(id ?? '').match(/^claude-([a-z]+)-(\d+)-(\d+)/);
  if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}`;
  const g = String(id ?? '').match(/^gpt-([\d.]+)-([a-z]+)$/);
  return g ? `GPT-${g[1]} ${g[2][0].toUpperCase()}${g[2].slice(1)}` : String(id ?? '—');
}
const AGENT = { claude: 'Claude', codex: 'Codex' };
const agentOf = (x) => x?.provider ?? 'claude';
const agentChip = (x) => h('span', { class: `agent-chip agent-${agentOf(x)}`, title: x?.why ?? '' }, AGENT[agentOf(x)]);
const sum = (xs) => xs.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
function median(xs) { const a = xs.filter(Number.isFinite).sort((p, q) => p - q); if (!a.length) return null; const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }

/** <time> that the 1 s ticker keeps relative ("3m ago"), with the absolute time on hover. */
const timeAgo = (ts, cls = 'rel') => (valid(ts) ? h('time', { class: cls, datetime: new Date(toMs(ts)).toISOString(), title: absTime(ts), data: { rel: ts } }, ago(ts)) : h('span', { class: cls }, '—'));

// ==== light markdown, safe by construction (nodes only) ============================================

const INLINE = /(`+)([^`][\s\S]*?)\1|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|\[([^\]\n]+)\]\(([^)\s]+)\)|(?<![\w*])\*(?![\s*])([^*\n]+?)\*(?![\w*])|(?<![\w_])_(?![\s_])([^_\n]+?)_(?![\w_])|\b(https?:\/\/[^\s<>()"'`]+[^\s<>()"'`.,;:!?])/g;

/** Text with case-insensitive matches of `q` wrapped in <mark>. */
function marks(text, q) {
  const t = String(text ?? '');
  if (!q) return document.createTextNode(t);
  const frag = document.createDocumentFragment();
  const lo = t.toLowerCase(), ql = q.toLowerCase();
  let i = 0, j;
  while ((j = lo.indexOf(ql, i)) !== -1) {
    if (j > i) frag.append(t.slice(i, j));
    frag.append(h('mark', null, t.slice(j, j + ql.length)));
    i = j + ql.length;
  }
  if (i < t.length) frag.append(t.slice(i));
  return frag;
}
function link(href, label, q) {
  return /^https?:\/\//i.test(href)
    ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, marks(label, q))
    : h('span', { class: 'md-ref', title: href }, marks(label, q));
}
function inline(text, q, depth = 0) {
  const src = String(text ?? '');
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of src.matchAll(INLINE)) {
    if (m.index > last) frag.append(marks(src.slice(last, m.index), q));
    const inner = (t) => (depth < 2 ? inline(t, q, depth + 1) : marks(t, q));
    if (m[2] !== undefined) frag.append(h('code', null, marks(m[2].trim() ? m[2] : m[2], q)));
    else if (m[3] !== undefined || m[4] !== undefined) frag.append(h('strong', null, inner(m[3] ?? m[4])));
    else if (m[5] !== undefined) frag.append(link(m[6], m[5], q));
    else if (m[7] !== undefined || m[8] !== undefined) frag.append(h('em', null, inner(m[7] ?? m[8])));
    else if (m[9] !== undefined) frag.append(link(m[9], m[9], q));
    last = m.index + m[0].length;
  }
  if (last < src.length) frag.append(marks(src.slice(last), q));
  return frag;
}
const LIST_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;
const BLOCK_RE = /^(?:```|#{1,6}\s|>\s?|\||\s*(?:[-*+]|\d+[.)])\s+|\s*(?:-{3,}|\*{3,}|_{3,})\s*$)/;
function md(src, q = '', cls = '') {
  const root = h('div', { class: `md ${cls}`.trim() });
  const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if (/^```/.test(l)) {
      const buf = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      root.append(h('pre', { class: 'md-pre' }, h('code', null, marks(buf.join('\n'), q))));
    } else if ((m = l.match(/^(#{1,6})\s+(.*)$/))) {
      root.append(h('p', { class: `md-h md-h${Math.min(m[1].length, 3)}` }, inline(m[2], q))); i++;
    } else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(l)) {
      root.append(h('hr')); i++;
    } else if (/^>\s?/.test(l)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      root.append(h('blockquote', null, md(buf.join('\n'), q)));
    } else if (/^\|/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const body = rows.filter((r) => !/^\|[\s:|-]+$/.test(r.trim())).map(cells);
      if (!body.length) continue;
      const [head, ...rest] = body;
      root.append(h('div', { class: 'md-table' }, h('table', null,
        h('thead', null, h('tr', null, head.map((c) => h('th', null, inline(c, q))))),
        h('tbody', null, rest.map((r) => h('tr', null, r.map((c) => h('td', null, inline(c, q)))))))));
    } else if (LIST_RE.test(l)) {
      const list = h(/^\s*\d/.test(l) ? 'ol' : 'ul');
      while (i < lines.length && (LIST_RE.test(lines[i]) || (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && list.lastChild))) {
        const li = lines[i++];
        if (!LIST_RE.test(li)) { list.lastChild.append(' ', inline(li.trim(), q)); continue; }
        const text = li.replace(LIST_RE, '');
        const box = text.match(/^\[( |x|X)\]\s+(.*)$/);
        list.append(box
          ? h('li', { class: 'md-task' }, h('span', { class: `md-box${box[1] === ' ' ? '' : ' on'}`, 'aria-hidden': 'true' }), inline(box[2], q))
          : h('li', null, inline(text, q)));
      }
      root.append(list);
    } else {
      const buf = [];
      while (i < lines.length && lines[i].trim() && !(buf.length && BLOCK_RE.test(lines[i]))) buf.push(lines[i++].trim());
      root.append(h('p', null, inline(buf.join(' '), q)));
    }
  }
  return root;
}

// ==== API, event stream ============================================================================

async function api(path, body) {
  const opts = { method: body === undefined ? 'GET' : 'POST', headers: { 'x-dashboard-token': TOKEN }, cache: 'no-store' };
  if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(path, opts); } catch { throw new Error('the dashboard server is not reachable'); }
  let j = null;
  try { j = await res.json(); } catch { /* not JSON */ }
  if (res.status === 401) checkToken(401);
  if (!res.ok || (j && j.ok === false)) throw Object.assign(new Error(j?.error || `${res.status} ${res.statusText}`.trim()), { status: res.status });
  tokenWorks();
  return j;
}

let es = null, retries = 0, retryTimer = 0;
function connect() {
  clearTimeout(retryTimer);
  try { es?.close(); } catch { /* closed */ }
  if (!TOKEN_OK) return;
  setConn(S.snap ? 'reconnecting' : 'connecting');
  es = new EventSource(`/api/events?token=${encodeURIComponent(TOKEN)}`);
  es.addEventListener('open', () => { retries = 0; S.lastMsgAt = Date.now(); setConn('live'); tokenWorks(); });
  es.addEventListener('snapshot', (e) => {
    S.lastMsgAt = Date.now();
    if (S.conn !== 'live') setConn('live');
    try { applySnapshot(JSON.parse(e.data)); } catch (err) { console.error('bad snapshot', err); }
  });
  es.addEventListener('transcript', (e) => {
    S.lastMsgAt = Date.now();
    try { onTranscript(JSON.parse(e.data)); } catch (err) { console.error('bad transcript chunk', err); }
  });
  es.addEventListener('error', () => {
    try { es.close(); } catch { /* closed */ }
    const wait = Math.min(15_000, 1000 * 2 ** retries++);
    S.retryAt = Date.now() + wait;
    setConn('offline');
    retryTimer = setTimeout(connect, wait);
    if (retries >= 2) checkToken();
  });
}
/**
 * The server refuses this page's token (its control key changed, or this page predates the persistent cookie).
 * Reload once: the cookie that `npm run dashboard` refreshes when it opens the printed address brings the current
 * token. At most one reload per token (remembered in sessionStorage until that token works): a reload that brings
 * back the same refused token, or no token at all, shows the banner instead of reloading again. Without
 * sessionStorage nothing could stop a loop, so it never reloads by itself. The steering draft is in localStorage.
 */
const RELOAD_KEY = 'runner-dash:reloadedFor';
let tokenChecking = false;
async function checkToken(known = 0) {
  if (!TOKEN_OK || tokenChecking) return;
  tokenChecking = true;
  try {
    let status = known;
    if (!status) { try { status = (await fetch('/api/snapshot', { headers: { 'x-dashboard-token': TOKEN }, cache: 'no-store' })).status; } catch { return; } }
    if (status !== 401) return;
    clearTimeout(retryTimer);
    try { es?.close(); } catch { /* closed */ }
    let tried = true;
    try { tried = sessionStorage.getItem(RELOAD_KEY) === TOKEN; if (!tried) sessionStorage.setItem(RELOAD_KEY, TOKEN); } catch { tried = true; }
    if (!tried) { location.reload(); return; }
    setConn('offline');
    S.bannerMsg = 'The dashboard server no longer accepts this page\'s access token. Open the address printed by `npm run dashboard` (it opens it automatically when it starts), then reload.';
    renderBanner();
  } finally { tokenChecking = false; }
}
/** This page's token works again: a later refusal may reload once more. */
function tokenWorks() {
  try { if (sessionStorage.getItem(RELOAD_KEY) !== null) sessionStorage.removeItem(RELOAD_KEY); } catch { /* blocked */ }
}
function setConn(c) {
  if (S.conn === c) return;
  S.conn = c;
  renderConn();
  renderPill();
}
// A silent stream (no snapshot heartbeat for 45 s) is a dead stream.
setInterval(() => { if (S.conn === 'live' && Date.now() - S.lastMsgAt > 45_000) connect(); }, 5_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.conn === 'offline') connect(); });

async function refreshSnapshot() {
  try { applySnapshot(await api('/api/snapshot')); } catch (e) { if (!S.snap) { S.bannerMsg = `Can't load the runner state: ${e.message}`; renderBanner(); } }
}

function applySnapshot(snap) {
  if (!snap || typeof snap !== 'object') return;
  const prev = S.snap;
  S.snap = normalize(snap);
  S.bannerMsg = null;
  if (prev) detectEvents(prev, S.snap);
  syncLiveTranscript();
  renderAll();
}

/** Defaults for every optional part, so render code can stay plain. */
function normalize(x) {
  const r = x.runner ?? {};
  return {
    ...x,
    runner: {
      lockPid: null, alive: false, state: null, startedByDashboard: false, ...r, flags: { ...(r.flags ?? {}) },
      integrity: {
        rejectedSteer: Array.isArray(r.integrity?.rejectedSteer) ? r.integrity.rejectedSteer.filter((x) => x && typeof x === 'object') : [],
        configProblem: typeof r.integrity?.configProblem === 'string' && r.integrity.configProblem ? r.integrity.configProblem : null,
      },
    },
    config: x.config ?? { effective: {}, overrides: {}, defaults: {}, models: [], efforts: [] },
    sessions: Array.isArray(x.sessions) ? x.sessions : [],
    alerts: Array.isArray(x.alerts) ? x.alerts : [],
    log: Array.isArray(x.log) ? x.log : [],
    founder: Array.isArray(x.founder) ? x.founder : [],
    steer: Array.isArray(x.steer) ? x.steer : [],
    criteria: { attempts: {}, tickedSinceReview: [], missionsSinceReview: 0, reviewBase: null, threshold: 3, reviewEvery: 5, stuck: [], ...(x.criteria ?? {}) },
    roadmap: { active: null, gates: [], activeCriteria: [], ...(x.roadmap ?? {}) },
    status: { sizeKb: 0, updatedAt: null, nextAction: '', charter: '', sections: [], ...(x.status ?? {}) },
    git: { branch: '', head: '', headSubject: '', ahead: 0, behind: 0, dirty: [], recent: [], ...(x.git ?? {}) },
    server: { running: false, pid: null, players: null, playersAt: null, ...(x.server ?? {}) },
    stats: {
      ...(x.stats ?? {}), // all, outcomes and recent (the last 20 judged sessions) when the server sends them
      today: { sessions: 0, commits: 0, costUsd: 0, minutes: 0, ...(x.stats?.today ?? {}) },
      week: { sessions: 0, commits: 0, costUsd: 0, minutes: 0, okRate: null, ...(x.stats?.week ?? {}) },
      perDay: Array.isArray(x.stats?.perDay) ? x.stats.perDay : [],
    },
  };
}

// ==== derived runner state =========================================================================

/**
 * The session a pre-dashboard runner is running. The server's status.log parse already closes a session on
 * its end line, a usage limit, or a runner stop/error/restart, and marks it running only for the lock's pid.
 */
function legacySession(snap) {
  const x = snap?.sessions?.findLast((y) => y.outcome === 'running' && y.source === 'log'); // it writes no records
  return x ? { n: x.n, startedAt: x.startedAt, kind: x.kind?.length ? x.kind : ['mission'], head: x.headBefore } : null;
}
/** A pre-dashboard runner waiting out a usage limit: its last session-related log line is the limit's wait. */
function legacyBackoff(log) {
  for (let i = log.length - 1; i >= 0; i--) {
    const m = String(log[i]).match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d)\s+(.*)$/);
    if (!m) continue;
    const w = m[3].match(/^session(?: \d+)? hit a usage limit after \d+ min: waiting (\d+) min/);
    if (w) {
      const until = new Date(`${m[1]}T${m[2]}`).getTime() + Number(w[1]) * 60_000;
      return until > Date.now() - 60_000 ? { until: new Date(until).toISOString() } : null;
    }
    if (/^(session \d+ (start|end)|runner (started|stopped|error)|stop requested|paused|done:)/.test(m[3])) return null;
  }
  return null;
}

/** Everything the controls and the status pill need, in one place. */
function ctx(snap = S.snap) {
  const r = snap?.runner ?? { flags: {} };
  // state.json is this runner's only if it carries the lock's pid: a runner killed without its exit hook leaves
  // a stale one behind (runner.ts status() checks the same).
  const st = r.alive && r.state && r.state.pid === r.lockPid ? r.state : null;
  const f = r.flags ?? {};
  const blockedItem = snap?.founder?.find((i) => i.kind === 'blocked') ?? null;
  const phase = !r.alive ? 'stopped' : st ? st.phase : 'legacy';
  const legacy = phase === 'legacy' ? legacySession(snap) : null;
  const legacyWait = phase === 'legacy' && !legacy ? legacyBackoff(snap?.log ?? []) : null;
  const s = phase === 'session' ? st.session ?? null : null;
  const pausedBlocked = phase === 'paused' && /block/i.test(st?.detail ?? '');
  const stoppedBlocked = phase === 'stopped' && (Boolean(blockedItem) || /block/i.test(r.state?.exitReason ?? ''));
  const stuckCount = (snap?.criteria?.stuck ?? []).length;
  const attemptsCount = Object.keys(snap?.criteria?.attempts ?? {}).length;
  return {
    alive: Boolean(r.alive), modern: Boolean(st), st, f, phase, s, legacy, legacyWait,
    inSession: phase === 'session' || Boolean(legacy),
    blocked: pausedBlocked || stoppedBlocked, blockedItem,
    stuckCount, attemptsCount,
    steerable: Boolean(s?.liveSteerable),
    stale: Boolean(st && valid(st.updatedAt) && Date.now() - toMs(st.updatedAt) > 90_000),
  };
}

/** The status pill: label, tone and an optional live timer. */
function runnerStatus(snap = S.snap, conn = S.conn) {
  if (!snap) return TOKEN_OK ? { key: 'connecting', tone: 'muted', label: 'Connecting…' } : { key: 'no-access', tone: 'muted', label: 'No access', sub: 'This page has no dashboard access token' };
  if (conn === 'offline' || conn === 'reconnecting') return { key: 'offline', tone: 'muted', label: 'Offline', sub: 'The event stream dropped; reconnecting' };
  const c = ctx(snap);
  if (c.phase === 'stopped') {
    if (c.blocked) return { key: 'blocked', tone: 'bad', label: 'Blocked', sub: c.blockedItem?.text ?? snap.runner.state?.exitReason ?? '' };
    return { key: 'stopped', tone: 'muted', label: 'Stopped', sub: snap.runner.state?.exitReason ?? 'The runner is not running' };
  }
  if (c.phase === 'legacy') {
    return c.legacy
      ? { key: 'running', tone: 'accent', pulse: true, label: `Running · session ${c.legacy.n}`, since: c.legacy.startedAt, sub: 'A runner that predates the dashboard' }
      : c.legacyWait
        ? { key: 'backoff', tone: 'warn', label: `Backing off until ${hm(c.legacyWait.until)}`, until: c.legacyWait.until, sub: 'Usage limit. A runner that predates the dashboard' }
        : { key: 'running', tone: 'accent', label: 'Running', sub: 'A runner that predates the dashboard' };
  }
  const st = c.st;
  let out;
  switch (c.phase) {
    case 'session':
      out = c.f.stop ? { key: 'stopping', tone: 'warn', label: 'Stopping after this session', since: c.s?.startedAt }
        : c.f.pause ? { key: 'pausing', tone: 'warn', label: 'Pausing after this session', since: c.s?.startedAt }
          : { key: 'running', tone: 'accent', pulse: true, label: `Running · session ${c.s?.n ?? ''}`.trim(), since: c.s?.startedAt };
      break;
    case 'paused': out = c.blocked ? { key: 'blocked', tone: 'bad', label: 'Blocked', sub: st.detail } : { key: 'paused', tone: 'warn', label: 'Paused', sub: st.detail }; break;
    case 'backoff': out = { key: 'backoff', tone: 'warn', label: `${/^usage limit/.test(st.detail ?? '') ? 'Backing off' : 'Waiting'} until ${hm(st.backoffUntil)}`, until: st.backoffUntil, sub: st.detail }; break;
    case 'starting': out = { key: 'starting', tone: 'accent', label: 'Starting', sub: st.detail }; break;
    case 'repairing': out = { key: 'repairing', tone: 'warn', pulse: true, label: 'Repairing itself', since: st.phaseSince, sub: st.detail }; break;
    case 'between': out = c.f.stop ? { key: 'stopping', tone: 'warn', label: 'Stopping', sub: st.detail } : c.f.pause ? { key: 'pausing', tone: 'warn', label: 'Pausing', sub: st.detail } : { key: 'between', tone: 'accent', label: 'Between sessions', sub: st.detail }; break;
    case 'exited': out = { key: 'stopping', tone: 'muted', label: 'Exiting', sub: st.exitReason ?? st.detail }; break;
    default: out = { key: 'running', tone: 'accent', label: 'Running', sub: st.detail };
  }
  if (c.stale) { out.tone = 'warn'; out.sub = `No heartbeat for ${durMs(Date.now() - toMs(st.updatedAt))}. ${out.sub ?? ''}`.trim(); }
  return out;
}

function sessionN(id) {
  const live = S.snap?.runner?.state?.session;
  if (live && live.id === id) return live.n;
  return S.snap?.sessions.find((x) => x.id === id)?.n ?? null;
}
const sessionName = (id) => { const n = sessionN(id); return n ? `session ${n}` : valid(id) ? `the session of ${whenShort(id)}` : 'a session'; };

const OUTCOME = {
  ok: { label: 'OK', tone: 'ok', mark: 'good' },
  'no-progress': { label: 'No progress', tone: 'warn', mark: 'warning' },
  'usage-limit': { label: 'Usage limit', tone: 'muted', mark: 'neutral' },
  aborted: { label: 'Aborted', tone: 'warn', mark: 'neutral' },
  failed: { label: 'Failed', tone: 'bad', mark: 'critical' },
  hung: { label: 'Hung', tone: 'bad', mark: 'critical' },
  'timed-out': { label: 'Timed out', tone: 'bad', mark: 'critical' },
  running: { label: 'Running', tone: 'accent', mark: 'running' },
  unknown: { label: 'Unknown', tone: 'muted', mark: 'neutral' },
};
const outcomeOf = (x) => OUTCOME[x?.outcome] ?? OUTCOME.unknown;
const finishedSessions = () => (S.snap?.sessions ?? []).filter((x) => x.outcome !== 'running');
/**
 * Sessions as a render key: the running one only by identity. Its duration, turns, tokens and tool counts
 * change on every snapshot; views show them in place (tickers, live cells) instead of rebuilding.
 */
const sessionsKey = (list) => list.map((x) => (x.outcome === 'running' ? ['running', x.id, x.n, x.kind, x.startedAt, x.transcriptFile] : x));
const liveSessionView = (id) => S.snap?.sessions.find((x) => x.id === id && x.outcome === 'running') ?? null;

function kindTone(k) {
  const t = String(k).toLowerCase();
  if (t.startsWith('review')) return 'info';
  if (t.includes('recovery') || t.includes('stuck')) return 'warn';
  if (t.includes('steer') || t.includes('founder')) return 'accent';
  if (t === 'mission') return 'neutral';
  return 'muted';
}

// ==== small components =============================================================================

const badge = (text, tone = 'muted', ico) => h('span', { class: `badge tone-${tone}` }, ico ? icon(ico) : h('span', { class: 'bdot', 'aria-hidden': 'true' }), h('span', null, text));
const outcomeBadge = (x) => { const o = outcomeOf(x); return badge(o.label, o.tone); };
const kindBadges = (kinds, skipMission = false) => (kinds ?? []).filter((k) => !(skipMission && k === 'mission')).map((k) => badge(k, kindTone(k)));
function meter(v, max, tone = 'accent', label = '') {
  const p = max > 0 ? Math.max(0, Math.min(1, v / max)) : 0;
  return h('div', { class: `meter tone-${tone}`, role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': Math.round(v), 'aria-label': label || undefined },
    h('span', { class: 'meter-fill', style: { '--p': p.toFixed(4) } }));
}
function ring(v, max, tone = 'accent', size = 64) {
  const r = (size - 8) / 2, c = 2 * Math.PI * r, p = max > 0 ? Math.max(0, Math.min(1, v / max)) : 0;
  return sv('svg', { class: `ring tone-${tone}`, viewBox: `0 0 ${size} ${size}`, width: size, height: size, 'aria-hidden': 'true' },
    sv('circle', { class: 'ring-track', cx: size / 2, cy: size / 2, r }),
    p > 0 ? sv('circle', { class: 'ring-fill', cx: size / 2, cy: size / 2, r, 'stroke-dasharray': `${(c * p).toFixed(2)} ${c.toFixed(2)}`, transform: `rotate(-90 ${size / 2} ${size / 2})` }) : null);
}
const empty = (title, text, ico = 'sparkle', ...extra) => h('div', { class: 'empty' }, h('span', { class: 'empty-ico' }, icon(ico)), h('p', { class: 'empty-title' }, title), text ? h('p', { class: 'empty-text' }, text) : null, ...extra);
function btn(label, { icon: ic, tone = '', size = '', onClick, title, disabled, busy, id, kbd } = {}) {
  return h('button', {
    type: 'button', id, class: ['btn', tone, size, busy && 'busy'], title, disabled: disabled || busy, 'aria-busy': busy ? 'true' : undefined,
    on: onClick ? { click: onClick } : undefined,
  }, busy ? h('span', { class: 'spin', 'aria-hidden': 'true' }) : ic ? icon(ic) : null, label ? h('span', null, label) : null, kbd ? h('kbd', { class: 'kbd-inline' }, kbd) : null);
}
/** Give a control a stable focus key, so put() keeps keyboard focus on it across a rebuild. */
const fk = (el, key) => { el.setAttribute('data-fk', key); return el; };
const iconBtn = (ic, label, onClick, extra = {}) => h('button', { type: 'button', class: ['btn', 'icon', 'ghost', extra.cls], 'aria-label': label, title: label, on: { click: onClick }, ...extra.attrs }, icon(ic));
function cardHead(title, ...right) { return h('header', { class: 'card-h' }, h('h2', { class: 'label' }, title), right.length ? h('div', { class: 'card-h-right' }, right) : null); }
function seg(options, current, onPick, label) {
  return h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label },
    options.map(([v, text]) => h('button', {
      type: 'button', role: 'radio', class: 'seg-btn', 'aria-checked': String(v === current), 'data-fk': `seg:${label}:${v}`,
      on: { click: () => onPick(v), keydown: (e) => segKeys(e, onPick, options, v, label) },
    }, text)));
}
function segKeys(e, onPick, options, v, label) {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();
  const i = options.findIndex(([x]) => x === v), j = (i + (e.key === 'ArrowRight' ? 1 : -1) + options.length) % options.length;
  onPick(options[j][0]);
  // onPick may have rebuilt the seg: focus the picked option in the new one.
  requestAnimationFrame(() => ((label && document.querySelector(`[data-fk="${CSS.escape(`seg:${label}:${options[j][0]}`)}"]`)) || e.target.parentElement?.children[j])?.focus());
}
const kv = (k, v, cls = '') => h('div', { class: `kv ${cls}`.trim() }, h('dt', null, k), h('dd', null, v));
async function copy(text, what = 'Copied') {
  try { await navigator.clipboard.writeText(String(text)); toast(what, 'ok'); } catch { toast('The browser blocked clipboard access', 'err'); }
}

// ==== toasts, dialogs, notifications ===============================================================

const toastsEl = $('#toasts');
function toast(text, kind = 'ok', ms = kind === 'err' ? 7000 : 4200) {
  const el = h('div', { class: `toast toast-${kind}`, role: kind === 'err' ? 'alert' : undefined },
    icon(kind === 'err' ? 'alert' : kind === 'info' ? 'bell' : 'check'), h('span', { class: 'toast-text' }, text),
    h('button', { type: 'button', class: 'toast-x', 'aria-label': 'Dismiss', on: { click: () => dismiss() } }, icon('x')));
  const dismiss = () => { el.classList.add('out'); setTimeout(() => { el.remove(); if (!toastsEl.children.length) hideToasts(); }, 180); };
  toastsEl.append(el);
  while (toastsEl.children.length > 4) toastsEl.firstElementChild.remove();
  // A popover sits in the top layer, so toasts stay visible above an open dialog or drawer.
  try { if (toastsEl.matches(':popover-open')) toastsEl.hidePopover(); toastsEl.showPopover?.(); } catch { /* no popover support */ }
  setTimeout(dismiss, ms);
}
function hideToasts() { try { toastsEl.hidePopover?.(); } catch { /* closed */ } }

const dlg = $('#dlg');
/** A styled confirm dialog; resolves to the confirm value (true, or what `read` returns) or null. */
function confirmDialog({ title, body, confirm = 'Confirm', tone = 'primary', content, read, icon: ic = tone === 'danger' ? 'alert' : 'sparkle' }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; dlg.close(); resolve(v); };
    const ok = btn(confirm, { tone, onClick: () => finish(read ? read() : true) });
    const cancel = btn('Cancel', { tone: 'ghost', onClick: () => finish(null) });
    put(dlg, h('form', { class: 'dlg-box', method: 'dialog', on: { submit: (e) => { e.preventDefault(); finish(read ? read() : true); } } },
      h('div', { class: `dlg-ico tone-${tone === 'danger' ? 'bad' : 'accent'}` }, icon(ic)),
      h('h2', { id: 'dlg-title', class: 'dlg-title' }, title),
      body ? (typeof body === 'string' ? md(body, '', 'dlg-body') : h('div', { class: 'dlg-body' }, body)) : null,
      content ?? null,
      h('div', { class: 'dlg-foot' }, cancel, ok)));
    dlg.onclose = () => finish(null);
    dlg.showModal();
    (tone === 'danger' ? cancel : dlg.querySelector('input, textarea, select') ?? ok).focus();
  });
}
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

function notify(title, body) {
  if (!S.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
  if (!document.hidden && document.hasFocus()) return; // the toast already said it
  try { new Notification(title, { body, icon: '/favicon.svg', tag: `${title}:${body}`.slice(0, 120) }); } catch { /* blocked */ }
}
async function setNotify(on) {
  if (on && 'Notification' in window && Notification.permission !== 'granted') {
    const p = await Notification.requestPermission().catch(() => 'denied');
    if (p !== 'granted') { toast('Notifications are blocked for this page in the browser settings', 'err'); on = false; }
  }
  if (on && !('Notification' in window)) { toast('This browser has no notifications', 'err'); on = false; }
  S.notify = on; store.set('notify', on);
  invalidate('prefs'); renderAll();
  if (on) toast('Browser notifications on: new founder items, finished sessions, pause, block and stop', 'ok');
}

const FOUNDER_TITLE = { playtest: 'Playtest ready', decision: 'Decision needed', blocked: 'Runner blocked' };
function detectEvents(prev, next) {
  const ev = [];
  const had = new Set(prev.founder.map((i) => i.kind + i.text));
  for (const it of next.founder) if (!had.has(it.kind + it.text)) ev.push([FOUNDER_TITLE[it.kind] ?? 'Founder item', oneLine(it.text, 200), it.kind === 'blocked' ? 'err' : 'info']);
  const done = new Set(prev.sessions.filter((x) => x.outcome !== 'running').map((x) => x.id));
  for (const x of next.sessions) {
    if (['running', 'unknown'].includes(x.outcome) || done.has(x.id) || !prev.sessions.length) continue;
    const o = outcomeOf(x);
    ev.push([x.n ? `Session ${x.n} finished` : 'Session finished', [o.label, dur(x.durationMin), plural(x.commits ?? 0, 'commit'), x.costUsd !== undefined ? `${money(x.costUsd)} API-equivalent` : null].filter(Boolean).join(' · '), o.tone === 'bad' ? 'err' : 'info']);
  }
  const a = runnerStatus(prev, 'live').key, nb = runnerStatus(next, 'live'), b = nb.key;
  if (a !== b) {
    if (b === 'paused') ev.push(['Runner paused', next.runner.state?.detail ?? 'Holding at the session boundary', 'info']);
    if (b === 'blocked') ev.push(['Runner blocked', oneLine(next.runner.state?.detail ?? ctx(next).blockedItem?.text ?? '', 200), 'err']);
    if (b === 'stopped' && prev.runner.alive) ev.push(['Runner stopped', next.runner.state?.exitReason ?? 'The runner exited', 'info']);
    if (b === 'backoff') ev.push([/^usage limit/.test(nb.sub ?? '') ? 'Usage limit' : 'Waiting', `Next session at ${hm(nb.until)}`, 'info']);
  }
  // Newly ignored control files (a forged steering line or config edit since the last snapshot).
  const lineKey = (x) => `${x.file}\n${x.line}`;
  const gi = integrityOf(prev), ni = integrityOf(next), seenLines = new Set(gi.rejectedSteer.map(lineKey));
  const newLines = ni.rejectedSteer.filter((x) => !seenLines.has(lineKey(x))).length;
  const newConfig = ni.configProblem && ni.configProblem !== gi.configProblem;
  if (newLines || newConfig) ev.push(['Control files ignored', `${[newLines ? plural(newLines, 'steering-log line') : null, newConfig ? 'the runner config' : null].filter(Boolean).join(' and ')} not written by the dashboard or the runner CLI. Details on the Live tab.`, 'info']);
  for (const [title, body, kind] of ev) { toast(`${title}${body ? `: ${body}` : ''}`, kind); notify(title, body); }
}

// ==== controls =====================================================================================

const CONTROLS = [
  { id: 'start', label: 'Start', long: 'Start the runner', icon: 'play', tone: 'primary', group: 'flow', title: 'Start unattended sessions, back to back', avail: (c) => !c.alive },
  { id: 'resume', label: (c) => (c.blocked ? 'Resume anyway' : c.phase === 'paused' ? 'Resume' : 'Cancel pause'), long: 'Resume the runner (or cancel the pause request)', icon: 'play', tone: 'primary', group: 'flow', title: 'Remove the pause; the next session starts', avail: (c) => c.alive && c.modern && (c.f.pause || c.phase === 'paused') },
  { id: 'pause', label: 'Pause after this session', long: 'Pause after this session', icon: 'pause', group: 'flow', title: 'Hold at the next session boundary until you resume', avail: (c) => c.alive && c.modern && !c.f.pause && c.phase !== 'paused' },
  { id: 'stop', label: 'Stop after this session', long: 'Stop after this session', icon: 'stop', group: 'flow', title: 'The runner exits at the next session boundary', avail: (c) => c.alive && !c.f.stop },
  { id: 'cancel-stop', label: 'Cancel stop', long: 'Cancel the stop request', icon: 'x', group: 'flow', avail: (c) => c.f.stop },
  { id: 'wake', label: 'Retry now', long: 'Retry now (end the backoff)', icon: 'refresh', group: 'flow', title: 'Start a session now: ends a usage-limit backoff, or overrides quiet hours or a daily cap once', avail: (c) => c.alive && c.modern && c.phase === 'backoff' && !c.f.wake },
  { id: 'wrap-up', label: 'Wrap up now', long: 'Wrap up the session now', icon: 'bolt', group: 'session', title: 'Tell the session to finish its unit at a clean boundary, push and end', avail: (c) => c.phase === 'session' && c.steerable && !c.s?.wrapUpSent && !c.f['wrap-up'] },
  { id: 'abort', label: 'Abort session', long: 'Abort the current session', icon: 'ban', tone: 'danger', group: 'session', title: 'Kill the current session now; the runner carries on', avail: (c) => c.phase === 'session' && !c.f.abort },
  { id: 'codex-next', label: 'Ask Codex next', long: 'Run the next session on Codex', icon: 'eye', group: 'next', title: 'The next session runs on Codex (within its budget): it acts on your pending steering, or independently assesses the current work', avail: (c) => (c.modern || !c.alive) && !c.f['codex-next'] && S.snap?.config?.effective?.codexEnabled !== false },
  { id: 'review-next', label: 'Force a review next', long: 'Force a review next', icon: 'eye', group: 'next', title: 'Make the next session an independent review', avail: (c) => (c.modern || !c.alive) && !c.f['review-next'] },
  { id: 'forget-stuck', label: 'Clear stuck counters', long: 'Clear the stuck-criteria counters', icon: 'eraser', group: 'next', title: 'Forget the attempt counts at the next boundary', avail: (c) => (c.modern || !c.alive) && c.attemptsCount > 0 && !c.f['forget-stuck'] },
  { id: 'kill', label: 'Kill runner', long: 'Kill the runner', icon: 'power', tone: 'danger', group: 'danger', title: 'Stop the runner and its session immediately', avail: (c) => c.alive },
  { id: 'playtest', label: 'Start playtest', long: 'Start a playtest (restart the server, latest code)', icon: 'server', tone: 'primary', group: 'playtest', title: 'Restart the test server with the latest pushed code, start the AI player, and meet it in the open survival world', avail: () => !S.snap?.playtest?.running },
];
const labelOf = (ctl, c) => (typeof ctl.label === 'function' ? ctl.label(c) : ctl.label);

const CONTROL_DONE = {
  start: 'Runner starting', pause: 'Pause requested: it takes effect after this session', resume: 'Resumed',
  stop: 'Stop requested: the runner exits after this session', 'cancel-stop': 'Stop cancelled', 'wrap-up': 'Wrap-up sent to the session',
  abort: 'Session aborted: the runner carries on and the next session recovers', kill: 'Runner killed', 'review-next': 'The next session will be an independent review',
  wake: 'Retrying now', 'forget-stuck': 'Stuck counters clear at the next boundary', 'codex-next': 'The next session runs on Codex (if it has budget)',
};

async function runControl(ctl) {
  const c = ctx();
  if (ctl.id === 'start') return openStartDialog();
  if (ctl.id === 'playtest') return openPlaytestDialog();
  if (ctl.id === 'abort') {
    const n = c.s?.n;
    const ok = await confirmDialog({
      title: `Abort session ${n ?? ''}?`.replace(' ?', '?'), tone: 'danger', confirm: 'Abort session', icon: 'ban',
      body: 'The session is killed **now**, mid-step. The runner carries on: the next session starts with a recovery step that finishes or parks the interrupted work (commit, wip branch, or a STATUS note).',
    });
    if (!ok) return;
  }
  if (ctl.id === 'kill') {
    const ok = await confirmDialog({
      title: 'Kill the runner?', tone: 'danger', confirm: 'Kill runner', icon: 'power',
      body: `The runner gets SIGTERM: it kills ${c.inSession ? 'the running session' : 'any session'} and exits, and nothing else starts until you press **Start**. Uncommitted work stays in the checkout; the next run recovers it from git and STATUS ("Recovering interrupted work").\n\nTo finish cleanly instead, use **Stop after this session** or **Wrap up now**.`,
    });
    if (!ok) return;
  }
  return control(ctl.id);
}

async function control(action, extra = {}) {
  S.busy.add(action); renderDock();
  try {
    const res = await api('/api/control', { action, ...extra });
    toast(typeof res?.message === 'string' && res.message ? res.message : CONTROL_DONE[action] ?? 'Done', 'ok');
    await refreshSnapshot();
  } catch (e) {
    toast(`${action}: ${e.message}`, 'err');
  } finally {
    S.busy.delete(action); invalidate('dock'); renderDock();
  }
}

async function openStartDialog() {
  const cfg = S.snap?.config?.effective ?? {};
  const input = h('input', { type: 'number', min: 0, max: MISSIONS_MAX, step: 1, value: '0', id: 'start-missions', class: 'num-input', inputmode: 'numeric' });
  const content = h('div', { class: 'dlg-fields' },
    h('label', { class: 'field', for: 'start-missions' },
      h('span', { class: 'field-l' }, 'Missions'),
      h('span', { class: 'field-hint' }, '0 runs until you stop it'),
      stepper(input, 0, MISSIONS_MAX)),
    h('dl', { class: 'kvs' },
      kv('Model', `${modelLabel(cfg.model)} · ${cfg.effort ?? '—'} effort`),
      kv('Caps', `${dur(cfg.sessionTimeoutMin)} per session, hung after ${dur(cfg.idleTimeoutMin)} silent`),
      kv('Reviews', cfg.reviewEvery ? `every ${cfg.reviewEvery} mission sessions` : 'off')));
  const missions = await confirmDialog({
    title: 'Start the runner', confirm: 'Start runner', icon: 'play', content,
    body: 'Runs unattended Claude Code sessions back to back on your own CLI login (subscription, never an API key), one bounded mission each. Change the model and caps in **Settings**.',
    read: () => Math.max(0, Math.min(MISSIONS_MAX, Math.round(Number(input.value) || 0))),
  });
  if (missions === null) return;
  return control('start', missions ? { missions } : {});
}

const PLAYER_KEY = 'runner-dash:playtestPlayer';
async function openPlaytestDialog() {
  const input = h('input', { type: 'text', id: 'playtest-player', class: 'text-input', value: localStorage.getItem(PLAYER_KEY) || 'umairforce', maxlength: 16, autocomplete: 'off', spellcheck: 'false' });
  const c = ctx();
  const content = h('div', { class: 'dlg-fields' },
    h('label', { class: 'field', for: 'playtest-player' }, h('span', { class: 'field-l' }, 'Your Minecraft name'), h('span', { class: 'field-hint' }, 'You and the AI player meet here'), input));
  const player = await confirmDialog({
    title: 'Start a playtest', confirm: 'Start playtest', icon: 'server', content,
    body: `Restarts the test server (**everyone is disconnected**), runs the AI player on the **latest pushed code** (origin/main), and once you join \`localhost\` (Minecraft 1.21.11) puts you both in survival at the same fresh spot of the open world, with your spawn set there.${c.phase === 'session' ? '\n\nThe runner keeps working; its tests that need the server wait while you are online.' : ''}`,
    read: () => input.value.trim(),
  });
  if (player === null) return;
  if (!/^[A-Za-z0-9_]{3,16}$/.test(player)) return toast('That is not a Minecraft name (3-16 letters, digits or _)', 'err');
  localStorage.setItem(PLAYER_KEY, player);
  S.busy.add('playtest'); renderDock();
  try { toast((await api('/api/playtest', { player }))?.message ?? 'Playtest starting', 'ok'); await refreshSnapshot(); }
  catch (e) { toast(`Playtest: ${e.message}`, 'err'); }
  finally { S.busy.delete('playtest'); invalidate('dock'); renderDock(); }
}

/** The playtest's progress as a dock chip: what it is doing, or where you meet, or why it failed. */
function playtestChip(pt) {
  if (!pt) return null;
  const age = Date.now() - Date.parse(pt.updatedAt || pt.startedAt);
  if (pt.step === 'done' && age > 30 * 60_000) return null;
  if (pt.step === 'failed' && age > 10 * 60_000) return null;
  const cur = pt.steps?.find((s) => s.id === pt.step);
  const n = (pt.steps?.findIndex((s) => s.id === pt.step) ?? -1) + 1;
  if (pt.step === 'done') {
    const at = pt.location ? ` at ${pt.location.x} ${pt.location.y} ${pt.location.z}` : '';
    return badge(`Playtest ready${at} · ${pt.bot} on ${pt.commit ?? 'latest'}${pt.botAlive ? '' : ' (AI player has exited)'}`, pt.botAlive ? 'ok' : 'warn');
  }
  if (pt.step === 'failed') return badge(`Playtest failed: ${oneLine(pt.error, 120)}`, 'bad');
  if (!pt.running) return badge('Playtest stopped before it finished', 'warn');
  const text = pt.step === 'join' ? `Playtest: join localhost now as ${pt.player} (Minecraft 1.21.11)` : `Playtest ${n}/${pt.steps.length}: ${cur?.label ?? pt.step}${cur?.detail ? ` · ${oneLine(cur.detail, 60)}` : ''}`;
  return badge(text, pt.step === 'join' ? 'accent' : 'info');
}

/** A number input with − and + buttons. */
function stepper(input, lo, hi, onChange) {
  const bump = (d) => { const v = Math.max(lo, Math.min(hi, Math.round((Number(input.value) || 0) + d))); input.value = String(v); onChange?.(v); };
  input.addEventListener('input', () => { if (input.value !== '') onChange?.(Number(input.value)); });
  input.addEventListener('change', () => bump(0)); // clamp and round what was typed
  return h('span', { class: 'stepper' },
    h('button', { type: 'button', class: 'step', 'aria-label': 'Decrease', tabindex: -1, on: { click: () => bump(-1) } }, icon('minus')),
    input,
    h('button', { type: 'button', class: 'step', 'aria-label': 'Increase', tabindex: -1, on: { click: () => bump(1) } }, icon('plus')));
}

// ==== top bar, tabs, banner ========================================================================

function renderTop() {
  renderPill(); renderConn();
  const g = S.snap?.git;
  const chip = $('#head-chip');
  section('head', [g?.head, g?.headSubject, g?.branch], () => {
    if (!g?.head) { chip.hidden = true; return; }
    chip.hidden = false;
    put(chip, icon('commit'), h('span', null, shortHash(g.head)));
    chip.title = `${g.branch ? `${g.branch} · ` : ''}HEAD ${shortHash(g.head)}: ${g.headSubject ?? ''} (click to copy)`;
  });
}
function renderPill() {
  const st = runnerStatus();
  section('pill', st, () => {
    // Updated in place: the label is the live region (index.html), the 1 s ticker rewrites only the time beside it.
    const pill = $('#status-pill'), label = $('.pill-label', pill), time = $('.pill-time', pill);
    pill.className = `pill tone-${st.tone}${st.pulse ? ' pulse' : ''}`;
    pill.title = st.sub ?? '';
    if (label.textContent !== st.label) label.textContent = st.label;
    delete time.dataset.since; delete time.dataset.until;
    if (st.since) { time.dataset.since = st.since; time.textContent = clock(Date.now() - toMs(st.since)); }
    else if (st.until) { time.dataset.until = st.until; time.textContent = clock(toMs(st.until) - Date.now()); }
    else time.textContent = '';
    time.hidden = !st.since && !st.until;
    document.title = `${st.label} · Runner · GMI`;
  });
}
function renderConn() {
  const el = $('#conn');
  const label = { connecting: 'Connecting', live: 'Live', reconnecting: 'Reconnecting', offline: 'Offline' }[S.conn];
  el.className = `conn conn-${S.conn}`;
  $('.conn-label', el).textContent = label;
  el.title = S.conn === 'live' ? `Event stream connected · last update ${ago(S.lastMsgAt)}` : S.conn === 'offline' ? `Event stream lost · retrying ${S.retryAt > Date.now() ? `in ${durMs(S.retryAt - Date.now())}` : 'now'}` : 'Connecting to the event stream';
}
function renderBanner(msg = S.bannerMsg) {
  const el = $('#banner');
  let text = msg;
  if (!text && !TOKEN_OK) text = 'This page has no dashboard access token, so it can\'t talk to the runner. Open the address printed by `npm run dashboard` (it opens it automatically when it starts); after that, this address works on its own.';
  if (!text && S.conn === 'offline' && S.snap) text = `Lost the connection to the dashboard server. Showing the last known state from ${ago(S.lastMsgAt)}; reconnecting automatically.`;
  el.hidden = !text;
  // The text is rendered with the inline renderer (nodes only), so `npm run dashboard` shows as code.
  if (text) put(el, icon('alert'), h('span', null, inline(text)), msg && /reload/i.test(msg) ? btn('Reload', { size: 'sm', tone: 'ghost', icon: 'refresh', onClick: () => location.reload() })
    : S.conn === 'offline' && TOKEN_OK ? btn('Reconnect now', { size: 'sm', tone: 'ghost', onClick: connect }) : null);
  document.body.classList.toggle('is-offline', S.conn === 'offline' && Boolean(S.snap));
}
function renderTabBadges() {
  const snap = S.snap; if (!snap) return;
  const set = (tab, n, tone) => {
    const b = $(`#tab-${tab} .tab-badge`);
    b.hidden = !n; b.textContent = n ? String(n) : '';
    b.className = `tab-badge tone-${tone}`;
  };
  set('live', snap.founder.length, snap.founder.some((i) => i.kind === 'blocked') ? 'bad' : 'warn');
  set('roadmap', snap.criteria.stuck.length, 'warn');
  set('system', snap.git.dirty.length, 'muted');
}

function setTab(tab, focus = false) {
  if (!TABS.includes(tab)) return;
  if (tab !== S.tab) window.scrollTo({ top: 0 });
  S.tab = tab; store.set('tab', tab);
  for (const t of TABS) {
    const b = $(`#tab-${t}`), p = $(`#panel-${t}`);
    b.setAttribute('aria-selected', String(t === tab)); b.tabIndex = t === tab ? 0 : -1;
    p.hidden = t !== tab;
  }
  if (focus) $(`#tab-${tab}`).focus();
  hideTip();
  renderAll();
  if (tab === 'live' && liveTl.follow) liveTl.toBottom(); // it could not scroll while hidden
}

// ==== control dock =================================================================================

const FLAG_CHIP = {
  stop: ['warn', 'Stop requested: exits after this session'],
  pause: ['warn', 'Pause requested: takes effect after this session'],
  abort: ['bad', 'Abort requested'],
  'wrap-up': ['info', 'Wrap-up requested'],
  'review-next': ['info', 'Review queued: the next session is an independent review'],
  wake: ['info', 'Retry requested'],
  'forget-stuck': ['info', 'Stuck counters clear at the next boundary'],
};

function renderDock() {
  const snap = S.snap;
  const dock = $('#dock');
  if (!snap) { dock.hidden = true; return; }
  dock.hidden = false;
  const c = ctx();
  const st = c.st;
  const integ = integrityOf(snap);
  section('dock', [c.alive, c.phase, c.f, c.s?.wrapUpSent, c.steerable, c.attemptsCount, [...S.busy], c.blocked, st?.detail, st?.missionsLimit, st?.sessionsDone, st?.failures, st?.config?.maxFailures, Boolean(c.legacy), snap.runner.state?.exitReason, integ.n, integ.configProblem, snap.playtest?.updatedAt, snap.playtest?.running, snap.playtest?.botAlive], () => {
    const chips = [];
    const ptChip = playtestChip(snap.playtest);
    if (ptChip) chips.push(ptChip);
    if (integ.n) {
      chips.push(fk(h('button', {
        type: 'button', class: 'badge tone-warn badge-btn', on: { click: showIntegrity },
        title: `${integritySummary(integ)[0].toUpperCase()}${integritySummary(integ).slice(1)} failed the signature check and ${integ.n === 1 ? 'was' : 'were'} ignored (written by something other than the dashboard or the runner CLI). Click for details.`,
      }, icon('alert'), h('span', null, `Control files ignored${integ.n > 1 ? ` · ${int(integ.n)}` : ''}`)), 'dock-integrity'));
    }
    for (const [f, [tone, text]] of Object.entries(FLAG_CHIP)) {
      if (!c.f[f]) continue;
      if (f === 'pause' && c.phase === 'paused') continue;
      chips.push(badge(text, tone));
    }
    if (c.s?.wrapUpSent) chips.push(badge('Wrap-up sent: finishing at a clean boundary', 'info'));
    if (st?.missionsLimit) chips.push(badge(`${st.sessionsDone ?? 0} of ${st.missionsLimit} missions`, 'muted'));
    if (st?.failures) chips.push(badge(`${plural(st.failures, 'failed session')} in a row (pauses at ${st.config?.maxFailures ?? 3})`, 'warn'));

    let detail;
    if (!c.alive) detail = snap.runner.state?.exitReason ? `Not running · last exit: ${snap.runner.state.exitReason}` : 'Not running';
    else if (!c.modern) detail = 'This runner predates the dashboard: only Stop and Kill reach it. Restart it to get live telemetry, pause and steering.';
    else detail = st?.detail ? st.detail[0].toUpperCase() + st.detail.slice(1) : '';

    // The controls you use often are buttons; the rest (a review, clearing counters, killing the runner) sit in More.
    const shown = [], more = [];
    for (const ctl of CONTROLS) {
      if (!ctl.avail(c)) continue;
      const primary = ctl.id === 'start' || (ctl.id === 'resume' && c.phase === 'paused');
      if (ctl.group === 'next' || ctl.group === 'danger') more.push(ctl);
      else shown.push(btn(labelOf(ctl, c), { tone: primary ? 'primary' : ctl.id === 'abort' ? 'danger' : '', title: ctl.title, busy: S.busy.has(ctl.id), onClick: () => runControl(ctl) }));
    }
    const menu = more.length ? h('details', { class: 'menu', 'data-fk': 'dock-more' },
      h('summary', { class: 'btn', 'aria-label': 'More controls' }, 'More'),
      h('div', { class: 'menu-list', role: 'menu' }, more.map((ctl) => h('button', {
        type: 'button', role: 'menuitem', class: `menu-item${ctl.tone === 'danger' ? ' danger' : ''}`, title: ctl.title,
        on: { click: (e) => { e.currentTarget.closest('details').open = false; runControl(ctl); } },
      }, labelOf(ctl, c))))) : null;
    put(dock, h('div', { class: 'dock-in' },
      h('div', { class: 'dock-info' },
        h('p', { class: 'dock-detail', title: detail }, detail),
        chips.length ? h('div', { class: 'chips' }, chips) : null),
      h('div', { class: 'dock-actions' }, shown, menu)));
  });
}

// ==== live: hero ===================================================================================

function renderHero() {
  const snap = S.snap, el = $('#hero');
  if (!snap) {
    put(el, TOKEN_OK ? h('div', { class: 'hero-loading' }, h('span', { class: 'spin' }), 'Loading the runner state…')
      : h('div', { class: 'hero-loading' }, icon('alert'), h('span', null, 'No access token: open the address printed by ', h('code', null, 'npm run dashboard'), '.')));
    return;
  }
  const c = ctx();
  const fin = finishedSessions();
  const last = [...fin].reverse().find((x) => x.outcome !== 'unknown' || x.summary) ?? fin.at(-1);
  const s = c.s;
  // The running session only by identity (and its rare switches): turns, tokens, its last event and the "Now"
  // activity change every few seconds and are updated in place by heroLive, so focus and selection survive.
  const sKey = s && [s.id, s.n, s.kind, s.model, s.effort, s.startedAt, s.head, s.transcript, s.liveSteerable, s.wrapUpSent];
  section('hero', [c.phase, sKey, c.legacy, c.legacyWait, c.blocked, c.st?.detail, c.st?.backoffUntil, c.st?.config, c.f.pause, c.f.stop, last?.id, c.blockedItem?.text, snap.runner.state?.exitReason, [...S.busy]], () => {
    S.tickers.delete('hero'); heroRefs = null;
    if (c.phase === 'session' && s) heroSession(el, c);
    else if (c.phase === 'legacy') heroLegacy(el, c);
    else if (c.blocked) heroState(el, { tone: 'bad', ico: 'alert', title: 'Blocked', text: c.blockedItem?.text ?? c.st?.detail ?? snap.runner.state?.exitReason, md: true, note: c.alive ? 'The runner holds until you answer in the inbox, or resume anyway.' : 'The runner stopped on a blocker. Answer it in the inbox, then start it again.', actions: [c.alive ? ctlBtn('resume', c) : ctlBtn('start', c)], last });
    else if (c.phase === 'paused') heroState(el, { tone: 'warn', ico: 'pause', title: 'Paused', text: c.st?.detail, note: 'The runner holds at the session boundary until you resume.', actions: [ctlBtn('resume', c), ctlBtn('stop', c)], last });
    else if (c.phase === 'backoff') heroBackoff(el, c, last);
    else if (c.phase === 'starting' || c.phase === 'between') heroState(el, { tone: 'accent', ico: 'clock', title: c.f.stop ? 'Stopping' : c.f.pause ? 'Pausing' : 'Preparing the next session', text: c.st?.detail, note: 'Pulling, checking the handoff and building the prompt.', spinner: true, last });
    else heroState(el, { tone: 'muted', ico: 'power', title: 'Stopped', text: snap.runner.state?.exitReason ? `Last exit: ${snap.runner.state.exitReason}` : 'Runs one mission per session until stopped.', actions: [ctlBtn('start', c)], last });
  });
  if (c.phase === 'session' && s) heroLive(s, liveTl.items.length ? lastActivity(liveTl.items) : null);
}
const ctlBtn = (id, c) => { const ctl = CONTROLS.find((x) => x.id === id); return ctl && ctl.avail(c) ? btn(labelOf(ctl, c), { icon: ctl.icon, tone: ctl.tone ?? '', busy: S.busy.has(id), onClick: () => runControl(ctl) }) : null; };

/** What the session is doing right now, from the newest transcript items. */
function lastActivity(items) {
  for (let i = items.length - 1; i >= 0 && i >= items.length - 40; i--) {
    const it = items[i];
    if (it.kind === 'tool') return { kind: 'tool', tool: it.tool, detail: it.detail || firstLine(it.text), at: it.at };
    if (it.kind === 'text') return { kind: 'text', detail: oneLine(it.text, 220), at: it.at };
    if (it.kind === 'thinking') return { kind: 'thinking', detail: 'Thinking', at: it.at };
    if (it.kind === 'steer') return { kind: 'steer', detail: oneLine(it.text, 220), at: it.at };
    if (it.kind === 'subagent') return { kind: 'subagent', tool: it.tool, detail: it.detail || oneLine(it.text, 160), at: it.at };
  }
  return null;
}
const EVENT_LABEL = (e) => { const t = String(e ?? ''); return t.startsWith('tool ') ? `Calling ${t.slice(5)}` : t === 'assistant' ? 'Writing' : t === 'user' ? 'Reading a tool result' : t === 'result' ? 'Finishing' : t || 'Starting'; };

/** The running session's hero, built once per session (heroSession); heroLive keeps its live parts current. */
let heroRefs = null;
function heroSession(el, c) {
  const s = c.s, cfg = c.st?.config ?? S.snap.config.effective ?? {};
  const cx = s.provider === 'codex'; // Codex: its own cap, and twice the silence before the hung watchdog (it streams messages only)
  const capMin = (cx ? cfg.codexTimeoutMin : cfg.sessionTimeoutMin) ?? 240, idleMin = (cfg.idleTimeoutMin ?? 20) * (cx ? 2 : 1);
  const elapsed = h('span', { class: 'hero-clock', data: { since: s.startedAt } }, clock(Date.now() - toMs(s.startedAt)));
  const capFill = h('span', { class: 'meter-fill' });
  const capText = h('span', { class: 'hero-cap-t' });
  const quiet = h('span', { class: 'num' });
  const quietFill = h('span', { class: 'meter-fill' });
  const quietBar = h('div', { class: 'meter tone-muted mini' }, quietFill);
  const R = heroRefs = { s, nowKey: null, turns: h('span'), tokens: h('span'), nowBox: h('div', { class: 'hero-now' }) };
  S.tickers.set('hero', () => {
    const e = Date.now() - toMs(s.startedAt), p = Math.min(1, e / (capMin * 60_000));
    capFill.style.setProperty('--p', p.toFixed(4));
    capText.textContent = `${pct(p)} of the ${dur(capMin)} cap`;
    const last = R.s.lastEventAt; // the current snapshot's, not the one this view was built from
    const q = Date.now() - toMs(last), qp = Math.min(1, q / (idleMin * 60_000));
    quiet.textContent = valid(last) ? durMs(q) : '—';
    quietFill.style.setProperty('--p', qp.toFixed(4));
    quietBar.className = `meter mini tone-${qp > 0.75 ? 'bad' : qp > 0.4 ? 'warn' : 'muted'}`;
  });
  put(el,
    h('div', { class: 'hero-top' },
      h('div', { class: 'hero-kinds' }, h('span', { class: 'hero-n' }, `Session ${s.n}`), agentChip(s), kindBadges(s.kind)),
      h('div', { class: 'hero-model' }, h('span', null, modelLabel(s.model)), h('span', { class: 'sep' }, '·'), h('span', null, `${s.effort} effort`))),
    h('div', { class: 'hero-main' },
      h('div', { class: 'hero-time' },
        elapsed,
        h('div', { class: 'hero-time-sub' }, 'elapsed · started ', h('time', { title: absTime(s.startedAt) }, hm(s.startedAt)), ' at ', h('code', { class: 'hash' }, shortHash(s.head))),
        h('div', { class: 'hero-cap' }, h('div', { class: 'meter tone-accent' }, capFill), capText)),
      R.nowBox),
    h('dl', { class: 'hero-stats' },
      stat('Turns', R.turns),
      stat('Output tokens', R.tokens),
      stat('Quiet for', quiet, quietBar, `Watchdog stops a session silent for ${dur(idleMin)}`),
      stat('Live steering', s.liveSteerable ? h('span', { class: 'ok-t' }, h('span', { class: 'bdot live' }), 'open') : h('span', { class: 'muted-t' }, 'closed'), null, s.liveSteerable ? 'Messages sent with Now go straight into this session' : 'Now messages wait for the next session')),
    h('div', { class: 'hero-foot' },
      h('span', { class: 'mono file', title: s.transcript }, icon('file'), basename(s.transcript)),
      s.wrapUpSent ? badge('Wrap-up sent', 'info') : null,
      h('span', { class: 'grow' }),
      fk(btn('Open transcript', { size: 'sm', tone: 'ghost', icon: 'external', onClick: () => openTranscript({ transcriptFile: basename(s.transcript), n: s.n, startedAt: s.startedAt, kind: s.kind, outcome: 'running', id: s.id }) }), 'hero-tx')));
}
/** The running session's figures and current activity, written into the hero heroSession built. */
function heroLive(s, act) {
  const R = heroRefs;
  if (!R || R.s.id !== s.id) return;
  R.s = s;
  R.turns.textContent = int(s.turns);
  R.tokens.textContent = compact(s.outputTokens);
  const now = act ?? { kind: 'event', detail: EVENT_LABEL(s.lastEvent) };
  const key = JSON.stringify([now, s.lastEvent, s.lastEventAt]);
  if (R.nowKey !== key) {
    R.nowKey = key;
    R.nowBox.className = `hero-now now-${now.kind}`;
    put(R.nowBox,
      h('span', { class: 'label' }, 'Now'),
      h('div', { class: 'hero-now-row' },
        now.kind === 'tool' || now.kind === 'subagent' ? toolChip(now.tool) : h('span', { class: `now-tag now-tag-${now.kind}` }, { text: 'Writing', thinking: 'Thinking', steer: 'Steering', event: 'Event', subagent: 'Subagent' }[now.kind] ?? ''),
        h('span', { class: now.kind === 'tool' ? 'hero-now-d mono' : 'hero-now-d' }, now.kind === 'thinking' ? '…' : now.kind === 'text' || now.kind === 'steer' ? inline(now.detail) : now.detail)),
      h('div', { class: 'hero-now-meta' }, EVENT_LABEL(s.lastEvent), ' · ', timeAgo(s.lastEventAt)));
  }
  S.tickers.get('hero')?.();
}
const stat = (k, v, extra, title) => h('div', { class: 'stat', title }, h('dt', null, k), h('dd', null, v, extra ?? null));

function heroLegacy(el, c) {
  const l = c.legacy, wait = c.legacyWait;
  put(el,
    h('div', { class: 'hero-top' },
      h('div', { class: 'hero-kinds' }, h('span', { class: 'hero-n' }, l ? `Session ${l.n}` : wait ? 'Usage limit: backing off' : 'Runner'), l ? kindBadges(l.kind) : null),
      h('div', { class: 'hero-model' }, `pid ${S.snap.runner.lockPid ?? '—'}`)),
    h('div', { class: 'hero-main' },
      h('div', { class: 'hero-time' },
        l ? h('span', { class: 'hero-clock', data: { since: l.startedAt } }, clock(Date.now() - toMs(l.startedAt)))
          : wait ? h('span', { class: 'hero-clock', data: { until: wait.until } }, clock(toMs(wait.until) - Date.now()))
            : h('span', { class: 'hero-clock muted-t' }, '—'),
        h('div', { class: 'hero-time-sub' }, l ? ['elapsed · started ', hm(l.startedAt), l.head ? [' at ', h('code', { class: 'hash' }, l.head)] : null]
          : wait ? `until ${hm(wait.until)} (from status.log, to the minute); it retries on its own` : 'between sessions')),
      h('div', { class: 'hero-now' }, h('span', { class: 'label' }, 'Telemetry'),
        h('p', { class: 'hero-note' }, 'This runner started before the dashboard existed, so it publishes no live state: no turn counts, no live transcript, no pause or steering. Stop it after this session and start it from here to get all of that.'),
        h('div', { class: 'hero-actions' }, ctlBtn('stop', c), ctlBtn('cancel-stop', c)))));
}

function heroBackoff(el, c, last) {
  const until = c.st?.backoffUntil;
  heroState(el, {
    tone: 'warn', ico: 'clock', title: 'Usage limit: backing off', text: c.st?.detail, last,
    big: h('div', { class: 'hero-count' }, h('span', { class: 'hero-clock', data: { until } }, clock(toMs(until) - Date.now())), h('span', { class: 'hero-time-sub' }, `until ${hm(until)}`)),
    note: 'No agent can run now (usage limits, budget or settings; see Agents). The runner retries on its own when a window resets.',
    actions: [ctlBtn('wake', c), ctlBtn('stop', c)],
  });
}

function heroState(el, { tone, ico, title, text, note, actions = [], last, big, spinner, md: asMd }) {
  put(el, 
    h('div', { class: `hero-state tone-${tone}` },
      h('div', { class: 'hero-state-ico' }, spinner ? h('span', { class: 'spin lg' }) : icon(ico)),
      h('div', { class: 'hero-state-main' },
        h('h2', { class: 'hero-state-title' }, title),
        text ? (asMd ? md(text, '', 'hero-state-text') : h('p', { class: 'hero-state-text' }, text)) : null,
        big ?? null,
        note ? h('p', { class: 'hero-note' }, note) : null,
        actions.filter(Boolean).length ? h('div', { class: 'hero-actions' }, actions.filter(Boolean)) : null)),
    last ? lastSessionStrip(last) : null);
}

function lastSessionStrip(x) {
  return h('div', { class: 'hero-last' },
    h('div', { class: 'hero-last-h' },
      h('span', { class: 'label' }, 'Last session'),
      outcomeBadge(x),
      h('span', { class: 'muted-t' }, [x.n ? `session ${x.n}` : null, dur(x.durationMin), plural(x.commits ?? 0, 'commit'), x.costUsd !== undefined ? money(x.costUsd) : null].filter(Boolean).join(' · ')),
      h('span', { class: 'grow' }),
      x.endedAt ? timeAgo(x.endedAt) : null,
      x.transcriptFile ? btn('Transcript', { size: 'sm', tone: 'ghost', icon: 'external', onClick: () => openTranscript(x) }) : null),
    x.summary ? md(oneLine(x.summary, 600), '', 'hero-last-sum') : null);
}

// ==== live: transcript timeline ====================================================================

const TL_GROUPS = { text: ['text', 'user', 'steer', 'result'], tools: ['tool', 'subagent'], results: ['tool-result'], thinking: ['thinking'], system: ['system', 'runner'] };
const TL_LABEL = { text: 'Text', tools: 'Tools', results: 'Results', thinking: 'Thinking', system: 'System' };
const KIND_GROUP = Object.fromEntries(Object.entries(TL_GROUPS).flatMap(([g, ks]) => ks.map((k) => [k, g])));
const TIMELINES = [];

function toolClass(name) {
  const n = String(name ?? '');
  if (/^(Bash|BashOutput|KillShell|Monitor)$/.test(n)) return 't-shell';
  if (/^(Read|Grep|Glob|LS|NotebookRead)$/.test(n)) return 't-read';
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(n)) return 't-write';
  if (/^(Agent|Task|Skill|Workflow)/.test(n)) return 't-agent';
  if (/^Web/.test(n)) return 't-web';
  return 't-other';
}
const toolChip = (name) => h('span', { class: `tool-chip ${toolClass(name)}` }, name || 'tool');

/**
 * A transcript item's identity and order: (i, j), its line in the file and its place among that line's items
 * (one line can hold several, e.g. parallel tool results). Items from a server without `j` count as j = 0.
 */
const itemJ = (it) => (Number.isFinite(it.j) ? it.j : 0);
const itemId = (it) => `${it.i}:${itemJ(it)}`;
const cmpItem = (a, b) => a.i - b.i || itemJ(a) - itemJ(b);

class Timeline {
  constructor(host, emptyNode) {
    this.items = []; this.seen = new Set(); this.q = ''; this.follow = true; this.unseen = 0; this.emptyNode = emptyNode;
    this.count = h('span', { class: 'tl-count' });
    this.search = h('input', { type: 'search', class: 'tl-search', placeholder: 'Search', 'aria-label': 'Search the transcript', on: { input: debounce(() => { this.q = this.search.value.trim(); this.render(); }, 140) } });
    this.chips = Object.keys(TL_GROUPS).map((g) => h('button', {
      type: 'button', class: 'fchip', data: { g }, 'aria-pressed': String(S.tlFilters[g] !== false),
      on: { click: () => { S.tlFilters[g] = S.tlFilters[g] === false; store.set('tlFilters', S.tlFilters); for (const t of TIMELINES) { t.syncChips(); t.render(); } } },
    }, TL_LABEL[g]));
    this.list = h('div', { class: 'tl-list' });
    this.scroller = h('div', { class: 'tl-scroll', tabindex: 0, role: 'log', 'aria-label': 'Transcript', 'aria-live': 'off' }, this.list);
    this.jumpText = h('span', null, 'Jump to latest');
    this.jump = h('button', { type: 'button', class: 'tl-jump', hidden: true, on: { click: () => this.toBottom() } }, icon('arrowDown'), this.jumpText);
    put(host, 
      h('div', { class: 'tl-bar' }, h('div', { class: 'fchips', role: 'group', 'aria-label': 'Show item types' }, this.chips),
        h('label', { class: 'tl-search-wrap' }, icon('search'), this.search), this.count),
      h('div', { class: 'tl-wrap' }, this.scroller, this.jump));
    this.scroller.addEventListener('scroll', () => {
      const near = this.scroller.scrollHeight - this.scroller.scrollTop - this.scroller.clientHeight < 56;
      this.follow = near;
      if (near) this.setUnseen(0);
    }, { passive: true });
    TIMELINES.push(this);
    this.render();
  }
  syncChips() { for (const b of this.chips) b.setAttribute('aria-pressed', String(S.tlFilters[b.dataset.g] !== false)); }
  set(items) { this.items = []; this.seen.clear(); this.follow = true; this.setUnseen(0); this.merge(items ?? [], true); }
  merge(items, full = false) {
    // (i, j) identifies an item: one transcript line can hold several (e.g. parallel tool results).
    const fresh = [];
    for (const it of items ?? []) {
      if (!it || !Number.isFinite(it.i)) continue;
      const k = itemId(it);
      if (this.seen.has(k)) continue; // also a repeat within this chunk
      this.seen.add(k); fresh.push(it);
    }
    if (!fresh.length && !full) return;
    const tail = this.items.at(-1);
    const ordered = fresh.every((it, k) => { const before = k ? fresh[k - 1] : tail; return !before || cmpItem(it, before) > 0; });
    this.items.push(...fresh);
    if (!ordered) this.items.sort(cmpItem);
    let capped = false;
    if (this.items.length > TL_MAX) { for (const it of this.items.splice(0, this.items.length - TL_MAX)) this.seen.delete(itemId(it)); capped = true; }
    if (full || !ordered || capped) this.render(); else this.appendNodes(fresh);
  }
  visible(it) {
    if (S.tlFilters[KIND_GROUP[it.kind] ?? 'system'] === false) return false;
    if (!this.q) return true;
    const q = this.q.toLowerCase();
    return `${it.text ?? ''} ${it.detail ?? ''} ${it.tool ?? ''}`.toLowerCase().includes(q);
  }
  render() {
    const shown = this.items.filter((it) => this.visible(it));
    const top = this.scroller.scrollTop;
    put(this.list, ...shown.map((it) => renderItem(it, this.q)));
    if (!this.items.length) this.list.append(this.emptyNode());
    else if (!shown.length) this.list.append(empty('Nothing matches', this.q ? `No items contain "${this.q}" with the current filters.` : 'All item types are filtered out.', 'search'));
    this.updateCount(shown.length);
    if (this.follow) this.toBottom(); else this.scroller.scrollTop = top;
  }
  appendNodes(fresh) {
    const shown = fresh.filter((it) => this.visible(it));
    if (shown.length) {
      if (this.list.querySelector('.empty')) this.list.replaceChildren();
      this.list.append(...shown.map((it) => renderItem(it, this.q)));
    }
    this.updateCount();
    if (!shown.length) return;
    if (this.follow) this.toBottom(); else this.setUnseen(this.unseen + shown.length);
  }
  updateCount(n = this.items.filter((it) => this.visible(it)).length) {
    this.count.textContent = n === this.items.length ? plural(n, 'item') : `${int(n)} of ${int(this.items.length)}`;
  }
  setUnseen(n) { this.unseen = n; this.jump.hidden = n === 0; this.jumpText.textContent = n ? `${n} new · Jump to latest` : 'Jump to latest'; }
  toBottom() { this.follow = true; this.setUnseen(0); requestAnimationFrame(() => { this.scroller.scrollTop = this.scroller.scrollHeight; }); }
}

function renderItem(it, q) {
  const t = it.at ? h('time', { class: 'ti-t', datetime: it.at, title: absTime(it.at) }, hms(it.at)) : h('span', { class: 'ti-t' });
  const tokens = it.tokens ? h('span', { class: 'ti-tok', title: 'Output tokens of this message' }, `${compact(it.tokens)} tok`) : null;
  const long = (text) => String(text ?? '').length > 280 || String(text ?? '').split('\n').length > 4;
  switch (it.kind) {
    case 'text':
      return h('div', { class: 'ti ti-text' }, t, h('div', { class: 'ti-b' }, md(it.text, q), tokens));
    case 'thinking':
      return h('details', { class: 'ti ti-think' }, h('summary', null, t, h('span', { class: 'ti-b' }, h('span', { class: 'ti-label' }, 'Thinking'), h('span', { class: 'ti-first' }, marks(oneLine(it.text, 140), q)), tokens)),
        h('div', { class: 'ti-body' }, md(it.text, q)));
    case 'tool': {
      const detail = it.detail || firstLine(it.text);
      const more = it.text && it.text.trim() !== detail.trim();
      const row = [t, h('span', { class: 'ti-b' }, toolChip(it.tool), h('code', { class: 'ti-d', title: detail }, marks(detail, q)), tokens)];
      return more ? h('details', { class: 'ti ti-tool' }, h('summary', null, row), h('pre', { class: 'ti-pre' }, marks(it.text, q))) : h('div', { class: 'ti ti-tool' }, row);
    }
    case 'subagent':
      return h('div', { class: 'ti ti-sub' }, t, h('span', { class: 'ti-b' }, h('span', { class: 'ti-label' }, 'subagent'), it.tool ? toolChip(it.tool) : null, h('span', { class: it.tool ? 'ti-d mono' : 'ti-d' }, marks(it.tool ? it.detail || it.text : oneLine(it.text, 300), q))));
    case 'tool-result': {
      const lines = String(it.text ?? '').split('\n').length;
      return h('details', { class: `ti ti-res${it.isError ? ' err' : ''}` },
        h('summary', null, t, h('span', { class: 'ti-b' }, h('span', { class: 'ti-label' }, it.isError ? 'error' : 'result'), h('span', { class: 'ti-first mono' }, marks(oneLine(it.text, 160), q)), lines > 1 ? h('span', { class: 'ti-n' }, `${lines} lines`) : null)),
        h('pre', { class: 'ti-pre' }, marks(it.text, q)));
    }
    case 'steer':
      return h('div', { class: 'ti ti-steer' }, t, h('div', { class: 'ti-b' }, h('span', { class: 'ti-label' }, icon('compass'), 'Founder steering', it.detail ? h('span', { class: 'ti-n' }, it.detail) : null), md(it.text.replace(/^Founder (steering|request)[^:\n]*:\s*/, ''), q)));
    case 'user': {
      const label = it.detail === 'prompt' ? 'Prompt' : 'User'; // transcript.ts marks the session's prompt
      return long(it.text)
        ? h('details', { class: 'ti ti-user' }, h('summary', null, t, h('span', { class: 'ti-b' }, h('span', { class: 'ti-label' }, label), h('span', { class: 'ti-first' }, marks(oneLine(it.text, 140), q)))), h('div', { class: 'ti-body' }, md(it.text, q)))
        : h('div', { class: 'ti ti-user' }, t, h('div', { class: 'ti-b' }, h('span', { class: 'ti-label' }, label), md(it.text, q)));
    }
    case 'result':
      return h('div', { class: `ti ti-result${it.isError ? ' err' : ''}` }, t, h('div', { class: 'ti-b' },
        h('span', { class: 'ti-label' }, icon(it.isError ? 'alert' : 'check'), it.isError ? 'Session ended with an error' : 'Session result',
          it.turns ? h('span', { class: 'ti-n' }, `${it.turns} turns`) : null, it.costUsd !== undefined ? h('span', { class: 'ti-n' }, `${money(it.costUsd)} API-equivalent`) : null),
        md(it.text, q)));
    case 'runner':
      return h('div', { class: `ti ti-sys ti-runner${it.isError ? ' err' : ''}` }, t, h('span', { class: 'ti-b' }, h('span', { class: 'ti-label' }, 'runner'), h('span', null, marks(it.text, q))));
    default:
      return h('div', { class: 'ti ti-sys' }, t, h('span', { class: 'ti-b' }, h('span', { class: 'ti-label' }, it.kind || 'system'), h('span', null, marks(it.text, q))));
  }
}

const liveTl = new Timeline($('#live-tl'), () => {
  const c = ctx();
  if (c.phase === 'legacy') return empty('No live transcript for this runner', 'It predates the dashboard. Its sessions write transcripts once it is restarted from here.', 'file');
  if (S.live.loading) return empty('Loading the transcript…', '', 'clock');
  return c.phase === 'session' ? empty('Waiting for the first event', 'The session has started; its stream appears here as it is written.', 'pulse') : empty('No session is running', 'The live transcript appears here as soon as a session starts. The last session\'s transcript loads when there is one.', 'file');
});

/** Keep the live timeline on the running session's transcript, or the last session's when idle. */
function syncLiveTranscript() {
  const c = ctx();
  const liveFile = c.phase === 'session' && c.s?.transcript ? basename(c.s.transcript) : null;
  const lastFile = [...S.snap.sessions].reverse().find((x) => x.transcriptFile)?.transcriptFile ?? null;
  const want = liveFile ?? S.live.file ?? lastFile; // a session that just ended stays on screen
  S.live.isLive = Boolean(liveFile);
  const rec = S.snap.sessions.find((x) => x.transcriptFile === want);
  S.live.session = liveFile ? { ...c.s, transcriptFile: liveFile, outcome: 'running' }
    : rec ?? (S.live.session?.transcriptFile === want ? { ...S.live.session, outcome: 'unknown' } : null);
  if (!want || want === S.live.file) return;
  S.live.file = want;
  liveTl.set([]);
  loadInto(liveTl, want, LIVE_TAIL, S.live);
}
async function loadInto(tl, file, tail, holder) {
  holder.loading = true; tl.render();
  try {
    const chunk = await api(`/api/transcript?file=${encodeURIComponent(file)}&tail=${tail}`);
    if (holder.file !== file) return;
    holder.loading = false;
    holder.totalLines = chunk?.totalLines;
    tl.merge(chunk?.items ?? [], true);
  } catch (e) {
    holder.loading = false;
    if (holder.file === file) { tl.render(); toast(`Transcript ${file}: ${e.message}`, 'err'); }
  }
  if (tl === liveTl) { invalidate('liveMeta', 'hero'); renderLive(); }
}
/**
 * A reset chunk is only the file's tail (FIRST_TAIL items, on connect or after falling behind). If it starts
 * after the last item a timeline shows, the items in between were never received (a long disconnect), so
 * merging would leave a silent gap: 'gap'. If it ends before that item, the file started over: 'restart'.
 */
function resetMismatch(tl, chunk) {
  const items = (chunk.items ?? []).filter((it) => it && Number.isFinite(it.i)), last = tl.items.at(-1);
  if (!chunk.reset || !items.length || !last) return null;
  if (cmpItem(items.at(-1), last) < 0) return 'restart';
  // Items compare by (i, j). The next item of the same line follows on directly; one on a later line may not
  // (a line can hold no items, so nothing tells whether some were skipped): refill to be sure.
  const first = items[0];
  return cmpItem(first, last) > 0 && !(first.i === last.i && itemJ(first) === itemJ(last) + 1) ? 'gap' : null;
}
function onTranscript(chunk) {
  if (!chunk?.file) return;
  const f = basename(chunk.file);
  if (S.drawer.file === f && $('#drawer').open) {
    if (resetMismatch(drawerTl, chunk)) { drawerTl.set([]); loadDrawer(); } else drawerTl.merge(chunk.items ?? []);
  }
  if (f !== S.live.file) {
    if (!chunk.live) return;
    S.live.file = f; S.live.isLive = true; liveTl.set([]);
  }
  const items = chunk.items ?? [];
  const mismatch = resetMismatch(liveTl, chunk);
  if (mismatch) {
    // Show the contiguous tail now (never old items, a hole, then new ones), then refill the usual context.
    liveTl.set(items);
    if (mismatch === 'gap') loadInto(liveTl, f, LIVE_TAIL, S.live);
  } else liveTl.merge(items, Boolean(chunk.reset));
  if (S.tab === 'live') { renderHero(); renderLiveMeta(); }
}
function renderLiveMeta() {
  const x = S.live.session;
  section('liveMeta', [S.live.file, S.live.isLive, x?.n, x?.startedAt], () => {
    $('#live-tl-title').textContent = S.live.isLive ? 'Live transcript' : S.live.file ? 'Last session transcript' : 'Transcript';
    put($('#live-tl-meta'), 
      S.live.isLive ? h('span', { class: 'live-tag' }, h('span', { class: 'bdot live' }), 'streaming') : x ? h('span', { class: 'muted-t' }, [x.n ? `session ${x.n}` : null, whenShort(x.startedAt)].filter(Boolean).join(' · ')) : null,
      S.live.file ? iconBtn('external', 'Open in the side drawer', () => openTranscript(x ?? { transcriptFile: S.live.file })) : null);
  });
}

// ==== live: steering and founder inbox =============================================================

const steerText = $('#steer-text'), steerSend = $('#steer-send');
function renderSteerComposer() {
  const c = ctx(), n = steerText.value.trim().length;
  for (const b of $$('#steer-target .seg-btn')) b.setAttribute('aria-checked', String(b.dataset.target === S.steerTarget));
  const target = S.steerTarget;
  $('#steer-hint').textContent = target === 'next' ? 'Added to the prompt of the next session.'
    : c.steerable ? `Delivered to session ${c.s.n} after its current step.`
      : c.phase === 'legacy' ? 'This runner predates the dashboard and never reads steering: it waits for a runner started from here.'
      : c.phase === 'session' ? 'This session can\'t take live messages: it reaches the next session\'s start.'
        : 'No session is running: it reaches the next session\'s start.';
  $('#steer-count').textContent = n > STEER_MAX * 0.8 ? `${n}/${STEER_MAX}` : '';
  steerSend.disabled = !n || n > STEER_MAX || S.busy.has('steer');
}
async function sendSteer(text, target) {
  const clean = String(text ?? '').trim();
  if (!clean) return false;
  if (clean.length > STEER_MAX) { toast(`Steering messages are capped at ${STEER_MAX} characters`, 'err'); return false; }
  const c = ctx();
  S.busy.add('steer'); renderSteerComposer();
  try {
    const res = await api('/api/steer', { text: clean, target });
    addSteer(res?.message);
    toast(target === 'now' && c.steerable ? `Sending live into session ${c.s.n}` : 'Queued for the next session', 'ok');
    return true;
  } catch (e) {
    toast(`Steering not sent: ${e.message}`, 'err');
    return false;
  } finally { S.busy.delete('steer'); renderSteerComposer(); }
}
function addSteer(m) {
  if (!m?.id || !S.snap) return;
  if (!S.snap.steer.some((x) => x.id === m.id)) S.snap.steer = [...S.snap.steer, m];
  renderSteerLists();
}
const SENT_LIVE_TEXT = 'In the session\'s input: send a correction instead';
async function cancelSteer(id) {
  const key = `cancel:${id}`;
  if (S.busy.has(key)) return;
  S.busy.add(key); invalidate('steerLists'); renderSteerLists();
  try {
    await api('/api/steer/cancel', { id });
    S.snap.steer = S.snap.steer.map((x) => (x.id === id ? { ...x, status: 'cancelled' } : x));
    toast('Steering message cancelled', 'ok');
  } catch (e) {
    if (e.status === 409) {
      // Too late: the runner wrote it into the session's input (sentLive) between two snapshots, or it was
      // delivered or cancelled meanwhile. Show the server's reason, and the row as it now is.
      const live = /input/i.test(e.message);
      if (live) S.snap.steer = S.snap.steer.map((x) => (x.id === id && x.status === 'pending' ? { ...x, sentLive: true } : x));
      toast(live ? 'Too late to cancel: the message is already in the session\'s input, and the session will act on it. Send a correction instead.' : `Can't cancel: ${e.message}`, 'err', 10_000);
      refreshSnapshot();
    } else toast(`Cancel failed: ${e.message}`, 'err');
  } finally { S.busy.delete(key); invalidate('steerLists'); renderSteerLists(); }
}
function deliveryText(m) {
  if (m.status === 'cancelled') return ['muted', 'Cancelled'];
  if (m.status === 'delivered' && m.delivery) {
    const who = sessionName(m.delivery.session);
    return m.delivery.how === 'live' ? ['accent', `Delivered live into ${who} at ${hm(m.delivery.at)}`] : ['info', `Added to the prompt of ${who}`];
  }
  if (m.sentLive) return ['accent', SENT_LIVE_TEXT];
  const c = ctx();
  if (m.target === 'now' && c.steerable) return ['warn', `Sending live into session ${c.s.n}…`];
  return ['warn', m.target === 'now' ? 'Waiting for the next session' : 'Queued for the next session'];
}
function steerRow(m, withCancel) {
  const [tone, text] = deliveryText(m);
  // A message already written to the running session's stdin can't be withdrawn (the server answers 409).
  const cancellable = withCancel && m.status === 'pending' && !m.sentLive;
  const busy = S.busy.has(`cancel:${m.id}`);
  return h('li', { class: `steer-row st-${m.status}${m.sentLive ? ' st-live' : ''}` },
    h('div', { class: 'steer-row-h' },
      badge(m.target === 'now' ? 'Now' : 'Next session', m.target === 'now' ? 'accent' : 'muted'),
      m.source === 'cli' ? badge('CLI', 'muted') : null,
      h('span', { class: 'grow' }),
      timeAgo(m.at),
      cancellable ? fk(busy ? h('span', { class: 'spin', role: 'status', 'aria-label': 'Cancelling' }) : iconBtn('x', 'Cancel this message', () => cancelSteer(m.id), { cls: 'sm' }), `cancel:${m.id}`) : null),
    h('p', { class: 'steer-row-text' }, inline(m.text)),
    h('p', { class: `steer-row-d tone-text-${tone}` }, text,
      m.sentLive && m.status === 'pending' ? [' ', h('button', { type: 'button', class: 'link-btn', 'data-fk': `correct:${m.id}`, on: { click: () => correctSteer() } }, 'Write a correction')] : null));
}
/** Open the composer for a follow-up to a message the session already has. */
function correctSteer() {
  if (ctx().steerable && S.steerTarget !== 'now') { S.steerTarget = 'now'; store.set('steerTarget', 'now'); renderSteerComposer(); }
  focusComposer();
}
// ==== feedback =====================================================================================

const FB_KINDS = [['playtest', 'Playtest'], ['bug', 'Bug'], ['idea', 'Idea'], ['feel', 'Feel & taste'], ['other', 'Other']];
const FB_LABEL = Object.fromEntries(FB_KINDS);
const FB_TONE = { playtest: 'accent', bug: 'bad', idea: 'info', feel: 'partial', other: 'muted' };
const FB_MAX = 3200; // leaves room for the framing within STEER_MAX (server.ts feedback())
const fbText = $('#fb-text'), fbSend = $('#fb-send');
S.fbKind = store.get('fbKind', 'playtest');
S.fbTarget = store.get('fbTarget', 'next');

// Ask about the project: answers kept in this browser (the last 10).
const askText = $('#ask-text'), askSend = $('#ask-send');
S.answers = store.get('answers', []);
function renderAsk() {
  askSend.disabled = !askText.value.trim() || S.busy.has('ask');
  askSend.textContent = '';
  add(askSend, S.busy.has('ask') ? [h('span', { class: 'spin', 'aria-hidden': 'true' }), ' Thinking…'] : ['Ask ', h('kbd', { class: 'kbd-inline' }, `${MOD}↵`)]);
  section('answers', [S.answers.length, S.answers[0]?.at], () => put($('#ask-answers'), S.answers.map((a, i) => h('details', { class: 'ask-a', open: i === 0 },
    h('summary', null, h('span', { class: 'ask-q' }, oneLine(a.q, 140)), h('span', { class: 'muted-t' }, ` · ${whenShort(a.at)}${a.costUsd ? ` · ${money(a.costUsd)}` : ''}`)),
    md(a.answer, '', 'ask-body')))));
}
async function sendAsk() {
  const q = askText.value.trim();
  if (!q || S.busy.has('ask')) return;
  S.busy.add('ask'); renderAsk();
  try {
    const r = await api('/api/ask', { question: q });
    S.answers = [{ q, answer: r.answer, costUsd: r.costUsd, at: new Date().toISOString() }, ...S.answers].slice(0, 10);
    store.set('answers', S.answers);
    askText.value = '';
  } catch (e) { toast(`No answer: ${e.message}`, 'err'); }
  finally { S.busy.delete('ask'); renderAsk(); }
}
askText.addEventListener('input', renderAsk);
askText.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); sendAsk(); } });
askSend.addEventListener('click', sendAsk);

function renderFeedbackComposer() {
  const c = ctx(), n = fbText.value.trim().length;
  put($('#fb-kind'), FB_KINDS.map(([k, l]) => h('button', { type: 'button', role: 'radio', class: 'seg-btn', 'aria-checked': String(S.fbKind === k), on: { click: () => { S.fbKind = k; store.set('fbKind', k); renderFeedbackComposer(); } } }, l)));
  for (const b of $$('#fb-target .seg-btn')) b.setAttribute('aria-checked', String(b.dataset.target === S.fbTarget));
  const pt = S.snap?.playtest;
  const about = S.fbKind === 'playtest' && pt?.commit ? ` Tagged with your last playtest (${pt.commit}, ${whenShort(pt.startedAt)}).` : '';
  $('#fb-hint').textContent = (S.fbTarget === 'now' && c.steerable ? `Goes into session ${c.s.n} right away.` : 'Reaches the next session\'s prompt.') + about;
  fbSend.disabled = !n || n > FB_MAX || S.busy.has('feedback');
}
async function sendFeedback() {
  const text = fbText.value.trim();
  if (!text || S.busy.has('feedback')) return;
  if (text.length > FB_MAX) return toast(`Feedback is capped at ${FB_MAX} characters`, 'err');
  S.busy.add('feedback'); renderFeedbackComposer();
  try {
    const res = await api('/api/feedback', { kind: S.fbKind, text, target: S.fbTarget });
    addSteer(res?.message);
    fbText.value = ''; store.set('fbDraft', '');
    toast('Feedback queued', 'ok');
    invalidate('feedbackList'); renderFeedback();
  } catch (e) { toast(`Feedback not sent: ${e.message}`, 'err'); }
  finally { S.busy.delete('feedback'); renderFeedbackComposer(); }
}
function renderFeedback() {
  renderAsk();
  renderFeedbackComposer();
  const items = (S.snap?.steer ?? []).filter((m) => m.feedback).reverse();
  section('feedbackList', [items, ctx().steerable, S.snap?.sessions.length, [...S.busy].filter((b) => b.startsWith('cancel:'))], () => {
    const pending = items.filter((m) => m.status === 'pending').length;
    put($('#fb-list-card'),
      cardHead('Sent', pending ? badge(`${pending} waiting`, 'warn') : null),
      items.length
        ? h('ul', { class: 'fb-list' }, items.slice(0, 100).map((m) => {
          const [tone, text] = deliveryText(m);
          const cancellable = m.status === 'pending' && !m.sentLive;
          return h('li', { class: `fb-row st-${m.status}` },
            h('div', { class: 'steer-row-h' },
              badge(FB_LABEL[m.feedback.kind] ?? m.feedback.kind, FB_TONE[m.feedback.kind] ?? 'muted'),
              h('span', { class: 'grow' }),
              timeAgo(m.at),
              cancellable ? iconBtn('x', 'Withdraw this feedback', () => cancelSteer(m.id), { cls: 'sm' }) : null),
            md(m.feedback.text, '', 'fb-text'),
            m.feedback.context ? h('p', { class: 'fb-ctx' }, m.feedback.context) : null,
            h('p', { class: `steer-row-d tone-text-${tone}` }, m.status === 'delivered' ? `${text}: it records and acts on it` : text));
        }))
        : empty('No feedback yet', 'Sent notes appear here with their delivery status.', 'inbox'));
  });
}

function renderSteerLists() {
  const steer = (S.snap?.steer ?? []).filter((m) => !m.feedback);
  const c = ctx();
  section('steerLists', [steer, c.steerable, c.s?.n, S.snap?.sessions.length, S.steerAll, [...S.busy].filter((b) => b.startsWith('cancel:'))], () => {
    const pending = steer.filter((m) => m.status === 'pending');
    put($('#steer-queue'), pending.length
      ? h('div', { class: 'queue' }, h('p', { class: 'label sub-label' }, `Pending · ${pending.length}`), h('ul', { class: 'steer-list' }, pending.map((m) => steerRow(m, true))))
      : null);
    const hist = steer.filter((m) => m.status !== 'pending').reverse();
    const shown = S.steerAll ? hist.slice(0, 60) : hist.slice(0, 3);
    put($('#steer-history'), hist.length
      ? [h('div', { class: 'steer-hist-h' }, h('p', { class: 'label sub-label' }, `Sent · ${hist.length}`),
          hist.length > 3 ? btn(S.steerAll ? 'Show fewer' : `Show all ${Math.min(hist.length, 60)}`, { size: 'sm', tone: 'ghost', onClick: () => { S.steerAll = !S.steerAll; renderSteerLists(); } }) : null),
        h('ul', { class: 'steer-list' }, shown.map((m) => steerRow(m, false)))]
      : null);
  });
}

const itemKey = (it) => `${it.kind}:${it.text}`;
const parseKey = (k) => { const i = k.indexOf(':'); return i > 0 ? { kind: k.slice(0, i), text: k.slice(i + 1) } : null; };
const wordSet = (t) => new Set(String(t).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
/** Dice similarity of two texts' word sets, 0-1. */
function similarity(a, b) {
  const A = wordSet(a), B = wordSet(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return (2 * n) / (A.size + B.size);
}
/**
 * The item `old` became when a session rewrote it in STATUS: a new item (not there at the last render) of the
 * same kind sharing at least half its words, the closest one if several.
 */
function successor(old, items, prevKeys) {
  let best = null, score = 0.5;
  for (const it of items) {
    if (it.kind !== old.kind || prevKeys.has(itemKey(it))) continue;
    const sc = similarity(old.text, it.text);
    if (sc >= score) { best = it; score = sc; }
  }
  return best;
}
/** Answer drafts by item key (localStorage, the 10 most recent), so closing the composer or a reload keeps them. */
function setDraft(k, v) {
  delete S.drafts[k];
  if (v) S.drafts[k] = v;
  const ks = Object.keys(S.drafts);
  for (const old of ks.slice(0, Math.max(0, ks.length - 10))) delete S.drafts[old];
  store.set('answerDrafts', S.drafts);
}
function moveDraft(from, to) { if (from !== to && S.drafts[from] !== undefined && S.drafts[to] === undefined) { const v = S.drafts[from]; delete S.drafts[from]; setDraft(to, v); } }

let inboxSeen = null;           // item keys at the last render: an item a session rewrote shows up as a new key
const inboxLis = new Map();     // item key -> { rk, li }, so an unchanged item (and an open composer) is never rebuilt
function renderInbox() {
  const items = S.snap?.founder ?? [];
  const keys = new Set(items.map(itemKey));
  const prev = inboxSeen ?? keys;
  inboxSeen = keys;
  // An open composer and saved drafts follow their item when a running session edits its text.
  for (const k of Object.keys(S.drafts)) {
    const old = !keys.has(k) && parseKey(k), next = old && successor(old, items, prev);
    if (next) moveDraft(k, itemKey(next));
  }
  if (S.answering) {
    if (keys.has(itemKey(S.answering))) { if (S.answerNote === 'gone') S.answerNote = null; }
    else {
      const next = successor(S.answering, items, prev);
      if (next) { S.answering = { kind: next.kind, text: next.text }; S.answerNote = 'changed'; } else S.answerNote = 'gone';
    }
  }
  section('inbox', [items, S.answering, S.answerNote, S.answered], () => {
    $('#inbox-count').textContent = items.length ? plural(items.length, 'item') : '';
    const host = $('#inbox'), ta = S.composer?.ta;
    const typing = ta && document.activeElement === ta ? [ta.selectionStart, ta.selectionEnd, ta.selectionDirection] : null;
    const openKey = S.answering ? itemKey(S.answering) : null, orphan = Boolean(S.answering) && S.answerNote === 'gone';
    for (const k of inboxLis.keys()) if (!keys.has(k)) inboxLis.delete(k);
    if (!items.length && !orphan) {
      put(host, empty('Nothing waiting', 'Playtests, decisions and blockers from STATUS appear here.', 'inbox'));
      return;
    }
    let ul = host.querySelector(':scope > ul.inbox');
    if (!ul) { ul = h('ul', { class: 'inbox copy-code' }); put(host, ul); }
    const want = orphan ? [inboxItem(S.answering, true, null, true)] : [];
    for (const it of items) {
      const k = itemKey(it), open = k === openKey, answered = S.answered[k] ?? null;
      const rk = JSON.stringify([open, answered]);
      let c = inboxLis.get(k);
      if (!c || c.rk !== rk) inboxLis.set(k, c = { rk, li: inboxItem(it, open, answered) });
      want.push(c.li);
    }
    placeChildren(ul, want);
    syncComposer();
    // The composer moved to the rewritten item's row: keep typing where the founder was.
    if (typing && ta.isConnected && document.activeElement !== ta) { ta.focus({ preventScroll: true }); ta.setSelectionRange(...typing); }
  });
}
/** Make `parent`'s children exactly `nodes`, moving only what is out of place. */
function placeChildren(parent, nodes) {
  const want = new Set(nodes);
  for (const ch of [...parent.children]) if (!want.has(ch)) ch.remove();
  nodes.forEach((n, i) => { if (parent.children[i] !== n) parent.insertBefore(n, parent.children[i] ?? null); });
}
const INBOX_META = { playtest: ['accent', 'Playtest', 'play', 'Send feedback'], decision: ['info', 'Decision', 'flag', 'Answer'], blocked: ['bad', 'Blocked', 'alert', 'Unblock'] };
function inboxItem(it, open, answered, gone = false) {
  const [tone, label, ic, action] = INBOX_META[it.kind] ?? ['muted', it.kind, 'inbox', 'Reply'];
  return h('li', { class: `inbox-item kind-${it.kind}${gone ? ' gone' : ''}` },
    h('div', { class: 'inbox-h' }, badge(label, gone ? 'muted' : tone, ic), gone ? badge('No longer in STATUS', 'muted') : null,
      answered ? badge(['Answered ', h('span', { data: { rel: answered } }, ago(answered))], 'muted', 'check') : null, h('span', { class: 'grow' }),
      open ? null : fk(btn(action, { size: 'sm', tone: it.kind === 'decision' ? 'primary' : '', onClick: () => openAnswer(it) }), `answer:${itemKey(it)}`)),
    md(it.text, '', 'inbox-text'),
    open ? composerEl(it) : null);
}
function openAnswer(it) {
  S.answering = { kind: it.kind, text: it.text }; S.answerNote = null; S.composer = null;
  S.answerTarget = ctx().steerable ? 'now' : 'next';
  renderInbox();
  requestAnimationFrame(() => { const ta = S.composer?.ta; ta?.scrollIntoView({ block: 'nearest' }); ta?.focus(); });
}
function closeAnswer() {
  const k = S.answering && itemKey(S.answering);
  S.answering = null; S.answerNote = null; S.composer = null;
  renderInbox();
  if (k) $(`[data-fk="${CSS.escape(`answer:${k}`)}"]`)?.focus({ preventScroll: true });
}
/** The one answer composer, built once per opening and moved with its item, so the text and caret survive re-renders. */
function composerEl(it) {
  if (S.composer) return S.composer.el;
  const ta = h('textarea', { rows: 3, maxlength: STEER_MAX, placeholder: it.kind === 'decision' ? 'Your answer, e.g. "approve" or a number…' : it.kind === 'playtest' ? 'How did it feel?' : 'What unblocks it?', 'aria-label': 'Answer', value: S.drafts[itemKey(it)] ?? '' });
  const note = h('p', { class: 'answer-note', role: 'status', hidden: true });
  const send = btn('Send answer', { tone: 'primary', size: 'sm', icon: 'send', onClick: () => submit() });
  const segHost = h('span');
  const drawSeg = () => put(segHost, seg([['now', 'Now'], ['next', 'Next']], S.answerTarget, (v) => { S.answerTarget = v; drawSeg(); }, 'Deliver'));
  drawSeg();
  const c = { ta, note, el: null };
  const submit = async () => {
    const answer = ta.value.trim();
    if (!answer) return ta.focus();
    if (send.disabled) return;
    const item = S.answering, target = S.answerTarget; // the item as it reads now, edited or not
    send.disabled = true; send.setAttribute('aria-busy', 'true');
    try {
      const res = await api('/api/founder/answer', { item: item.text, answer, target });
      addSteer(res?.message);
      const k = itemKey(item);
      S.answered = { ...S.answered, [k]: new Date().toISOString() }; store.set('answered', S.answered);
      setDraft(k, '');
      if (S.composer === c) closeAnswer();
      toast(target === 'now' && ctx().steerable ? 'Answer sent live into the session' : 'Answer queued for the next session', 'ok');
    } catch (e) { toast(`Answer not sent: ${e.message}`, 'err'); } finally { send.disabled = false; send.removeAttribute('aria-busy'); }
  };
  ta.addEventListener('input', () => { if (S.answering) setDraft(itemKey(S.answering), ta.value); });
  ta.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submit(); }
    if (e.key === 'Escape') { e.preventDefault(); closeAnswer(); }
  });
  c.el = h('div', { class: 'answer' }, note, ta,
    h('div', { class: 'answer-foot' }, segHost, h('span', { class: 'grow' }),
      btn('Cancel', { size: 'sm', tone: 'ghost', onClick: closeAnswer }), send));
  S.composer = c;
  return c.el;
}
function syncComposer() {
  const c = S.composer;
  if (!c) return;
  const text = S.answerNote === 'changed' ? 'A session rewrote this item while you were writing: check it before you send.'
    : S.answerNote === 'gone' ? 'This item is no longer in STATUS (answered, resolved or rewritten). Your draft is kept: send it anyway, or cancel.' : '';
  c.note.textContent = text; c.note.hidden = !text;
}

// ==== live: integrity warning ======================================================================

/** Control files the runner ignored: steering-log lines and config.json that failed their signature or shape check. */
function integrityOf(snap = S.snap) {
  const g = snap?.runner?.integrity ?? { rejectedSteer: [], configProblem: null };
  const n = g.rejectedSteer.length + (g.configProblem ? 1 : 0);
  return { ...g, n };
}
function integritySummary(g) {
  const parts = [];
  if (g.rejectedSteer.length) parts.push(plural(g.rejectedSteer.length, 'steering-log line'));
  if (g.configProblem) parts.push('the runner config');
  return parts.join(' and ');
}
/** Cap a line from a control file for display (it is shown as plain text only, never parsed as HTML or markdown). */
const rawLine = (t, n = 400) => { const x = String(t ?? ''); return x.length > n ? `${x.slice(0, n)}… (${int(x.length - n)} more characters)` : x; };

function renderIntegrity() {
  const g = integrityOf(), el = $('#integrity');
  section('integrity', [g.rejectedSteer, g.configProblem], () => {
    el.hidden = !g.n;
    if (!g.n) { el.replaceChildren(); return; }
    const files = [...new Set(g.rejectedSteer.map((x) => String(x.file ?? '')).filter(Boolean))];
    const details = h('details', { class: 'integrity-details', open: S.integrityOpen, on: { toggle: (e) => { S.integrityOpen = e.currentTarget.open; } } },
      h('summary', { 'data-fk': 'integrity-sum' }, `Show what was ignored (${int(g.n)})`),
      h('ul', { class: 'integrity-list' },
        g.configProblem ? h('li', null,
          h('div', { class: 'integrity-h' }, h('code', null, '.local/runner/config.json'), h('span', null, g.configProblem)),
          h('p', { class: 'hint' }, 'The runner ignores the whole file and runs on the defaults (and environment overrides). Saving a setting in Settings writes a signed file in its place.')) : null,
        g.rejectedSteer.slice(-20).map((x) => h('li', null,
          h('div', { class: 'integrity-h' }, h('code', null, `.local/runner/${String(x.file ?? '?')}`), h('span', null, String(x.why ?? 'rejected'))),
          // The line exactly as it is in the file, as a text node: never markup, never markdown.
          h('pre', { class: 'integrity-line' }, rawLine(x.line))))),
      h('p', { class: 'hint' }, files.length
        ? `Remove ${g.rejectedSteer.length === 1 ? 'that line' : 'those lines'} from ${files.map((f) => `.local/runner/${f}`).join(' and ')} to clear this warning. status.log has the full record.`
        : 'status.log has the full record.'));
    put(el,
      h('div', { class: 'integrity-ico', 'aria-hidden': 'true' }, icon('alert')),
      h('div', { class: 'integrity-main' },
        h('h2', { class: 'integrity-title', id: 'integrity-title' }, 'Some control files were ignored'),
        h('p', { class: 'integrity-text' },
          `${integritySummary(g)[0].toUpperCase()}${integritySummary(g).slice(1)} failed the signature or shape check. `,
          'Something other than the dashboard or the runner CLI wrote ', g.n === 1 ? 'it' : 'them', ' (possibly a session), so the runner ignored ', g.n === 1 ? 'it' : 'them', ': nothing in ', g.n === 1 ? 'it' : 'them', ' was acted on. ',
          'Only the dashboard and the runner CLI can queue steering or change the config.'),
        details));
  });
}
/** The dock chip's action: show the warning on the Live tab with its details open. */
function showIntegrity() {
  S.integrityOpen = true;
  setTab('live');
  const el = $('#integrity'), det = $('details', el);
  if (det) det.open = true;
  requestAnimationFrame(() => { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); $('summary', el)?.focus({ preventScroll: true }); });
}

// ==== while you were away ==========================================================================

// The page notes when you last looked (every minute while visible, and when you leave); coming back after
// AWAY_MS shows a digest of what the runner did since, until you dismiss it.
const AWAY_MS = 20 * 60_000;
S.awayFrom = (() => { const t = store.get('lastSeen', 0); return t && Date.now() - t > AWAY_MS ? t : null; })();
const markSeen = () => { if (!document.hidden) store.set('lastSeen', Date.now()); };
markSeen();
setInterval(markSeen, 60_000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { store.set('lastSeen', Date.now()); return; }
  const t = store.get('lastSeen', 0);
  if (t && Date.now() - t > AWAY_MS && !S.awayFrom) { S.awayFrom = t; invalidate('digest'); renderAll(); }
  markSeen();
});

function renderDigest() {
  const el = $('#digest'), snap = S.snap, from = S.awayFrom;
  if (!from || !snap) { el.hidden = true; return; }
  section('digest', [from, sessionsKey(snap.sessions), snap.founder.length, snap.playtest?.updatedAt], () => {
    const since = snap.sessions.filter((x) => x.outcome !== 'running' && toMs(x.endedAt ?? x.startedAt) >= from);
    const ok = since.filter((x) => x.outcome === 'ok').length;
    const bad = since.filter((x) => !['ok', 'unknown', 'usage-limit'].includes(x.outcome)).length;
    const commits = since.reduce((s, x) => s + (x.commits ?? 0), 0);
    const cost = since.reduce((s, x) => s + (x.costUsd ?? 0), 0);
    const ticked = since.flatMap((x) => x.ticked ?? []);
    const delivered = (snap.steer ?? []).filter((m) => m.delivery && toMs(m.delivery.at) >= from).length;
    const pt = snap.playtest && toMs(snap.playtest.startedAt) >= from ? snap.playtest : null;
    const dismiss = () => { S.awayFrom = null; store.set('lastSeen', Date.now()); invalidate('digest'); renderDigest(); };
    const stat = (n, label, tone = '') => h('div', { class: `dg-stat ${tone}` }, h('span', { class: 'dg-n num' }, n), h('span', { class: 'dg-l' }, label));
    put(el,
      h('header', { class: 'card-h' }, h('h2', { class: 'label' }, `Since your last visit · ${dur((Date.now() - from) / 60_000)}`), iconBtn('x', 'Dismiss', dismiss, { cls: 'sm' })),
      since.length || delivered || pt
        ? [h('div', { class: 'dg-stats' },
            stat(int(since.length), plural(since.length, 'session').replace(/^\S+ /, '') + (bad ? ` · ${bad} with problems` : ok === since.length && ok ? ' · all ok' : ''), bad ? 'tone-text-warn' : ''),
            stat(int(commits), commits === 1 ? 'commit' : 'commits'),
            stat(int(ticked.length), ticked.length === 1 ? 'criterion ticked' : 'criteria ticked', ticked.length ? 'tone-text-accent' : ''),
            stat(money(cost), 'API-equivalent'),
            snap.founder.length ? stat(int(snap.founder.length), 'waiting for you', 'tone-text-warn') : null),
          ticked.length ? h('ul', { class: 'mini-list dg-ticked' }, ticked.slice(0, 6).map((k) => h('li', { class: 'ok-t' }, `✓ ${oneLine(k, 140)}`))) : null,
          since.length ? h('ol', { class: 'dg-sessions' }, since.slice(-5).reverse().map((x) => h('li', null,
            outcomeBadge(x), ' ', agentChip(x), ' ', h('span', { class: 'muted-t' }, `${whenShort(x.startedAt)} · `), oneLine(String(x.summary ?? '').replace(/[*_`#]/g, ''), 220)))) : null,
          delivered ? h('p', { class: 'muted-t dg-foot' }, `${plural(delivered, 'steering or feedback message')} delivered.`) : null,
          pt ? h('p', { class: 'muted-t dg-foot' }, `Playtest ${pt.step === 'done' ? 'ran' : pt.step} for ${pt.player}${pt.commit ? ` on ${pt.commit}` : ''}.`) : null]
        : h('p', { class: 'muted-t' }, 'Nothing finished meanwhile.'));
    el.hidden = false;
  });
}

function renderLive() {
  renderIntegrity(); renderDigest(); renderHero(); renderLiveMeta(); renderSteerComposer(); renderSteerLists(); renderAgents(); renderInbox();
}

/** Both agents: availability, provider-reported usage (never estimated), what each did lately, and what runs next. */
function renderAgents() {
  const snap = S.snap, st = snap.runner.state, c = ctx();
  const pv = st?.providers ?? {}, next = st?.next;
  section('agents', [pv, next, c.alive, c.phase, sessionsKey(snap.sessions), c.f['codex-next']], () => {
    const usage = (u) => {
      if (!u) return h('span', { class: 'muted-t' }, 'no reading yet');
      const w = (label, x) => x ? h('span', { class: 'ag-win' }, h('span', { class: 'num' }, `${Math.round(x.usedPct)}%`), ` ${label}`, x.resetsAt ? h('span', { class: 'muted-t' }, ` · resets ${whenShort(x.resetsAt)}`) : null) : null;
      return h('span', { class: 'ag-usage' }, w('of 5 h', u.fiveHour), w('of week', u.week),
        h('span', { class: 'muted-t ag-src', title: `${u.source}, ${absTime(u.at)}` }, `reported by ${u.source} ${ago(u.at)}`));
    };
    const fin = snap.sessions.filter((x) => x.outcome !== 'running');
    const row = (p) => {
      const v = pv[p], lastS = [...fin].reverse().find((x) => agentOf(x) === p);
      const tone = !v ? 'muted' : !v.enabled ? 'muted' : v.ready ? (v.status === 'ready' ? 'ok' : 'warn') : 'bad';
      return h('div', { class: 'ag-row' },
        h('div', { class: 'ag-head' }, h('span', { class: `agent-chip agent-${p}` }, AGENT[p]), badge(v ? v.status : 'unknown until the runner starts', tone),
          v ? h('span', { class: 'muted-t ag-model' }, `${modelLabel(v.model)} · ${v.effort}`) : null),
        v ? h('dl', { class: 'kvs' },
          kv('Usage', usage(v.usage)),
          kv('Sessions', `${int(v.sessionsToday)} today · ${v.share20}% of the last 20`),
          lastS ? kv('Last', h('span', null, outcomeBadge(lastS), ' ', h('span', { class: 'muted-t' }, `${whenShort(lastS.startedAt)} · ${lastS.role ?? (lastS.kind ?? []).join(', ')} · `), oneLine(String(lastS.summary ?? '').replace(/[*_`#]/g, ''), 160))) : null) : null);
    };
    put($('#agents-card'),
      cardHead('Agents', c.f['codex-next'] ? badge('Codex queued next', 'info') : ctlBtn('codex-next', c)),
      next && c.alive && c.phase !== 'session' ? h('p', { class: 'ag-next' }, h('span', { class: 'muted-t' }, 'Next: '), next.provider ? h('span', { class: `agent-chip agent-${next.provider}` }, AGENT[next.provider]) : 'waiting', ` ${next.role} · ${next.why}`) : null,
      row('claude'), row('codex'));
  });
}

// ==== charts (hand-written SVG) ====================================================================

const tip = $('#tooltip');
function showTip(x, y, title, rows) {
  put(tip, h('div', { class: 'tip-title' }, title),
    ...rows.filter(Boolean).map(([v, l, key]) => h('div', { class: 'tip-row' }, key ? h('span', { class: `tip-key ${key}` }) : null, h('strong', null, v), l ? h('span', null, l) : null)));
  tip.hidden = false;
  const r = tip.getBoundingClientRect(), vw = document.documentElement.clientWidth;
  let left = x - r.width / 2, top = y - r.height - 12;
  left = Math.max(8, Math.min(vw - r.width - 8, left));
  if (top < 8) top = y + 16;
  tip.style.setProperty('left', `${Math.round(left)}px`);
  tip.style.setProperty('top', `${Math.round(top)}px`);
}
function hideTip() { tip.hidden = true; }

function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v)), n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
function topRounded(x, y, w, hgt, r) {
  r = Math.min(r, w / 2, hgt);
  return `M${x},${y + hgt}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${y + r}V${y + hgt}Z`;
}

/**
 * Columns from one baseline: <= 24 px wide, 4 px rounded data end, square at the baseline, hairline grid,
 * three y ticks. Hover and arrow keys move one tooltip across the columns.
 * data: [{ value, cls, x (axis label or null), title, rows: [[value, label, key?]] or a function returning them }]
 * Returns { set(i, value) }: moves one column in place (false when the value no longer fits the axis: rebuild).
 */
function columnChart(host, { data, fmt = int, height = 184, label = 'Chart', cls = 's1', fkey }) {
  const W = Math.max(240, Math.floor(host.clientWidth)), H = height;
  const m = { t: 12, r: 4, b: 24, l: 44 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;
  const max = niceMax(Math.max(0, ...data.map((d) => d.value ?? 0)));
  const band = pw / Math.max(1, data.length), bw = Math.max(3, Math.min(24, band - Math.max(2, band * 0.28)));
  const yOf = (v) => m.t + ph - (v / max) * ph;
  const svg = sv('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', tabindex: 0, 'data-fk': fkey, 'aria-label': `${label}. Use the arrow keys to read each value.` });
  for (const v of [0, max / 2, max]) {
    const y = Math.round(yOf(v)) + 0.5;
    svg.append(sv('line', { class: v === 0 ? 'axis' : 'grid', x1: m.l, x2: W - m.r, y1: y, y2: y }),
      sv('text', { class: 'tick', x: m.l - 8, y: y + 3.5, 'text-anchor': 'end', text: fmt(v) }));
  }
  const bars = data.map((d, i) => {
    const v = Math.max(0, d.value ?? 0), hgt = v > 0 ? Math.max(2, (v / max) * ph) : 0;
    const x = m.l + i * band + (band - bw) / 2;
    const bar = sv('path', { class: `bar ${d.cls ?? cls}`, d: hgt ? topRounded(x, m.t + ph - hgt, bw, hgt, 4) : '' });
    svg.append(bar);
    return { bar, x, cx: x + bw / 2, top: m.t + ph - hgt };
  });
  let lastX = -Infinity;
  data.forEach((d, i) => {
    if (!d.x) return;
    const cx = m.l + (i + 0.5) * band;
    if (cx - lastX < 52 && i !== data.length - 1) return;
    if (i === data.length - 1 && cx - lastX < 40) return;
    svg.append(sv('text', { class: `tick${d.strong ? ' strong' : ''}`, x: cx, y: H - 6, 'text-anchor': i === 0 && band < 30 ? 'start' : 'middle', text: d.x }));
    lastX = cx;
  });
  let cur = -1;
  const focus = (i) => {
    if (i < 0 || i >= data.length) return;
    cur = i;
    svg.classList.add('hovering');
    bars.forEach((b, k) => b.bar.classList.toggle('on', k === i));
    const r = svg.getBoundingClientRect(), d = data[i];
    showTip(r.left + bars[i].cx * (r.width / W), r.top + Math.min(bars[i].top, m.t + ph - 4) * (r.height / H), d.title, typeof d.rows === 'function' ? d.rows() : d.rows);
  };
  const clear = () => { cur = -1; svg.classList.remove('hovering'); bars.forEach((b) => b.bar.classList.remove('on')); hideTip(); };
  svg.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect(), x = (e.clientX - r.left) * (W / r.width);
    const i = Math.floor((x - m.l) / band);
    if (i >= 0 && i < data.length) { if (i !== cur) focus(i); } else clear();
  });
  svg.addEventListener('pointerleave', clear);
  svg.addEventListener('blur', clear);
  svg.addEventListener('focus', () => focus(cur >= 0 ? cur : data.length - 1));
  svg.addEventListener('keydown', (e) => {
    const k = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity }[e.key];
    if (k === undefined) return;
    e.preventDefault();
    focus(Number.isFinite(k) ? Math.max(0, Math.min(data.length - 1, (cur < 0 ? data.length : cur) + k)) : k < 0 ? 0 : data.length - 1);
  });
  put(host, svg);
  return {
    set(i, value) {
      const b = bars[i], v = Math.max(0, value ?? 0);
      if (!b || v > max) return false;
      if (v === data[i].value) return true;
      data[i].value = v;
      const hgt = v > 0 ? Math.max(2, (v / max) * ph) : 0;
      b.bar.setAttribute('d', hgt ? topRounded(b.x, m.t + ph - hgt, bw, hgt, 4) : '');
      b.top = m.t + ph - hgt;
      if (cur === i && svg.isConnected) focus(i); // refresh an open tooltip
      return true;
    },
  };
}

function sparkline(values, cls = 's1', W = 88) {
  const H = 26, n = values.length;
  if (n < 2 || !values.some((v) => v > 0)) return null;
  const max = Math.max(...values, 1e-9);
  const pts = values.map((v, i) => [2 + (i / (n - 1)) * (W - 6), H - 3 - (Math.max(0, v) / max) * (H - 6)]);
  const [lx, ly] = pts.at(-1);
  return sv('svg', { class: `spark ${cls}`, viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-hidden': 'true' },
    sv('polyline', { points: pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ') }),
    sv('circle', { cx: lx, cy: ly, r: 2.6 }));
}

/** A chart card: title, optional legend and controls, a chart/table toggle, then the body. */
function chartCard(el, { id, title, sub, legend, controls, draw, table, emptyState }) {
  const asTable = S.tables.has(id);
  const body = h('div', { class: 'chart-body' });
  put(el, 
    h('header', { class: 'card-h' },
      h('div', { class: 'card-h-main' }, h('h2', { class: 'label' }, title), sub ? h('p', { class: 'card-sub' }, sub) : null),
      h('div', { class: 'card-h-right' }, controls ?? null,
        emptyState ? null : h('button', { type: 'button', class: 'btn icon ghost sm', 'data-fk': `tbl:${id}`, 'aria-pressed': String(asTable), 'aria-label': asTable ? 'Show as chart' : 'Show as table', title: asTable ? 'Show as chart' : 'Show as table', on: { click: () => { if (asTable) S.tables.delete(id); else S.tables.add(id); invalidate('charts', 'days'); renderAnalytics(); } } }, icon(asTable ? 'chart' : 'table')))),
    legend && !asTable && !emptyState ? h('div', { class: 'legend' }, legend) : null,
    body);
  if (emptyState) body.append(emptyState);
  else if (asTable) body.append(dataTable(table));
  else draw(body);
}
function dataTable({ cols, rows }) {
  return h('div', { class: 'table-wrap tbl-scroll' }, h('table', { class: 'tbl compact' },
    h('thead', null, h('tr', null, cols.map((c, i) => h('th', { class: i ? 'r' : '' }, c)))),
    h('tbody', null, rows.map((r) => h('tr', null, r.map((v, i) => h('td', { class: i ? 'r num' : '' }, v)))))));
}
const legendItem = (cls, text, shape = 'rect') => h('span', { class: 'legend-i' }, h('span', { class: `key key-${shape} ${cls}`, 'aria-hidden': 'true' }), text);

// ==== analytics ====================================================================================

const PER_DAY = {
  sessions: { label: 'Sessions', cls: 's1', fmt: int, get: (d) => d.sessions },
  hours: { label: 'Hours', cls: 's2', fmt: (v) => (v >= 10 ? int(v) : v.toFixed(v ? 1 : 0)), get: (d) => (d.minutes ?? 0) / 60 },
  commits: { label: 'Commits', cls: 's3', fmt: int, get: (d) => d.commits },
  cost: { label: 'API-equivalent $', cls: 's4', fmt: (v) => money(v, v < 10 ? 2 : 0), get: (d) => d.costUsd },
};

function renderAnalytics() {
  const snap = S.snap; if (!snap) return;
  const width = $('#panel-analytics').clientWidth;
  renderKpis();
  // Keyed on finished sessions plus the running one's identity (sessionsKey): its bar grows in place (ticker).
  section('charts', [sessionsKey(snap.sessions), width, [...S.tables]], () => {
    hideTip(); S.tickers.delete('charts'); // the hovered chart is about to be replaced
    const all = snap.sessions;
    const host = $('#c-duration');
    const maxBars = Math.max(8, Math.floor(((host.clientWidth || 600) - 80) / 11));
    const recent = all.slice(-maxBars);
    const sessTitle = (x) => `${x.n ? `Session ${x.n}` : 'Session'} · ${whenShort(x.startedAt)}`;
    const xLabels = (list) => list.map((x, i) => (i === 0 || dayKey(x.startedAt) !== dayKey(list[i - 1].startedAt) ? dateShort(x.startedAt) : null));
    const labels = xLabels(recent);
    const durOf = (x) => (x.outcome === 'running' ? (Date.now() - toMs(x.startedAt)) / 60_000 : x.durationMin);
    const noSessions = recent.length ? null : empty('No sessions yet', 'Charts fill in as the runner finishes sessions.', 'chart');

    // Duration per session, coloured by outcome (status colours, always with the legend).
    const present = [...new Set(recent.map((x) => outcomeOf(x).mark))];
    // Emphasis: OK sessions in the quiet series blue, problems in amber and red (validated for CVD in both modes).
    const MARK_LABEL = { good: 'OK', warning: 'No progress', critical: 'Failed, hung or timed out', neutral: 'Aborted, usage limit or unknown', running: 'Running' };
    // The running session's tooltip reads the current snapshot (its turns), not the one this chart was built from.
    const durRows = (x) => { const y = (x.outcome === 'running' && liveSessionView(x.id)) || x; return [[dur(durOf(y)), outcomeOf(y).label.toLowerCase(), `m-${outcomeOf(y).mark}`], [int(y.turns), 'turns'], [plural(y.commits ?? 0, 'commit'), '']]; };
    let durChart = null;
    chartCard(host, {
      id: 'duration', title: 'Session length', sub: recent.length ? `Last ${plural(recent.length, 'session')}, coloured by outcome` : '', emptyState: noSessions,
      legend: ['good', 'warning', 'critical', 'neutral', 'running'].filter((k) => present.includes(k)).map((k) => legendItem(`m-${k}`, MARK_LABEL[k])),
      draw: (b) => { durChart = columnChart(b, {
        label: 'Session length per session', fmt: (v) => dur(v), fkey: 'chart:duration',
        data: recent.map((x, i) => ({ value: durOf(x), cls: `m-${outcomeOf(x).mark}`, x: labels[i], title: sessTitle(x), rows: x.outcome === 'running' ? () => durRows(x) : durRows(x) })),
      }); },
      table: { cols: ['Session', 'Outcome', 'Length', 'Turns'], rows: [...recent].reverse().map((x) => [sessTitle(x), outcomeOf(x).label, x.outcome === 'running' ? h('span', { data: { since: x.startedAt } }, clock(Date.now() - toMs(x.startedAt))) : dur(durOf(x)), x.outcome === 'running' ? liveCell(x, 'turns') : int(x.turns)]) },
    });
    const liveIdx = recent.findIndex((x) => x.outcome === 'running');
    if (durChart && liveIdx >= 0) {
      const x = recent[liveIdx];
      S.tickers.set('charts', () => {
        if (S.tab === 'analytics' && !durChart.set(liveIdx, durOf(x))) { invalidate('charts'); renderAnalytics(); } // outgrew the axis
      });
    }

    const fin = recent.filter((x) => x.outcome !== 'running');
    const finLabels = xLabels(fin);
    const costKnown = fin.filter((x) => Number.isFinite(x.costUsd));
    chartCard($('#c-cost'), {
      id: 'cost', title: 'Cost per session', sub: costKnown.length ? `API-equivalent · ${money(sum(costKnown.map((x) => x.costUsd)))} across these ${costKnown.length}` : 'API-equivalent',
      emptyState: fin.length && costKnown.length ? null : empty('No cost data yet', 'Sessions report an API-equivalent cost when they finish with a result.', 'chart'),
      draw: (b) => columnChart(b, {
        label: 'API-equivalent cost per session', cls: 's4', fmt: (v) => money(v, v && v < 10 ? 1 : 0),
        data: fin.map((x, i) => ({ value: x.costUsd ?? 0, x: finLabels[i], title: sessTitle(x), rows: [[Number.isFinite(x.costUsd) ? money(x.costUsd) : 'no data', 'API-equivalent'], [dur(x.durationMin), outcomeOf(x).label.toLowerCase()]] })),
      }),
      table: { cols: ['Session', 'Cost', 'Length'], rows: [...fin].reverse().map((x) => [sessTitle(x), money(x.costUsd), dur(x.durationMin)]) },
    });

    chartCard($('#c-commits'), {
      id: 'commits', title: 'Commits per session', sub: fin.length ? `${int(sum(fin.map((x) => x.commits ?? 0)))} commits across these ${fin.length}` : '',
      emptyState: fin.length ? null : empty('No finished sessions yet', '', 'commit'),
      draw: (b) => columnChart(b, {
        label: 'Commits per session', cls: 's3',
        data: fin.map((x, i) => ({ value: x.commits ?? 0, x: finLabels[i], title: sessTitle(x), rows: [[plural(x.commits ?? 0, 'commit'), ''], x.ticked?.length ? [plural(x.ticked.length, 'criterion', 'criteria'), 'ticked'] : null, [shortHash(x.headAfter) || '—', 'HEAD after']] })),
      }),
      table: { cols: ['Session', 'Commits', 'Ticked'], rows: [...fin].reverse().map((x) => [sessTitle(x), int(x.commits ?? 0), int(x.ticked?.length ?? 0)]) },
    });

    // Tool usage across the last 20 finished sessions that report tool counts (a running one's keep changing).
    const withTools = all.filter((x) => x.outcome !== 'running' && x.tools && Object.keys(x.tools).length).slice(-20);
    const counts = {};
    for (const x of withTools) for (const [k, v] of Object.entries(x.tools)) counts[k] = (counts[k] ?? 0) + (Number(v) || 0);
    const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const top = ranked.slice(0, 9), rest = sum(ranked.slice(9).map(([, v]) => v));
    if (rest) top.push(['Other', rest]);
    const total = sum(ranked.map(([, v]) => v));
    chartCard($('#c-tools'), {
      id: 'tools', title: 'Tool usage', sub: withTools.length ? `${int(total)} calls across the last ${plural(withTools.length, 'session')}` : '',
      emptyState: top.length ? null : empty('No tool counts yet', 'They appear once sessions stream transcripts.', 'terminal'),
      draw: (b) => hbars(b, top.map(([k, v]) => ({ label: k, value: v, share: v / total }))),
      table: { cols: ['Tool', 'Calls', 'Share'], rows: top.map(([k, v]) => [k, int(v), pct(v / total)]) },
    });
  });

  // The last 14 days, one metric at a time (one axis). Today's figures grow while a session runs: the chart is
  // keyed on its days and moves the bars in place; the table view (no focusable parts) rebuilds on change.
  const days = snap.stats.perDay;
  const metric = PER_DAY[S.perDayMetric] ?? PER_DAY.sessions;
  const asTable = S.tables.has('days');
  section('days', [days.map((d) => d.day), width, S.perDayMetric, asTable, asTable ? days : null], () => {
    S.charts.days = null;
    const today = dayKey(Date.now());
    const dayRows = (day) => { const d = S.snap.stats.perDay.find((x) => x.day === day) ?? {}; return [[plural(d.sessions ?? 0, 'session'), ''], [dur(d.minutes), 'of work'], [plural(d.commits ?? 0, 'commit'), ''], [money(d.costUsd), 'API-equivalent']]; };
    chartCard($('#c-days'), {
      id: 'days', title: 'Last 14 days', sub: `${metric.label} per day`,
      controls: seg(Object.entries(PER_DAY).map(([k, v]) => [k, v.label.replace(' $', '')]), S.perDayMetric, (v) => { S.perDayMetric = v; store.set('perDayMetric', v); invalidate('days'); renderAnalytics(); }, 'Metric'),
      emptyState: days.length ? null : empty('No daily data yet', '', 'chart'),
      draw: (b) => { S.charts.days = columnChart(b, {
        label: `${metric.label} per day`, cls: metric.cls, fmt: metric.fmt, height: 200, fkey: 'chart:days',
        data: days.map((d) => {
          const dt = new Date(`${d.day}T12:00`);
          return {
            value: metric.get(d) ?? 0, strong: d.day === today,
            x: dt.getDate() === 1 || d === days[0] ? dt.toLocaleDateString([], { month: 'short', day: 'numeric' }) : String(dt.getDate()),
            title: d.day === today ? `Today · ${dt.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}` : dt.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }),
            rows: () => dayRows(d.day),
          };
        }),
      }); },
      table: { cols: ['Day', 'Sessions', 'Hours', 'Commits', 'API-equivalent'], rows: [...days].reverse().map((d) => [d.day, int(d.sessions), ((d.minutes ?? 0) / 60).toFixed(1), int(d.commits), money(d.costUsd)]) },
    });
  });
  if (S.charts.days && !days.every((d, i) => S.charts.days.set(i, metric.get(d) ?? 0))) { invalidate('days'); renderAnalytics(); return; }
  updateLiveCells($('#panel-analytics'));
  renderHistory();
}
/** A figure of the running session that changes on every snapshot: updateLiveCells rewrites it in place. */
const liveCell = (x, field) => h('span', { data: { live: x.id, field } }, int(x[field]));
function updateLiveCells(root) {
  for (const el of $$('[data-live]', root)) {
    const y = liveSessionView(el.dataset.live);
    if (y) el.textContent = int(y[el.dataset.field]);
  }
}

function hbars(host, rows) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  put(host, h('ul', { class: 'hbars' }, rows.map((r) => h('li', {
    class: 'hbar', tabindex: 0, 'aria-label': `${r.label}: ${int(r.value)} calls, ${pct(r.share)}`,
    on: {
      pointerenter: (e) => { const b = e.currentTarget.getBoundingClientRect(); showTip(b.left + b.width / 2, b.top, r.label, [[int(r.value), 'calls'], [pct(r.share), 'of all calls']]); },
      focus: (e) => { const b = e.currentTarget.getBoundingClientRect(); showTip(b.left + b.width / 2, b.top, r.label, [[int(r.value), 'calls'], [pct(r.share), 'of all calls']]); },
      pointerleave: hideTip, blur: hideTip,
    },
  }, h('span', { class: 'hbar-l mono' }, r.label), h('span', { class: 'hbar-track' }, h('span', { class: 'hbar-fill', style: { '--p': (r.value / max).toFixed(4) } })), h('span', { class: 'hbar-v num' }, int(r.value))))));
}

function renderKpis() {
  const snap = S.snap;
  section('kpis', [snap.stats, snap.sessions.length, snap.sessions.at(-1)?.id, snap.criteria.tickedSinceReview, $('#panel-analytics').clientWidth], () => {
    const fin = finishedSessions();
    const last20 = fin.slice(-20);
    // The server's figure covers every known session (the snapshot carries only the latest): the last 20 that
    // ended on their own (data.ts `judged`). Older servers don't send it: count the sessions on hand instead.
    const R = snap.stats.recent;
    const fromServer = Boolean(R && Number.isFinite(R.judged) && Number.isFinite(R.ok));
    const judgedN = fromServer ? R.judged : last20.filter((x) => x.outcome !== 'unknown').length;
    const ok = fromServer ? R.ok : last20.filter((x) => x.outcome === 'ok').length;
    const rate = fromServer ? (Number.isFinite(R.okRate) ? R.okRate : null) : judgedN ? ok / judgedN : snap.stats.week.okRate;
    const rateTitle = fromServer ? 'OK sessions among the last 20 that ended on their own. Running, unknown, usage-limit and aborted sessions are left out.' : undefined;
    // Averaged over the sessions that report a cost (data.ts avgCostUsd), so sessions without cost data don't dilute it.
    const perSession = (b) => (Number.isFinite(b.avgCostUsd) ? ` · ${money(b.avgCostUsd)} a session` : '');
    const durs = last20.map((x) => x.durationMin).filter(Number.isFinite);
    const avg = durs.length ? sum(durs) / durs.length : null;
    const weekAgo = Date.now() - 7 * 86_400_000;
    const tickedWeek = fin.filter((x) => toMs(x.startedAt) >= weekAgo).flatMap((x) => x.ticked ?? []);
    const per = snap.stats.perDay;
    const series = (f) => per.map(f);
    const T = snap.stats.today, Wk = snap.stats.week;
    // Sparklines are drawn after layout, at the tile's measured width.
    const sparks = [];
    const tile = (label, value, sub, spark, tone, title) => {
      const slot = spark ? h('div', { class: 'kpi-spark' }) : null;
      if (spark) sparks.push([slot, ...spark]);
      return h('div', { class: `kpi${tone ? ` tone-${tone}` : ''}`, title },
        h('p', { class: 'label' }, label), h('p', { class: 'kpi-v' }, value), h('p', { class: 'kpi-sub' }, sub), slot);
    };
    put($('#kpis'), 
      tile('Sessions today', int(T.sessions), `${dur(T.minutes)} of work`, [series((d) => d.sessions ?? 0), 's1']),
      tile('Success rate', rate === null || rate === undefined ? '—' : pct(rate), judgedN ? `${ok} of the last ${judgedN} ok` : fromServer ? 'no session has ended on its own yet' : 'no finished sessions', null, rate !== null && rate !== undefined && rate < 0.6 ? 'warn' : null, rateTitle),
      tile('Commits today', int(T.commits), `${int(Wk.commits)} in 7 days`, [series((d) => d.commits ?? 0), 's3']),
      tile('Spend today', money(T.costUsd), `API-equivalent${perSession(T)}`, [series((d) => d.costUsd ?? 0), 's4'], null, 'API-equivalent: what these tokens would cost on the API. Runner sessions use the subscription login, not per-token billing. The per-session figure averages the sessions that report a cost.'),
      tile('Spend · 7 days', money(Wk.costUsd, 0), `API-equivalent${perSession(Wk)}`, null, null, 'API-equivalent: what these tokens would cost on the API. The per-session figure averages the sessions that report a cost.'),
      tile('Average session', avg === null ? '—' : dur(avg), durs.length ? `median ${dur(median(durs))} · last ${durs.length}` : 'no finished sessions'),
      tile('Ticked this week', int(new Set(tickedWeek).size), `${int(snap.criteria.tickedSinceReview.length)} since the last review`, null, null, [...new Set(tickedWeek)].join('\n')));
    for (const [slot, values, cls] of sparks) add(slot, [sparkline(values, cls, Math.max(48, slot.clientWidth))]);
  });
}

const HISTORY_FILTERS = [['all', 'All'], ['ok', 'OK'], ['problems', 'Problems'], ['review', 'Reviews']];
function renderHistoryTools() {
  const host = $('#history-tools');
  const search = h('input', { type: 'search', class: 'tl-search', placeholder: 'Search summaries', 'aria-label': 'Search sessions', value: S.historyQuery, on: { input: debounce((e) => { S.historyQuery = e.target.value.trim(); S.historyLimit = 25; renderHistory(); }, 140) } });
  const draw = () => put(host, seg(HISTORY_FILTERS, S.historyFilter, (v) => { S.historyFilter = v; S.historyLimit = 25; draw(); renderHistory(); }, 'Filter sessions'), h('label', { class: 'tl-search-wrap' }, icon('search'), search));
  draw();
}
function renderHistory() {
  const snap = S.snap;
  // The running session by identity only (sessionsKey): its Length ticks from startedAt, its turns are a live cell.
  section('history', [sessionsKey(snap.sessions), S.historyFilter, S.historyQuery, S.historyLimit, [...S.expanded]], () => {
    const all = snap.sessions.map((x, i) => ({ ...x, ord: i + 1 })).reverse();
    const q = S.historyQuery.toLowerCase();
    const rows = all.filter((x) => {
      if (S.historyFilter === 'ok' && x.outcome !== 'ok') return false;
      if (S.historyFilter === 'problems' && ['ok', 'running', 'unknown'].includes(x.outcome)) return false;
      if (S.historyFilter === 'review' && !(x.kind ?? []).some((k) => k.startsWith('review'))) return false;
      return !q || `${x.summary} ${(x.kind ?? []).join(' ')} ${(x.ticked ?? []).join(' ')} ${x.headAfter ?? ''}`.toLowerCase().includes(q);
    });
    const host = $('#history');
    if (!all.length) { put(host, empty('No sessions yet', 'Finished sessions appear here.', 'clock')); return; }
    const shown = rows.slice(0, S.historyLimit);
    const body = h('tbody');
    for (const x of shown) {
      const open = S.expanded.has(x.id);
      const toggle = () => { if (S.expanded.has(x.id)) S.expanded.delete(x.id); else S.expanded.add(x.id); renderHistory(); };
      body.append(h('tr', { class: `row${open ? ' open' : ''}`, on: { click: (e) => { if (!e.target.closest('button, a')) toggle(); } } },
        h('td', null, h('div', { class: 'c-when' }, h('button', { type: 'button', class: 'disclose', 'data-fk': `disclose:${x.id}`, 'aria-expanded': String(open), 'aria-label': `${open ? 'Hide' : 'Show'} the summary of session ${x.n ?? x.ord}`, on: { click: toggle } }, icon('chevRight')),
          h('span', { title: absTime(x.startedAt) }, whenShort(x.startedAt)))),
        h('td', { class: 'c-n' }, h('span', { class: 'n' }, x.n ? `s${x.n}` : `#${x.ord}`), agentChip(x), h('span', { class: 'kinds' }, kindBadges(x.kind, true))),
        h('td', null, outcomeBadge(x)),
        h('td', { class: 'r num' }, x.outcome === 'running' ? h('span', { data: { since: x.startedAt } }, clock(Date.now() - toMs(x.startedAt))) : dur(x.durationMin)),
        h('td', { class: 'r num hide-sm' }, x.outcome === 'running' ? liveCell(x, 'turns') : int(x.turns)),
        h('td', { class: 'r num' }, int(x.commits)),
        h('td', { class: 'r num hide-sm' }, money(x.costUsd)),
        h('td', { class: 'r num hide-md' }, x.ticked?.length ? h('span', { class: 'ok-t' }, int(x.ticked.length)) : h('span', { class: 'muted-t' }, '0')),
        h('td', { class: 'r c-act' }, x.transcriptFile ? fk(iconBtn('external', 'Open transcript', () => openTranscript(x), { cls: 'sm' }), `tx:${x.id}`) : null)));
      if (open) body.append(h('tr', { class: 'row-detail' }, h('td', { colspan: 9 }, sessionDetail(x))));
    }
    put(host, 
      h('div', { class: 'table-wrap' }, h('table', { class: 'tbl history' },
        h('thead', null, h('tr', null, h('th', null, 'Started'), h('th', null, 'Session'), h('th', null, 'Outcome'), h('th', { class: 'r' }, 'Length'), h('th', { class: 'r hide-sm' }, 'Turns'), h('th', { class: 'r' }, 'Commits'), h('th', { class: 'r hide-sm' }, 'Cost'), h('th', { class: 'r hide-md' }, 'Ticked'), h('th', { class: 'r' }, h('span', { class: 'sr-only' }, 'Transcript')))),
        body)),
      h('div', { class: 'table-foot' },
        h('span', { class: 'muted-t' }, rows.length === all.length ? plural(all.length, 'session') : `${int(rows.length)} of ${plural(all.length, 'session')}`),
        rows.length > shown.length ? fk(btn(`Show ${Math.min(25, rows.length - shown.length)} more`, { size: 'sm', tone: 'ghost', onClick: () => { S.historyLimit += 25; renderHistory(); } }), 'history-more') : null),
      rows.length ? null : empty('No sessions match', 'Try another filter or search.', 'search'));
  });
}
/** What a session changed: its commits and files (GET /api/changes), loaded once when its row is first opened. */
const changesCache = new Map(); // "from..to" -> result | 'loading' | Error
function sessionRange(x) {
  const list = S.snap?.sessions ?? [];
  const i = list.findIndex((s) => s.id === x.id);
  const to = x.headAfter ?? (i >= 0 ? list.slice(i + 1).find((s) => s.headBefore)?.headBefore : undefined);
  return x.headBefore && to && x.headBefore !== to ? [x.headBefore, to] : null;
}
function sessionChangesView(x) {
  const range = sessionRange(x);
  if (!range) return x.commits ? null : h('p', { class: 'changes-none muted-t' }, 'No commits.');
  const key = range.join('..');
  const got = changesCache.get(key);
  if (got === undefined) {
    changesCache.set(key, 'loading');
    api(`/api/changes?from=${range[0]}&to=${range[1]}`).then((r) => changesCache.set(key, r), (e) => changesCache.set(key, e)).finally(() => { invalidate('history'); renderHistory(); });
  }
  if (got === undefined || got === 'loading') return h('p', { class: 'changes-load muted-t' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), ' Loading what it changed…');
  if (got instanceof Error) return h('p', { class: 'muted-t' }, `Changes unavailable: ${got.message}`);
  if (!got.commits.length) return h('p', { class: 'changes-none muted-t' }, 'No commits on main from this session.');
  return h('details', { class: 'changes' },
    h('summary', null, h('span', { class: 'label' }, 'What it changed'), ' ',
      h('span', { class: 'muted-t' }, `${plural(got.commits.length, 'commit')} · ${plural(got.files, 'file')} · `),
      h('span', { class: 'ok-t num' }, `+${int(got.add)}`), ' ', h('span', { class: 'bad-t num' }, `−${int(got.del)}`)),
    h('ol', { class: 'change-list' }, got.commits.map((c) => h('li', null,
      h('div', { class: 'change-h' }, h('span', { class: 'mono muted-t' }, c.hash), ' ', h('span', null, oneLine(c.subject, 160))),
      c.files.length ? h('ul', { class: 'change-files' }, c.files.slice(0, 40).map((f) => h('li', null,
        h('span', { class: 'mono' }, f.path), ' ',
        f.add === null ? h('span', { class: 'muted-t' }, 'binary') : [h('span', { class: 'ok-t num' }, `+${f.add}`), ' ', h('span', { class: 'bad-t num' }, `−${f.del}`)])),
        c.files.length > 40 ? h('li', { class: 'muted-t' }, `and ${c.files.length - 40} more`) : null) : null))),
    got.truncated ? h('p', { class: 'muted-t' }, 'Showing the latest 60 commits.') : null);
}

function sessionDetail(x) {
  // A running session's tokens and tool counts change on every snapshot: the Live tab shows them as they happen.
  const running = x.outcome === 'running';
  const toolTop = running ? [] : Object.entries(x.tools ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 6);
  return h('div', { class: 'detail' },
    h('div', { class: 'detail-main' }, x.summary ? md(x.summary, S.historyQuery) : h('p', { class: 'muted-t' }, running ? 'Still running: the summary is recorded when it ends. Live figures are on the Live tab.' : 'No summary recorded.'),
      running ? null : sessionChangesView(x)),
    h('dl', { class: 'detail-side kvs' },
      x.endedAt ? kv('Ended', h('span', { title: absTime(x.endedAt) }, whenShort(x.endedAt))) : null,
      x.headBefore || x.headAfter ? kv('HEAD', h('span', { class: 'mono' }, shortHash(x.headBefore) || '?', ' → ', shortHash(x.headAfter) || '?')) : null,
      x.model ? kv('Agent', `${AGENT[agentOf(x)]} · ${modelLabel(x.model)}${x.effort ? ` · ${x.effort}` : ''}`) : null,
      x.why ? kv('Why', `${x.role ?? ''}${x.role ? ': ' : ''}${x.why}`) : null,
      x.handoffOk !== undefined ? kv('Handoff', x.handoffOk ? h('span', { class: 'ok-t' }, 'ok') : h('span', { class: 'bad-t' }, 'not ok')) : null,
      x.usage?.output && !running ? kv('Tokens', `${compact(x.usage.output)} out · ${compact((x.usage.cacheRead ?? 0) + (x.usage.input ?? 0) + (x.usage.cacheCreate ?? 0))} in`) : null,
      x.steered?.length ? kv('Steering', plural(x.steered.length, 'message')) : null,
      toolTop.length ? kv('Tools', h('span', { class: 'tool-list' }, toolTop.map(([k, v]) => h('span', null, toolChip(k), h('span', { class: 'num muted-t' }, ` ${v}`))))) : null,
      x.ticked?.length ? kv('Ticked', h('ul', { class: 'mini-list' }, x.ticked.map((k) => h('li', { class: 'ok-t' }, oneLine(k, 160))))) : null,
      x.workedUnmet?.length ? kv('Worked, unmet', h('ul', { class: 'mini-list' }, x.workedUnmet.map((k) => h('li', null, oneLine(k, 160))))) : null,
      x.transcriptFile ? h('div', { class: 'detail-act' }, fk(btn('Open transcript', { size: 'sm', icon: 'external', onClick: () => openTranscript(x) }), `dtx:${x.id}`)) : null));
}

// ==== roadmap ======================================================================================

function msTone(m) {
  const st = String(m.status ?? '').toLowerCase();
  if (m.active || /^active/.test(st)) return 'accent';
  if (/done|complete|passed|verified|✅/.test(st) || (m.total && m.met === m.total)) return 'ok';
  if (/block/.test(st)) return 'bad';
  if (/progress|partial/.test(st) || m.met > 0) return 'partial';
  return 'muted';
}

function renderRoadmap() {
  const snap = S.snap; if (!snap) return;
  const { roadmap: rm, criteria: cr } = snap;
  const c = ctx();
  section('gates', rm.gates, () => {
    put($('#gates'), ...(rm.gates.length ? rm.gates.map((g) => h('article', { class: `card gate${g.passed ? ' passed' : ''}` },
      h('div', { class: 'gate-h' }, h('span', { class: 'label' }, `Gate ${g.id}`), g.passed ? badge('Passed', 'ok', 'check') : badge(`${g.milestonesDone}/${g.milestonesTotal} milestones`, 'muted')),
      h('h3', { class: 'gate-name' }, g.name),
      h('div', { class: 'gate-big' }, h('span', { class: 'gate-n' }, int(g.met)), h('span', { class: 'gate-of' }, `/ ${int(g.total)} criteria`), h('span', { class: 'grow' }), h('span', { class: 'gate-pct num' }, pct(g.total ? g.met / g.total : 0))),
      meter(g.met, g.total, g.passed ? 'ok' : 'accent', `${g.name}: ${g.met} of ${g.total} criteria met`),
      h('div', { class: 'gate-foot' },
        h('span', { class: 'muted-t' }, `Exit criteria ${g.exitMet}/${g.exitTotal}`),
        h('span', { class: 'pips', 'aria-hidden': 'true' }, g.milestones.map((m) => h('span', { class: `pip tone-${msTone(m)}`, title: `${m.id} ${m.title}: ${m.status} (${m.met}/${m.total})` }))))))
      : [h('article', { class: 'card' }, empty('No roadmap data', 'The server reads docs/ROADMAP.md; nothing came back.', 'map'))]));
  });

  section('review', [cr.missionsSinceReview, cr.reviewEvery, cr.tickedSinceReview, cr.reviewBase, c.f['review-next'], S.busy.has('review-next'), c.alive, c.modern], () => {
    const every = cr.reviewEvery, n = cr.missionsSinceReview, ticked = cr.tickedSinceReview;
    const due = every > 0 && n >= every && ticked.length > 0;
    const left = every > 0 ? Math.max(0, every - n) : null;
    put($('#review-card'), 
      cardHead('Independent review', c.f['review-next'] ? badge('Queued for the next session', 'info') : ctlBtn('review-next', c)),
      h('div', { class: 'review' },
        h('div', { class: 'ring-wrap' }, ring(n, every || 1, due ? 'info' : 'accent', 76), h('span', { class: 'ring-t' }, h('strong', null, int(n)), h('span', null, every ? `of ${every}` : 'reviews off'))),
        h('div', { class: 'review-main' },
          h('p', { class: 'review-title' }, every === 0 ? 'Reviews are off (reviewEvery 0)' : due ? 'A review runs at the next session boundary' : ticked.length ? `Review in ${plural(left, 'mission session')}` : `${plural(n, 'mission session')} since the last review; a review needs a ticked criterion`),
          h('p', { class: 'muted-t' }, `Every ${every || '—'} mission sessions that ticked something, a fresh session reproduces the evidence and unticks what doesn't hold.${cr.reviewBase ? ' ' : ''}`, cr.reviewBase ? ['From ', h('code', { class: 'hash' }, shortHash(cr.reviewBase)), '.'] : null),
          ticked.length ? h('div', null, h('p', { class: 'label sub-label' }, `Ticked since the last review · ${ticked.length}`), h('ul', { class: 'mini-list' }, ticked.map((k) => h('li', null, icon('check', 'ok-t'), oneLine(k, 200))))) : null)));
  });

  section('stuck', [cr.stuck, cr.attempts, cr.threshold, c.f['forget-stuck'], S.busy.has('forget-stuck'), c.alive, c.modern], () => {
    const watching = Object.entries(cr.attempts).filter(([k]) => !cr.stuck.some((x) => x.key === k)).sort((a, b) => b[1] - a[1]);
    const row = (key, n, stuck) => h('li', { class: `stuck-row${stuck ? ' is-stuck' : ''}` },
      h('div', { class: 'stuck-h' }, h('span', { class: 'stuck-k' }, oneLine(key, 220)), h('span', { class: 'num stuck-n' }, `${n}/${cr.threshold}`)),
      meter(n, cr.threshold, stuck ? 'warn' : 'muted', `${n} of ${cr.threshold} attempts`));
    put($('#stuck-card'), 
      cardHead('Stuck criteria', c.f['forget-stuck'] ? badge('Clears at the next boundary', 'info') : ctlBtn('forget-stuck', c)),
      h('p', { class: 'muted-t card-lead' }, `A criterion worked on in ${cr.threshold} sessions without being met gets a "change the approach or reassess" note in the next prompt.`),
      cr.stuck.length || watching.length
        ? h('ul', { class: 'stuck-list' }, cr.stuck.map((x) => row(x.key, x.attempts, true)), watching.map(([k, n]) => row(k, n, false)))
        : empty('Nothing stuck', 'No open criterion has been worked on without progress.', 'check'));
  });

  section('criteria', [rm.activeCriteria, rm.active, cr.threshold, S.hideMet, rm.gates.map((g) => g.milestones.filter((m) => m.active))], () => {
    const list = rm.activeCriteria;
    const active = rm.gates.flatMap((g) => g.milestones).find((m) => m.active || m.id === rm.active);
    const met = list.filter((x) => x.ticked).length;
    const openP = (p) => list.filter((x) => !x.ticked && x.priority === p).length;
    const order = { P0: 0, P1: 1, P2: 2 };
    const sorted = [...list].sort((a, b) => Number(a.ticked) - Number(b.ticked) || (order[a.priority] ?? 3) - (order[b.priority] ?? 3));
    const shown = S.hideMet ? sorted.filter((x) => !x.ticked) : sorted;
    put($('#criteria-card'), 
      h('header', { class: 'card-h' },
        h('div', { class: 'card-h-main' }, h('h2', { class: 'label' }, 'Active milestone'), h('p', { class: 'card-title' }, active ? [h('span', { class: 'mono' }, active.id), ' ', active.title] : rm.active ?? 'None')),
        h('div', { class: 'card-h-right' },
          list.length ? h('span', { class: 'muted-t num' }, `${met}/${list.length} met`) : null,
          openP('P0') ? badge(`${openP('P0')} open P0`, 'bad') : null, openP('P1') ? badge(`${openP('P1')} open P1`, 'warn') : null,
          h('label', { class: 'switch-l' }, h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: S.hideMet, on: { change: (e) => { S.hideMet = e.target.checked; store.set('hideMet', S.hideMet); renderRoadmap(); } } }), 'Hide met'))),
      list.length ? meter(met, list.length, 'accent', `${met} of ${list.length} criteria met`) : null,
      shown.length ? h('ul', { class: 'crit-list' }, shown.map((x) => {
        const stuck = !x.ticked && x.attempts >= cr.threshold;
        return h('li', { class: `crit${x.ticked ? ' met' : ''}${stuck ? ' is-stuck' : ''}` },
          h('span', { class: `crit-box${x.ticked ? ' on' : ''}`, 'aria-label': x.ticked ? 'Met' : 'Open', role: 'img' }, x.ticked ? icon('check') : null),
          h('div', { class: 'crit-main' }, h('div', { class: 'crit-text' }, inline(x.text)),
            h('div', { class: 'crit-tags' },
              x.priority ? h('span', { class: `pchip p-${x.priority.toLowerCase()}` }, x.priority) : null,
              x.tag ? h('span', { class: 'tag' }, x.tag) : null,
              x.attempts && !x.ticked ? h('span', { class: stuck ? 'tag tag-warn' : 'tag' }, stuck ? `stuck · ${plural(x.attempts, 'attempt')}` : plural(x.attempts, 'attempt')) : null)));
      })) : empty(list.length ? 'Every criterion is met' : 'No criteria listed', list.length ? 'Toggle "Hide met" to see them.' : 'The active milestone has no tagged criteria in ROADMAP.', 'check'));
  });

  section('milestones', rm.gates, () => {
    put($('#milestones-card'), cardHead('Milestones'),
      rm.gates.length ? rm.gates.map((g) => h('div', { class: 'ms-gate' },
        h('p', { class: 'label sub-label' }, `Gate ${g.id} · ${g.name}`),
        h('ul', { class: 'ms-grid' }, g.milestones.map((m) => h('li', { class: `ms tone-${msTone(m)}${m.active ? ' active' : ''}` },
          h('div', { class: 'ms-h' }, h('span', { class: 'mono ms-id' }, m.id), h('span', { class: 'ms-status' }, m.active ? 'Active' : m.status)),
          h('p', { class: 'ms-title', title: m.title }, m.title),
          h('div', { class: 'ms-foot' }, meter(m.met, m.total, msTone(m) === 'ok' ? 'ok' : msTone(m) === 'muted' ? 'muted' : 'accent'), h('span', { class: 'num muted-t' }, `${m.met}/${m.total}`)))))))
        : empty('No milestones', '', 'map'));
  });
}

// ==== repo and machine =============================================================================

function renderSystem() {
  const snap = S.snap; if (!snap) return;
  const { git, server, status } = snap;
  section('repo', git, () => {
    if (!git.head) { put($('#repo-card'), cardHead('Repository'), empty('No git information', 'The server could not read the repository (git missing, or not a checkout).', 'branch')); return; }
    put($('#repo-card'), 
      cardHead('Repository', git.branch ? h('span', { class: 'chip mono' }, icon('branch'), git.branch) : null),
      h('div', { class: 'repo-head' },
        h('button', { type: 'button', class: 'hash-btn mono', title: 'Copy the HEAD hash', on: { click: () => copy(git.head, 'HEAD hash copied') } }, shortHash(git.head) || '—'),
        h('span', { class: 'repo-subj' }, git.headSubject || '—')),
      h('div', { class: 'chips' },
        git.ahead ? badge(`${git.ahead} ahead (unpushed)`, 'warn') : null, git.behind ? badge(`${git.behind} behind`, 'warn') : null,
        !git.ahead && !git.behind ? badge('In sync with origin', 'ok', 'check') : null,
        badge(git.dirty.length ? `${plural(git.dirty.length, 'changed file')}` : 'Clean tree', git.dirty.length ? 'info' : 'muted')),
      git.dirty.length ? h('div', null, h('p', { class: 'label sub-label' }, 'Work in progress'),
        h('ul', { class: 'files' }, git.dirty.slice(0, 40).map((d) => h('li', null, h('span', { class: `fstat fs-${fileTone(d.status)}`, title: d.status }, d.status.trim() || '?'), h('span', { class: 'mono fpath', title: d.path }, d.path)))),
        git.dirty.length > 40 ? h('p', { class: 'muted-t' }, `and ${git.dirty.length - 40} more`) : null) : null,
      h('p', { class: 'label sub-label' }, 'Recent commits'),
      git.recent.length ? h('ul', { class: 'commits' }, git.recent.slice(0, 12).map((cm) => h('li', null,
        h('button', { type: 'button', class: 'hash-btn mono', title: 'Copy hash', on: { click: () => copy(cm.hash, 'Hash copied') } }, shortHash(cm.hash)),
        h('span', { class: 'commit-subj', title: cm.subject }, cm.subject), timeAgo(cm.at)))) : h('p', { class: 'muted-t' }, 'No commits listed.'));
  });

  const st = ctx(snap).st; // only the live runner's own state (a dead or foreign one's would mislead)
  const outTail = snap.runner.outTail ?? [];
  section('machine', [server, snap.runner.alive, snap.runner.lockPid, st?.pid, st?.startedAt, st?.sessionsDone, st?.failures, st?.missionsLimit, snap.runner.startedByDashboard, outTail, Math.floor(Date.now() / 30_000)], () => {
    put($('#machine-card'), 
      cardHead('Machine'),
      h('div', { class: 'machine' },
        h('div', { class: 'mach' },
          h('div', { class: 'mach-h' }, icon('server'), h('span', null, 'Test server'), h('span', { class: 'grow' }), server.running ? badge('Running', 'ok') : badge('Stopped', 'muted')),
          h('dl', { class: 'kvs' },
            kv('Process', server.pid ? h('span', { class: 'mono' }, `pid ${server.pid}`) : '—'),
            kv('Players online', h('span', null, icon('users', 'inl'), server.players && server.players !== '0' ? server.players : 'nobody')),
            kv('As of', server.playersAt ? timeAgo(server.playersAt) : '—'))),
        h('div', { class: 'mach' },
          h('div', { class: 'mach-h' }, icon('terminal'), h('span', null, 'Runner process'), h('span', { class: 'grow' }), snap.runner.alive ? badge('Alive', 'ok') : badge('Not running', 'muted')),
          h('dl', { class: 'kvs' },
            kv('Process', snap.runner.lockPid ? h('span', { class: 'mono' }, `pid ${snap.runner.lockPid}${snap.runner.startedByDashboard ? ' · started here' : ''}`) : '—'),
            st ? kv('Up since', h('span', { title: absTime(st.startedAt) }, `${whenShort(st.startedAt)} · ${durMs(Date.now() - toMs(st.startedAt))}`)) : null,
            st ? kv('Heartbeat', timeAgo(st.updatedAt)) : null,
            st ? kv('Sessions', `${int(st.sessionsDone)} done${st.missionsLimit ? ` of ${st.missionsLimit}` : ''}${st.failures ? ` · ${plural(st.failures, 'failure')} in a row` : ''}`) : null),
          // stdout/stderr of runners started from here: the only trace of one that failed before writing its state
          outTail.length ? h('details', { class: 'mach-out' }, h('summary', null, 'Output of runners started from here'), h('pre', { class: 'mach-pre' }, outTail.slice(-15).join('\n'))) : null)));
  });

  section('status', status, () => {
    const kb = status.sizeKb ?? 0;
    put($('#status-card'), 
      cardHead('docs/STATUS.md', h('span', { class: 'muted-t' }, status.updatedAt ? ['updated ', timeAgo(status.updatedAt)] : null),
        h('span', { class: 'size' }, meter(kb, 12, kb > 11 ? 'bad' : kb > 9 ? 'warn' : 'muted', `${kb} of 12 KB`), h('span', { class: 'num muted-t' }, `${kb.toFixed(1)} / 12 KB`))),
      h('div', { class: 'status-grid copy-code' },
        h('section', null, h('p', { class: 'label sub-label' }, 'Next action'), status.nextAction ? md(status.nextAction) : h('p', { class: 'muted-t' }, 'No "Next action" section found.')),
        h('section', null, h('p', { class: 'label sub-label' }, 'Mission charter'), status.charter ? md(status.charter) : h('p', { class: 'muted-t' }, 'No charter found.'))),
      status.sections.length ? h('div', { class: 'chips sections' }, status.sections.map((sname) => h('span', { class: 'chip' }, sname))) : null);
  });

  section('alerts', [snap.alerts, S.alertsAll], () => {
    const list = [...snap.alerts].reverse();
    const shown = S.alertsAll ? list : list.slice(0, 8);
    const tone = (k) => (/block/i.test(k) ? 'bad' : /decision/i.test(k) ? 'info' : /playtest/i.test(k) ? 'accent' : 'muted');
    put($('#alerts-card'), 
      cardHead('Alerts', list.length > 8 ? btn(S.alertsAll ? 'Show fewer' : `Show all ${list.length}`, { size: 'sm', tone: 'ghost', onClick: () => { S.alertsAll = !S.alertsAll; renderSystem(); } }) : null),
      shown.length ? h('ul', { class: 'alerts' }, shown.map((a) => h('li', null,
        h('div', { class: 'alert-h' }, badge(a.kind, tone(a.kind)), h('span', { class: 'grow' }), h('span', { class: 'muted-t', title: a.at }, valid(a.at) ? whenShort(a.at) : a.at)),
        md(a.text, '', 'alert-text'))))
        : empty('No alerts', '', 'bell'));
  });

  renderLog();
}

function fileTone(st) { const t = String(st).trim(); return t.startsWith('?') ? 'new' : /D/.test(t) ? 'del' : /A/.test(t) ? 'add' : 'mod'; }
const LOG_RE = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d)\s+(.*)$/;
function logClass(msg) {
  if (/^ALERT/.test(msg)) return /\[blocked\]/i.test(msg) ? 'l-alert l-bad' : 'l-alert';
  if (/session \d+ end:/.test(msg)) return /NOT ok|TIMED OUT|HUNG|session error|aborted|failed/i.test(msg) ? 'l-end l-bad' : 'l-end';
  if (/session \d+ start/.test(msg)) return 'l-start';
  if (/runner (started|stopped|error)|stop requested|paused|resumed|^done:|usage limit/i.test(msg)) return 'l-runner';
  if (/error|failed/i.test(msg)) return 'l-bad';
  return '';
}
function renderLog() {
  const log = S.snap.log;
  section('log', [log, S.logQuery, S.logAlertsOnly], () => {
    const card = $('#log-card');
    let scroller = card.querySelector('.log-scroll');
    if (!scroller) {
      const search = h('input', { type: 'search', class: 'tl-search', placeholder: 'Filter the log', 'aria-label': 'Filter the log', on: { input: debounce((e) => { S.logQuery = e.target.value.trim(); renderLog(); }, 140) } });
      put(card, 
        cardHead('Runner log', h('span', { class: 'muted-t num', id: 'log-count' }),
          h('label', { class: 'switch-l' }, h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: S.logAlertsOnly, on: { change: (e) => { S.logAlertsOnly = e.target.checked; renderLog(); } } }), 'Alerts only'),
          h('label', { class: 'tl-search-wrap' }, icon('search'), search)),
        scroller = h('div', { class: 'log-scroll', tabindex: 0, role: 'log', 'aria-label': 'Runner log, .local/runner/status.log' }));
    }
    const q = S.logQuery.toLowerCase();
    const lines = log.filter((l) => (!S.logAlertsOnly || /ALERT|session \d+ end:.*(NOT ok|TIMED OUT|HUNG|error)|runner error/.test(l)) && (!q || l.toLowerCase().includes(q)));
    $('#log-count').textContent = lines.length === log.length ? plural(log.length, 'line') : `${lines.length} of ${log.length}`;
    keepScroll(scroller, () => {
      const out = []; let day = '';
      for (const l of lines) {
        const m = String(l).match(LOG_RE);
        if (m && m[1] !== day) { day = m[1]; out.push(h('div', { class: 'log-day' }, new Date(`${day}T12:00`).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }))); }
        out.push(m ? h('div', { class: `log-l ${logClass(m[3])}` }, h('span', { class: 'log-t' }, m[2]), h('span', { class: 'log-m' }, marks(m[3], S.logQuery)))
          : h('div', { class: 'log-l' }, h('span', { class: 'log-t' }), h('span', { class: 'log-m' }, marks(l, S.logQuery))));
      }
      put(scroller, ...(out.length ? out : [empty(log.length ? 'No lines match' : 'The log is empty', '', 'terminal')]));
    }, { bottom: true });
    if (!S.keys.logScrolled && lines.length) { S.keys.logScrolled = '1'; scroller.scrollTop = scroller.scrollHeight; }
  });
}

// ==== settings =====================================================================================

const FIELDS = [
  { key: 'sessionTimeoutMin', label: 'Session time cap', unit: 'min', help: 'Wall-clock cap on one session; it is stopped after this.' },
  { key: 'idleTimeoutMin', label: 'Hung-session watchdog', unit: 'min', help: 'A session with no stream output and no file written under artifacts/ for this long is stopped as hung.' },
  { key: 'reviewEvery', label: 'Review every', unit: 'sessions', help: 'Mission sessions between independent reviews of what was ticked. 0 turns reviews off.' },
  { key: 'stuckThreshold', label: 'Stuck threshold', unit: 'sessions', help: 'Sessions on one unmet criterion before the next prompt asks to change the approach or reassess.' },
  { key: 'maxFailures', label: 'Pause after', unit: 'failures', help: 'Failed sessions in a row before the runner pauses itself and alerts you.' },
  { key: 'quietFrom', label: 'Quiet hours from', unit: ':00', help: 'No new session starts from this hour (local time) until "Quiet hours until". Equal hours = no quiet hours. A running session is never cut.' },
  { key: 'quietTo', label: 'Quiet hours until', unit: ':00', help: 'Sessions start again at this hour; 23 → 7 spans midnight.' },
  { key: 'dailyBudgetUsd', label: 'Daily budget', unit: 'USD', help: 'No new session once today\'s API-equivalent spend reaches this (it counts against your plan\'s usage limits). 0 = no cap.' },
  { key: 'maxSessionsPerDay', label: 'Sessions per day', unit: 'max', help: 'No new session once this many started today. 0 = no cap. "Retry now" runs one anyway.' },
];
const CODEX_FIELDS = [
  { key: 'codexSharePct', label: 'Codex share target', unit: '%', help: 'Share of the last 20 sessions Codex aims for; it takes an ordinary mission only while under half of this.' },
  { key: 'codexReservePct', label: 'Codex reserve', unit: '% of week', help: 'Kept for your requests and stuck problems: routine Codex use (reviews, fallback, missions) stops when its weekly use passes 100 minus this.' },
  { key: 'codexMaxPerDay', label: 'Codex sessions per day', unit: 'max', help: 'All kinds. 0 = no Codex sessions.' },
  { key: 'codexTimeoutMin', label: 'Codex session cap', unit: 'min', help: 'Wall-clock cap on one Codex session.' },
];
const SWITCHES = [
  { key: 'claudeEnabled', label: 'Claude Code', help: 'The default engine for missions.' },
  { key: 'codexEnabled', label: 'Codex', help: 'Used selectively, within the limits below.' },
  { key: 'codexReviews', label: 'Codex reviews Claude\'s work', help: 'Independent reviews go to Codex when it has routine budget (Claude reviews Codex\'s work either way).' },
  { key: 'codexOnStuck', label: 'Codex on stuck problems', help: 'A criterion stuck for the stuck threshold gets one independent Codex investigation.' },
  { key: 'codexFallback', label: 'Codex when Claude is limited', help: 'While Claude is at its usage limit, Codex takes bounded missions within its routine budget.' },
];
const EFFORT_LABEL = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-high', max: 'Max' };

function renderSettings() {
  const snap = S.snap; if (!snap) return;
  const cfg = snap.config;
  section('config', [cfg, S.formDirty ? 'dirty' : 'clean'], () => {
    if (S.formDirty && S.keys.configBuilt) return; // keep the founder's unsaved edits on screen
    S.keys.configBuilt = '1';
    S.form = { ...cfg.effective };
    const f = S.form, d = cfg.defaults ?? {}, o = cfg.overrides ?? {};
    const foot = h('div', { class: 'form-foot' });
    const marker = (k) => h('span', { class: 'ovr', data: { k } });
    const markers = [];
    const update = () => {
      S.formDirty = Object.keys(f).some((k) => f[k] !== cfg.effective[k]);
      for (const mk of markers) {
        const k = mk.dataset.k, changed = f[k] !== cfg.effective[k];
        mk.textContent = changed ? 'unsaved' : k in o ? 'override' : d[k] !== undefined && cfg.effective[k] !== d[k] ? 'from env' : '';
        mk.className = `ovr${changed ? ' ovr-unsaved' : k in o ? ' ovr-set' : ''}`;
      }
      put(foot, 
        h('p', { class: 'hint' }, icon('clock', 'inl'), 'Applies from the next session.'),
        h('span', { class: 'grow' }),
        Object.keys(o).length ? btn('Reset to defaults', { tone: 'ghost', size: 'sm', icon: 'eraser', busy: S.busy.has('config-reset'), onClick: resetConfig }) : null,
        S.formDirty ? btn('Discard', { tone: 'ghost', size: 'sm', onClick: () => { S.formDirty = false; invalidate('config', 'configBuilt'); renderSettings(); } }) : null,
        btn('Save', { tone: 'primary', size: 'sm', icon: 'check', disabled: !S.formDirty, busy: S.busy.has('config'), onClick: saveConfig }));
    };
    S.configUpdate = update;
    const modelSel = h('select', { id: 'cfg-model', class: 'select', on: { change: (e) => { f.model = e.target.value; update(); } } },
      (cfg.models.length ? cfg.models : [f.model]).filter(Boolean).map((m) => h('option', { value: m, selected: m === f.model }, `${modelLabel(m)}${m === d.model ? ' (default)' : ''}`)));
    const effortSeg = () => seg((cfg.efforts.length ? cfg.efforts : ['low', 'medium', 'high', 'xhigh', 'max']).map((e) => [e, EFFORT_LABEL[e] ?? e]), f.effort, (v) => { f.effort = v; put(effortHost, effortSeg()); update(); }, 'Effort');
    const effortHost = h('div', null, effortSeg());
    const codexEffortSeg = () => seg(['low', 'medium', 'high', 'xhigh', 'max'].map((e) => [e, EFFORT_LABEL[e] ?? e]), f.codexEffort, (v) => { f.codexEffort = v; put(codexEffortHost, codexEffortSeg()); update(); }, 'Codex effort');
    const codexEffortHost = h('div', null, codexEffortSeg());
    const mk = (k) => { const m = marker(k); markers.push(m); return m; };
    put($('#config-card'), 
      cardHead('Runner config'),
      h('p', { class: 'muted-t card-lead' }, 'Opus 5.5 at high effort is the founder-pinned default (TASTE 2026-11-26); Claude does most sessions and Codex is used selectively (TASTE 2026-11-28). Changes here are overrides in .local/runner/config.json and apply from the next session; the running one keeps its settings.'),
      h('div', { class: 'form' },
        h('div', { class: 'field-row' },
          h('label', { class: 'field-lbl', for: 'cfg-model' }, h('span', { class: 'field-l' }, 'Model', mk('model')), h('span', { class: 'field-hint' }, `Default ${modelLabel(d.model)}`)),
          modelSel),
        h('div', { class: 'field-row' },
          h('div', { class: 'field-lbl' }, h('span', { class: 'field-l' }, 'Effort', mk('effort')), h('span', { class: 'field-hint' }, `Default ${EFFORT_LABEL[d.effort] ?? d.effort ?? '—'}`)),
          effortHost),
        FIELDS.map((fd) => numField(fd))),
      h('h3', { class: 'label form-sub' }, 'Agents'),
      h('div', { class: 'form' },
        SWITCHES.map((sw) => h('div', { class: 'field-row' },
          h('label', { class: 'field-lbl', for: `cfg-${sw.key}` }, h('span', { class: 'field-l' }, sw.label, mk(sw.key)), h('span', { class: 'field-hint' }, sw.help)),
          h('input', { type: 'checkbox', role: 'switch', class: 'switch', id: `cfg-${sw.key}`, checked: f[sw.key] !== false, on: { change: (e) => { f[sw.key] = e.target.checked; update(); } } }))),
        h('div', { class: 'field-row' },
          h('label', { class: 'field-lbl', for: 'cfg-codexModel' }, h('span', { class: 'field-l' }, 'Codex model', mk('codexModel')), h('span', { class: 'field-hint' }, `Default ${modelLabel(d.codexModel)}. Astra is the most capable; Sol is faster and lighter on the plan.`)),
          h('select', { id: 'cfg-codexModel', class: 'select', on: { change: (e) => { f.codexModel = e.target.value; update(); } } },
            (cfg.codexModels ?? [f.codexModel]).filter(Boolean).map((m) => h('option', { value: m, selected: m === f.codexModel }, `${modelLabel(m)}${m === d.codexModel ? ' (default)' : ''}`)))),
        h('div', { class: 'field-row' },
          h('div', { class: 'field-lbl' }, h('span', { class: 'field-l' }, 'Codex effort', mk('codexEffort')), h('span', { class: 'field-hint' }, `Default ${EFFORT_LABEL[d.codexEffort] ?? d.codexEffort ?? '—'}`)),
          codexEffortHost),
        CODEX_FIELDS.map((fd) => numField(fd))),
      foot);
    update();
    function numField(fd) {
          const [lo, hi] = RANGES[fd.key];
          const input = h('input', { type: 'number', id: `cfg-${fd.key}`, class: 'num-input', min: lo, max: hi, step: 1, inputmode: 'numeric', value: String(f[fd.key] ?? '') });
          return h('div', { class: 'field-row' },
            h('label', { class: 'field-lbl', for: `cfg-${fd.key}` }, h('span', { class: 'field-l' }, fd.label, mk(fd.key)), h('span', { class: 'field-hint' }, `${fd.help} Default ${d[fd.key] ?? '—'}; ${lo}-${hi}.`)),
            h('div', { class: 'field-ctl' }, stepper(input, lo, hi, (v) => { f[fd.key] = Number.isFinite(v) ? v : f[fd.key]; update(); }), h('span', { class: 'unit' }, fd.unit)));
    }
  });
  section('prefs', [S.theme, S.notify, typeof Notification === 'undefined' ? 'none' : Notification.permission], () => {
    const perm = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
    put($('#prefs-card'), cardHead('Dashboard'),
      h('div', { class: 'form' },
        h('div', { class: 'field-row' }, h('label', { class: 'field-lbl', for: 'pref-notify' }, h('span', { class: 'field-l' }, 'Browser notifications'),
          h('span', { class: 'field-hint' }, perm === 'denied' ? 'Blocked in the browser settings for this page.' : perm === 'unsupported' ? 'Not supported in this browser.' : 'A new founder item, a finished session, the runner pausing, blocking or stopping. Only while this tab is in the background.')),
        h('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'pref-notify', checked: S.notify, disabled: perm === 'unsupported', on: { change: (e) => setNotify(e.target.checked) } }))));
  });
  section('keys', [IS_MAC], () => {
    const k = (...ks) => h('span', { class: 'keys' }, ks.map((x) => h('kbd', null, x)));
    put($('#keys-card'), cardHead('Keyboard'),
      h('dl', { class: 'kvs keys-list' },
        kv('Command palette', k(MOD, 'K')), kv('Send a steering message', k(MOD, '↵')), kv('Focus the composer', k('/')),
        kv('Switch section', k('1', '–', '6')), kv('Close a dialog or drawer', k('esc')), kv('Read chart values', k('←', '→'))));
  });
}
async function saveConfig() {
  const cfg = S.snap.config, f = S.form;
  // The server merges into the existing overrides; null drops one (a value back at its default).
  const overrides = {};
  for (const k of Object.keys(f)) if (f[k] !== cfg.effective[k]) overrides[k] = f[k] === cfg.defaults?.[k] && k in (cfg.overrides ?? {}) ? null : f[k];
  S.busy.add('config'); S.configUpdate?.();
  try {
    const res = await api('/api/config', { overrides });
    if (res?.config) S.snap.config = res.config;
    S.formDirty = false;
    toast(res?.rejected?.length ? `Saved, but rejected: ${res.rejected.join(', ')}` : 'Saved: applies from the next session', res?.rejected?.length ? 'err' : 'ok');
  } catch (e) { toast(`Config not saved: ${e.message}`, 'err'); } finally { S.busy.delete('config'); invalidate('config', 'configBuilt'); renderSettings(); }
}
async function resetConfig() {
  S.busy.add('config-reset'); S.configUpdate?.();
  try {
    const res = await api('/api/config', { reset: true });
    if (res?.config) S.snap.config = res.config;
    S.formDirty = false; toast('Config reset to the defaults', 'ok');
  } catch (e) { toast(`Reset failed: ${e.message}`, 'err'); } finally { S.busy.delete('config-reset'); invalidate('config', 'configBuilt'); renderSettings(); }
}

// ==== transcript drawer ============================================================================

const drawer = $('#drawer');
const drawerTl = new Timeline($('#drawer-tl'), () => (S.drawer.loading ? empty('Loading the transcript…', '', 'clock') : empty('This transcript is empty', '', 'file')));
$('#drawer-close').append(icon('x'));
$('#drawer-close').addEventListener('click', () => drawer.close());
drawer.addEventListener('click', (e) => { if (e.target === drawer) drawer.close(); });
drawer.addEventListener('close', () => { S.drawer.file = null; });

function openTranscript(x) {
  const file = x?.transcriptFile ?? basename(x?.transcript);
  if (!file) return toast('This session has no transcript file', 'err');
  S.drawer = { file, tail: DRAWER_TAIL, session: x, loading: true };
  $('#drawer-title').textContent = x?.n ? `Session ${x.n}` : 'Transcript';
  put($('#drawer-sub'), 
    x?.outcome ? outcomeBadge(x) : null, kindBadges(x?.kind),
    h('span', { class: 'muted-t' }, [x?.startedAt ? whenShort(x.startedAt) : null, x?.durationMin !== undefined ? dur(x.durationMin) : null, x?.turns !== undefined ? `${x.turns} turns` : null, x?.costUsd !== undefined ? `${money(x.costUsd)} API-equivalent` : null].filter(Boolean).join(' · ')),
    h('span', { class: 'mono file muted-t', title: file }, file));
  put($('#drawer-summary'), x?.summary && x.outcome !== 'running'
    ? h('details', { class: 'drawer-sum' }, h('summary', null, h('span', { class: 'label' }, 'Summary'), h('span', { class: 'ti-first' }, inline(oneLine(x.summary, 160)))), md(x.summary))
    : null);
  drawerTl.set([]);
  if (!drawer.open) drawer.showModal();
  loadDrawer();
}
async function loadDrawer() {
  const { file, tail } = S.drawer;
  S.drawer.loading = true; drawerTl.render();
  try {
    const chunk = await api(`/api/transcript?file=${encodeURIComponent(file)}&tail=${tail}`);
    if (S.drawer.file !== file) return;
    S.drawer.loading = false;
    drawerTl.merge(chunk?.items ?? [], true);
    const n = chunk?.items?.length ?? 0, head = chunk?.items?.[0];
    const sumEl = $('#drawer-summary');
    sumEl.querySelector('.drawer-more')?.remove();
    // Fewer items than asked: that is everything the server has (lines before the first make no items).
    // At the server's cap, earlier items exist only in the file. The tail can start inside a line (j > 0):
    // that line's first items are then among the earlier ones.
    const full = n < tail && n < TAIL_MAX;
    if (head && (head.i > 0 || itemJ(head) > 0) && !full) {
      const canMore = tail < TAIL_MAX;
      sumEl.append(h('div', { class: 'drawer-more' },
        h('span', { class: 'muted-t' }, `Showing the last ${plural(n, 'item')}, from ${itemJ(head) > 0 ? 'part of ' : ''}line ${int(head.i + 1)} of ${int(chunk.totalLines)}.${canMore ? '' : ` The dashboard keeps at most ${int(TAIL_MAX)}; earlier lines are only in the file.`}`),
        canMore ? btn(`Load up to ${int(TAIL_MAX)}`, { size: 'sm', tone: 'ghost', onClick: () => { S.drawer.tail = TAIL_MAX; drawerTl.set([]); loadDrawer(); } }) : null));
    }
  } catch (e) {
    S.drawer.loading = false; drawerTl.render();
    toast(`Transcript ${file}: ${e.message}`, 'err');
  }
}

// ==== command palette ==============================================================================

const palette = $('#palette'), palQ = $('#palette-q'), palList = $('#palette-list');
let palItems = [], palIdx = 0;
$('#palette-icon').append(icon('search'));
$('#palette-btn').prepend(icon('search'));
$('#palette-kbd').textContent = `${MOD === '⌘' ? '⌘' : 'Ctrl '}K`;

function fuzzy(q, text) {
  const t = text.toLowerCase(), ql = q.toLowerCase().trim();
  if (!ql) return 1;
  const at = t.indexOf(ql);
  if (at >= 0) return 1000 - at + (at === 0 || t[at - 1] === ' ' ? 300 : 0);
  let score = 0, ti = 0, streak = 0, first = -1;
  for (const ch of ql) {
    if (ch === ' ') continue;
    const j = t.indexOf(ch, ti);
    if (j < 0) return 0;
    if (first < 0) first = j;
    streak = j === ti ? streak + 1 : 0;
    score += 1 + streak * 3 + (j === 0 || t[j - 1] === ' ' ? 4 : 0);
    ti = j + 1;
  }
  return ti - first > ql.length * 3 + 2 ? 0 : score; // letters scattered across a long label are not a match
}
function paletteItems(q) {
  const c = ctx(), items = [];
  if (S.snap) for (const ctl of CONTROLS) if (ctl.avail(c)) items.push({ label: ctl.long ?? labelOf(ctl, c), group: 'Control', icon: ctl.icon, tone: ctl.tone, run: () => runControl(ctl) });
  TABS.forEach((t, i) => items.push({ label: `Go to ${TAB_LABEL[t]}`, group: 'Navigate', icon: TAB_ICON[t], hint: String(i + 1), run: () => setTab(t) }));
  items.push({ label: 'Write a steering message', group: 'Steer', icon: 'compass', hint: '/', run: focusComposer });
  if (S.live.file) items.push({ label: S.live.isLive ? 'Open the live transcript in the drawer' : 'Open the last transcript in the drawer', group: 'Transcript', icon: 'external', run: () => openTranscript(S.live.session ?? { transcriptFile: S.live.file }) });
  for (const it of S.snap?.founder ?? []) items.push({ label: `${INBOX_META[it.kind]?.[3] ?? 'Reply'}: ${oneLine(it.text, 90)}`, group: 'Inbox', icon: INBOX_META[it.kind]?.[2] ?? 'inbox', run: () => { setTab('live'); openAnswer(it); } });
  for (const x of [...(S.snap?.sessions ?? [])].reverse().filter((y) => y.transcriptFile).slice(0, 10)) items.push({ label: `Transcript: ${x.n ? `session ${x.n}` : 'session'} · ${whenShort(x.startedAt)} · ${outcomeOf(x).label}`, group: 'Transcript', icon: 'file', run: () => openTranscript(x) });
  items.push({ label: S.notify ? 'Turn browser notifications off' : 'Turn browser notifications on', group: 'Preferences', icon: 'bell', run: () => setNotify(!S.notify) });
  items.push({ label: 'Refresh the runner state', group: 'Preferences', icon: 'refresh', run: () => { refreshSnapshot(); if (S.conn !== 'live') connect(); } });
  const query = q.trim();
  let out = query ? items.map((it) => ({ it, sc: fuzzy(query, it.label) })).filter((x) => x.sc > 0).sort((a, b) => b.sc - a.sc).map((x) => x.it) : items;
  if (query.length >= 2) {
    out = [...out,
      { label: `Steer now: ${query}`, group: c.steerable ? `into session ${c.s.n}` : 'next session start', icon: 'send', tone: 'steer', run: () => sendSteer(query, 'now') },
      { label: `Steer next: ${query}`, group: 'next session prompt', icon: 'send', tone: 'steer', run: () => sendSteer(query, 'next') }];
  }
  return out;
}
function openPalette(q = '') {
  if (palette.open) { palQ.select(); return; }
  palQ.value = q; palIdx = 0; drawPalette();
  palette.showModal();
  palQ.focus();
}
function drawPalette() {
  palItems = paletteItems(palQ.value);
  palIdx = Math.max(0, Math.min(palIdx, palItems.length - 1));
  put(palList, ...(palItems.length ? palItems.map((it, i) => h('li', {
    id: `pal-${i}`, role: 'option', class: `pal-item${it.tone ? ` pal-${it.tone}` : ''}`, 'aria-selected': String(i === palIdx),
    on: { click: () => runPalette(i), pointermove: () => { if (palIdx !== i) { palIdx = i; markPalette(); } } },
  }, h('span', { class: 'pal-ico' }, icon(it.icon ?? 'sparkle')), h('span', { class: 'pal-label' }, it.label), h('span', { class: 'pal-group' }, it.group), it.hint ? h('kbd', null, it.hint) : null))
    : [h('li', { class: 'pal-empty' }, 'No matches. Type a sentence to steer the runner.')]));
  markPalette();
}
function markPalette() {
  $$('.pal-item', palList).forEach((el, i) => el.setAttribute('aria-selected', String(i === palIdx)));
  palQ.setAttribute('aria-activedescendant', palItems.length ? `pal-${palIdx}` : '');
  $(`#pal-${palIdx}`)?.scrollIntoView({ block: 'nearest' });
}
function runPalette(i) {
  const it = palItems[i];
  if (!it) return;
  palette.close();
  it.run();
}
palQ.addEventListener('input', () => { palIdx = 0; drawPalette(); });
palQ.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); palIdx = (palIdx + 1) % Math.max(1, palItems.length); markPalette(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); palIdx = (palIdx - 1 + palItems.length) % Math.max(1, palItems.length); markPalette(); }
  else if (e.key === 'Enter') { e.preventDefault(); runPalette(palIdx); }
});
palette.addEventListener('click', (e) => { if (e.target === palette) palette.close(); });
$('#palette-btn').addEventListener('click', () => openPalette());

// ==== theme, keyboard, wiring ======================================================================

document.addEventListener('click', (e) => { for (const m of $$('details.menu[open]')) if (!m.contains(e.target)) m.open = false; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') for (const m of $$('details.menu[open]')) m.open = false; });
// One theme (OLED black): nothing to apply.
function applyTheme() {}
function setTheme() {}

function focusComposer() { setTab('live'); requestAnimationFrame(() => { steerText.scrollIntoView({ block: 'nearest' }); steerText.focus(); }); }

$('#head-chip').addEventListener('click', () => { if (S.snap?.git?.head) copy(S.snap.git.head, 'HEAD hash copied'); });
for (const b of $$('.tab')) b.addEventListener('click', () => setTab(b.dataset.tab));
$('.tabs').addEventListener('keydown', (e) => {
  const i = TABS.indexOf(S.tab);
  const j = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: TABS.length - 1 }[e.key];
  if (j === undefined) return;
  e.preventDefault();
  setTab(TABS[(j + TABS.length) % TABS.length], true);
});

for (const b of $$('#steer-target .seg-btn')) {
  b.addEventListener('click', () => { S.steerTarget = b.dataset.target; store.set('steerTarget', S.steerTarget); renderSteerComposer(); });
  b.addEventListener('keydown', (e) => segKeys(e, (v) => { S.steerTarget = v; store.set('steerTarget', v); renderSteerComposer(); }, [['now'], ['next']], b.dataset.target));
}
steerText.value = store.get('steerDraft', '');
fbText.value = store.get('fbDraft', '');
fbText.addEventListener('input', () => { store.set('fbDraft', fbText.value); renderFeedbackComposer(); });
fbText.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); sendFeedback(); } });
fbSend.addEventListener('click', sendFeedback);
for (const b of $$('#fb-target .seg-btn')) b.addEventListener('click', () => { S.fbTarget = b.dataset.target; store.set('fbTarget', S.fbTarget); renderFeedbackComposer(); });
steerText.addEventListener('input', () => { store.set('steerDraft', steerText.value); renderSteerComposer(); });
steerText.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submitComposer(); } });
steerSend.addEventListener('click', submitComposer);
async function submitComposer() {
  if (steerSend.disabled) return;
  if (await sendSteer(steerText.value, S.steerTarget)) { steerText.value = ''; store.set('steerDraft', ''); renderSteerComposer(); }
}

// Click a `code` span in the inbox or STATUS to copy it (commands, hashes).
document.addEventListener('click', (e) => {
  const code = e.target.closest?.('.copy-code code');
  if (code && !window.getSelection()?.toString()) copy(code.textContent, `Copied: ${oneLine(code.textContent, 60)}`);
});

const typing = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (palette.open) palette.close(); else openPalette(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey || typing(document.activeElement) || drawer.open || palette.open || dlg.open) return;
  if (e.key === '/') { e.preventDefault(); focusComposer(); }
  else if (/^[1-6]$/.test(e.key)) setTab(TABS[Number(e.key) - 1]);
});

window.addEventListener('resize', debounce(() => { hideTip(); if (S.tab === 'analytics') renderAnalytics(); }, 150));
window.addEventListener('scroll', hideTip, { passive: true });
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { invalidate('charts', 'days'); renderAll(); });

/** One-second ticker: elapsed timers, countdowns, relative times, and the per-section tickers. */
setInterval(() => {
  const now = Date.now();
  for (const el of $$('[data-since]')) el.textContent = clock(now - toMs(el.dataset.since));
  for (const el of $$('[data-until]')) el.textContent = clock(toMs(el.dataset.until) - now);
  for (const el of $$('[data-rel]')) el.textContent = ago(el.dataset.rel);
  for (const fn of S.tickers.values()) { try { fn(); } catch { /* a ticker of a replaced view */ } }
  renderConn();
  if (S.snap) { renderPill(); renderBanner(); }
}, 1000);

// ==== render orchestration and start ===============================================================

function renderAll() {
  renderBanner();
  renderTop();
  if (!S.snap) { renderHero(); return; }
  renderTabBadges();
  renderDock();
  if (S.tab === 'live') renderLive();
  else if (S.tab === 'feedback') renderFeedback();
  else if (S.tab === 'analytics') renderAnalytics();
  else if (S.tab === 'roadmap') renderRoadmap();
  else if (S.tab === 'system') renderSystem();
  else if (S.tab === 'settings') renderSettings();
}

applyTheme();
renderHistoryTools();
setTab(S.tab);
renderSteerComposer();
if (TOKEN_OK) { refreshSnapshot(); connect(); } else { setConn('offline'); renderBanner(); }
