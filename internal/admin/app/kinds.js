// ---- the two kinds of timeline ----

// A timeline's data has one value per slot: a minute or a day. These say how long a slot is,
// how they may be grouped into a chart's bars, and how to name them.
const KINDS = {
  minutes: {
    minSpan: 30, // the most zoomed in: 30 minutes
    groups: [1, 5, 10, 30, 60, 180, 360],
    groupName: { 1: '1 minute', 5: '5 minutes', 10: '10 minutes', 30: '30 minutes', 60: '1 hour', 180: '3 hours', 360: '6 hours' },
    ticks: [10, 30, 60, 180, 360, 720, 1440, 2880],
    unix: (d, i) => d.start + i * 60,
    // align: where groups and ticks of size g start, as k: slots i with (i + k) % g == 0.
    // Groups and ticks of more than an hour follow Zurich's clock.
    align(d, g, from) {
      const minute = d.start / 60;
      return g <= 60 ? minute % g : (minute + offset(d.start + Math.floor(from) * 60)) % g;
    },
    name(d, s, e) {
      const a = local(this.unix(d, s));
      if (e - s === 1) return `${dayText(a)} ${timeText(a)}`;
      const b = local(this.unix(d, e));
      return `${dayText(a)} ${timeText(a)}–${b.day === a.day ? '' : `${dayText(b)} `}${timeText(b)}`;
    },
    tick(d, i) {
      const p = local(this.unix(d, i));
      return p.hour === '00' && p.minute === '00' ? dayText(p) : timeText(p);
    },
    quarter: 360, // slots in 6 hours, for the lines at 00:00, 06:00, 12:00 and 18:00
    hourAt(d, i) { return Number(local(this.unix(d, i)).hour); },
  },
  // Days, from data.start (YYYY-MM-DD): the reports of one row of the usage table.
  days: {
    minSpan: 7,
    groups: [1, 7],
    groupName: { 1: '1 day', 7: '1 week' },
    ticks: [1, 2, 7, 14, 28],
    date(d, i) {
      const [y, m, day] = d.start.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, day + i));
    },
    // Weeks and weekly ticks start on Mondays.
    align(d, g) { return g % 7 ? 0 : (this.date(d, 0).getUTCDay() + 6) % 7; },
    text(date, weekday = true) {
      const dd = String(date.getUTCDate()).padStart(2, '0');
      const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
      return `${weekday ? `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getUTCDay()]} ` : ''}${dd}.${mm}.`;
    },
    name(d, s, e) {
      return e - s === 1 ? this.text(this.date(d, s)) : `${this.text(this.date(d, s))}–${this.text(this.date(d, e - 1))}`;
    },
    tick(d, i) { return this.text(this.date(d, i), false); },
  },
  // One day's clock, in 10-minute slots: when something happens in a day.
  clock: {
    minSpan: 12,
    groups: [1, 3, 6],
    groupName: { 1: '10 minutes', 3: '30 minutes', 6: '1 hour' },
    ticks: [3, 6, 12, 18, 36],
    busiest: true, // without pointing, the readout shows the busiest slot, not the latest
    align: () => 0,
    hm: (i) => `${String(Math.floor(i / 6)).padStart(2, '0')}:${String((i % 6) * 10).padStart(2, '0')}`,
    name(d, s, e) { return `${this.hm(s)}–${this.hm(e)}`; },
    tick(d, i) { return this.hm(i); },
    quarter: 36,
    hourAt: (d, i) => (i / 6) % 24,
  },
};

const mod = (a, b) => ((a % b) + b) % b;

// The browsers and requests over 90 days, in 10-minute slots (usageData in data.go). Only the
// last days have a value per slot; before data.fine, a day has one total, so wherever the
// window reaches into those days, the bars are whole days or weeks.
KINDS.usage = {
  minSpan: 6, // an hour
  slotSeconds: 600,
  groups: [1, 3, 6, 18, 36, 144, 1008],
  groupName: { 1: '10 minutes', 3: '30 minutes', 6: '1 hour', 18: '3 hours', 36: '6 hours', 144: '1 day', 1008: '1 week' },
  minGroup: (d, from) => (from < d.fine ? 144 : 1),
  ticks: [3, 6, 18, 36, 72, 144, 288, 1008, 2016],
  overviewGroup: 144, // the overview shows days: the older ones have nothing finer
  unix: (d, i) => d.start + i * 600,
  // Groups and ticks of an hour or more follow Zurich's clock; weeks start on Mondays (the
  // Unix epoch was a Thursday, 3 days after one).
  align(d, g, from) {
    const slot = d.start / 600;
    const shift = g >= 6 ? offset(d.start + Math.floor(from) * 600) / 10 : 0;
    return mod(slot + shift + (g % 1008 ? 0 : 3 * 144), g);
  },
  // name names slots s to e: a bar of size g, or without g the window shown.
  name(d, s, e, g) {
    const a = local(this.unix(d, s));
    if (g >= 1008) return `week of ${dayText(a)}`;
    if (g >= 144 && e - s >= 138) return dayText(a); // a whole day (138 or 150 slots when the clock changes)
    const b = local(this.unix(d, e));
    if (!g && e - s >= 144) return `${dayText(a)}–${dayText(local(this.unix(d, e - 1)))}`;
    return e - s === 1 ? `${dayText(a)} ${timeText(a)}` : `${dayText(a)} ${timeText(a)}–${b.day === a.day ? '' : `${dayText(b)} `}${timeText(b)}`;
  },
  // midnight is the slot where the i-th day from the first begins, in Zurich time.
  midnight(d, i) {
    const first = local(d.start + 43200);
    const noon = Date.UTC(+first.year, +first.month - 1, +first.day + i, 12) / 1000; // that day's noon, read as UTC
    const evening = noon - 43200 - 3600; // about the evening before: the offset at midnight
    return (noon - 43200 - offset(evening - offset(evening) * 60) * 60 - d.start) / 600;
  },
  // groupsFor makes bars of days or weeks from real midnights, so they stay whole days also
  // across a change of the clock; smaller bars use the regular grid.
  groupsFor(d, g, from, to) {
    if (g < 144) return null;
    const step = g / 144; // days per bar
    let i = Math.floor(from / 144) - 1;
    while (this.midnight(d, i + 1) <= from) i++;
    if (step === 7) {
      const weekday = (new Date((d.start + 43200 + i * 86400) * 1000).getUTCDay() + 6) % 7; // 0 = Monday
      i -= weekday;
    }
    const groups = [];
    for (; this.midnight(d, i) < to; i += step) {
      groups.push([Math.max(this.midnight(d, i), 0), Math.min(this.midnight(d, i + step), this.n ?? Infinity)]);
    }
    return groups;
  },
  tick(d, i, every) {
    const p = local(this.unix(d, i + (every >= 144 ? 6 : 0)));
    if (every >= 144) return `${p.day}.${p.month}.`;
    return p.hour === '00' && p.minute === '00' ? dayText(p) : timeText(p);
  },
  quarter: 36,
  hourAt(d, i) { return Number(local(this.unix(d, i)).hour); },
};
