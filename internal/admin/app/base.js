// The admin page (see package admin) keeps itself up to date: every minute this fetches the page
// again and replaces the parts that changed (see LIVE), and the charts' data, /admin/data.json.
//
// The charts are on timelines, such as the server's load minute by minute over the last 7
// days, and some totals day by day over the last 90. The charts of a timeline share its window: zooming or scrolling one moves them all, and pointing at one shows the values
// at that time in all of them.
//
// Zoom: the range buttons, the zoom buttons, pinching (touch screen or trackpad), Ctrl or ⌘
// with the mouse wheel, double-click (with Shift: out), or + and − on a focused chart.
// Scroll: drag a chart sideways, swipe sideways on a trackpad, drag in the overview above the
// charts, or ← and → on a focused chart.
'use strict';

// The theme set on the site (boot.js does the same there), before the page is drawn.
try {
  const theme = JSON.parse(localStorage.getItem('mp') || '{}')?.theme;
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch { /* the device's theme */ }

const SVG_NS = 'http://www.w3.org/2000/svg';
const PAD = { l: 46, r: 6, t: 10, b: 22 }; // room around the plot for the axes' labels
const REFRESH = 60000;

// ---- numbers as text ----

function count(v) {
  if (!Number.isInteger(v)) return v.toFixed(1);
  return v < 10000 ? String(v) : v.toLocaleString('en').replace(/,/g, ' ');
}
const ms = (v) => (v >= 1000 ? `${+(v / 1000).toFixed(2)} s` : `${+v.toFixed(1)} ms`);
const mib = (v) => `${Math.round(v)} MiB`;
const pct = (v) => `${v < 10 ? +v.toFixed(1) : Math.round(v)}%`;

// niceMax returns a round number at least as large as every value and floor: 1, 2, 2.5 or 5
// times a power of ten.
function niceMax(values, floor) {
  let top = floor;
  for (const v of values) if (v != null && v > top) top = v;
  if (top <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(top));
  for (const step of [1, 2, 2.5, 5, 10]) if (top <= step * pow + 1e-9) return step * pow;
  return 10 * pow;
}

// ---- times: everything in Zurich time ----

const zurich = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Zurich', weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
// local returns a Unix time's parts in Zurich: weekday, day, month, year, hour, minute.
function local(unix) {
  const p = {};
  for (const { type, value } of zurich.formatToParts(new Date(unix * 1000))) p[type] = value;
  return p;
}
// offset is Zurich's offset from UTC at a Unix time, in minutes.
function offset(unix) {
  const p = local(unix);
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) / 1000 - unix) / 60);
}
const clockText = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const dayText = (p) => `${p.weekday} ${p.day}.${p.month}.`;
const timeText = (p) => `${p.hour}:${p.minute}`;
