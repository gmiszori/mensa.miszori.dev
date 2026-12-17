const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const few = (v) => (v < 10 ? String(+v.toFixed(1)) : count(Math.round(v)));
const dayMonth = (date) => `${date.slice(8)}.${date.slice(5, 7)}.`; // from YYYY-MM-DD

// The two charts with a bar for each weekday: the average browsers (weekdays in data.go), and
// this week's (week in data.go). idle picks the bar the readout names while none is pointed at.
const WEEKDAY_CHARTS = {
  average: {
    label: 'Average browsers',
    value: (d) => d.average,
    idle: (days) => days.reduce((best, d, i) => (d.average != null && (best < 0 || d.average > days[best].average) ? i : best), -1),
    idleWord: 'busiest ',
    name: (d, weekday) => weekday,
    text: (d) => (d.days.length ? `${few(d.average)} · ${d.days.length} ${d.days.length === 1 ? 'day' : 'days'}` : 'no data'),
    // Below the chart: the days behind the average.
    list: (d) => d.days.map((day) => `<li>${esc(dayMonth(day.date))}<span class="legend-num">${esc(count(day.reports))}</span></li>`).join(''),
  },
  week: {
    label: 'Browsers this week',
    value: (d) => d.reports,
    old: (d) => !d.current,
    idle: (days) => days.findLastIndex((d) => d.current && d.reports != null),
    idleWord: 'latest ',
    name: (d, weekday) => `${weekday} ${dayMonth(d.date)}${d.current ? '' : ' last week'}`,
    text: (d) => (d.reports == null ? 'no data' : count(d.reports)),
  },
};

// WeekdayChart draws one of them: seven bars, Monday to Sunday.
class WeekdayChart {
  constructor(root, kind) {
    this.kind = kind;
    this.plot = root.querySelector('.plot');
    this.readout = root.querySelector('.readout');
    this.list = root.querySelector('.legend');
    this.data = null;
    this.hover = -1; // the weekday pointed at, 0 = Monday, or -1
    const p = this.plot;
    const point = (e) => {
      const x = e.clientX - p.getBoundingClientRect().left - PAD.l;
      const i = Math.floor((x / (p.clientWidth - PAD.l - PAD.r)) * 7);
      this.setHover(i >= 0 && i < 7 ? i : -1);
    };
    p.addEventListener('pointerdown', point);
    p.addEventListener('pointermove', point);
    p.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') this.setHover(-1); });
    p.addEventListener('blur', () => this.setHover(-1));
    p.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!step) return;
      e.preventDefault();
      this.setHover(this.hover < 0 ? (step > 0 ? 0 : 6) : Math.min(Math.max(this.hover + step, 0), 6));
    });
    new ResizeObserver(() => this.draw()).observe(p);
  }

  // setData takes the seven days and the top of the scale, which both charts share.
  setData(days, top) {
    this.data = days;
    this.top = top;
    this.draw();
  }

  setHover(i) {
    if (i === this.hover) return;
    this.hover = i;
    this.draw();
  }

  draw() {
    const w = this.plot.clientWidth;
    const h = this.plot.clientHeight;
    if (!this.data || !w) return;
    const { kind, data, top } = this;
    const values = data.map(kind.value);
    const plotW = w - PAD.l - PAD.r;
    const bottom = h - PAD.b;
    const plotH = bottom - PAD.t;
    const column = plotW / 7;
    const bw = Math.min(column - 8, 44);

    const summary = data.map((d, i) => `${kind.name(d, WEEKDAYS[i])} ${values[i] == null ? 'no data' : few(values[i])}`).join(', ');
    let svg = `<svg xmlns="${SVG_NS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(`${kind.label}: ${summary}`)}">`;
    for (const f of [0, 0.5, 1]) {
      const y = (bottom - f * plotH).toFixed(1);
      svg += `<line class="${f ? 'grid' : 'axis'}" x1="${PAD.l}" x2="${w - PAD.r}" y1="${y}" y2="${y}"/>`;
      svg += `<text x="${PAD.l - 6}" y="${y}" text-anchor="end" dominant-baseline="middle">${esc(few(f * top))}</text>`;
    }
    svg += `<g${this.hover >= 0 ? ' class="hovering"' : ''}>`;
    values.forEach((v, i) => {
      const x = PAD.l + (i + 0.5) * column;
      svg += `<text x="${x.toFixed(1)}" y="${h - 5}" text-anchor="middle">${WEEKDAYS[i].slice(0, 3)}</text>`;
      if (v == null) return;
      const old = kind.old?.(data[i]) ? ' old' : '';
      const bh = v ? Math.max((v / top) * plotH, 1) : 0;
      svg += `<rect class="bar${old}${i === this.hover ? ' on' : ''}" x="${(x - bw / 2).toFixed(1)}" y="${(bottom - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2"/>`;
      svg += `<text class="value${old}" x="${x.toFixed(1)}" y="${(bottom - bh - 5).toFixed(1)}" text-anchor="middle">${esc(few(v))}</text>`;
    });
    svg += '</g>';
    if (values.every((v) => v == null)) svg += `<text class="hint" x="${PAD.l + plotW / 2}" y="${PAD.t + plotH / 2}" text-anchor="middle">No full day with statistics yet</text>`;
    this.plot.innerHTML = `${svg}</svg>`;

    const i = this.hover < 0 ? kind.idle(data) : this.hover;
    this.readout.innerHTML = i < 0 ? '' : `<span class="when">${this.hover < 0 ? kind.idleWord : ''}${esc(kind.name(data[i], WEEKDAYS[i]))}</span>${esc(kind.text(data[i]))}`;
    if (kind.list) this.list.innerHTML = i < 0 ? '' : kind.list(data[i]);
  }
}
