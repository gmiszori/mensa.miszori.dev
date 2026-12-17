// ---- what each chart shows ----

// Sums, highest values and averages over a range of slots, ignoring missing ones (null). All
// return null when every slot in the range is missing.
const sum = (key) => (d, s, e) => {
  let t = null;
  for (let i = s; i < e; i++) if (d[key][i] != null) t += d[key][i];
  return t;
};
const highest = (key) => (d, s, e) => {
  let t = null;
  for (let i = s; i < e; i++) if (d[key][i] != null && (t == null || d[key][i] > t)) t = d[key][i];
  return t;
};
const average = (key) => (d, s, e) => {
  let t = 0;
  let n = 0;
  for (let i = s; i < e; i++) if (d[key][i] != null) { t += d[key][i]; n++; }
  return n ? t / n : null;
};
// p95 adds up the page-time histograms of the range and returns the upper bound of the bucket
// the 95th percentile falls in (percentile in format.go). Slower than the last bound counts as
// twice that bound. Null without page requests.
const p95 = (d, s, e) => {
  const h = new Array(d.bounds.length + 1).fill(0);
  let n = 0;
  for (let i = s; i < e; i++) {
    if (!d.page[i]) continue;
    d.page[i].forEach((c, j) => { h[j] += c; n += c; });
  }
  if (!n) return null;
  const need = Math.ceil(n * 0.95);
  let seen = 0;
  for (let j = 0; j < h.length; j++) {
    seen += h[j];
    if (seen >= need) return j < d.bounds.length ? d.bounds[j] : 2 * d.bounds[d.bounds.length - 1];
  }
  return null;
};

const CHARTS = {
  requests: { kind: 'bars', value: sum('requests'), format: count, min: 10 },
  errors: { kind: 'bars', value: sum('errors'), format: count, min: 2, className: 'critical' },
  page: { kind: 'line', value: p95, format: (v) => `≤ ${ms(v)}`, axis: ms, min: 50 },
  memory: { kind: 'line', value: highest('memory'), format: mib, min: 64 },
  cpu: { kind: 'line', value: average('cpu'), format: pct, min: 5 },
  browsers: { kind: 'bars', value: sum('browsers'), format: count, min: 5 },
  usageRequests: { kind: 'bars', value: sum('requests'), format: count, min: 10 },
  firstOpen: { kind: 'bars', value: sum('reports'), format: count, min: 5 },
  // The values of one field of the usage reports, each day's bar split by their shares.
  feature: {
    kind: 'stack',
    value: sum('total'),
    format: (v) => `${count(v)} ${v === 1 ? 'report' : 'reports'}`,
    parts: (d, s, e) => d.parts.map((p) => {
      let n = 0;
      for (let i = s; i < e; i++) n += p.counts[i] ?? 0;
      return n;
    }),
  },
};
