const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

class Timeline {
  constructor(root) {
    this.root = root;
    this.kind = KINDS[root.dataset.timeline];
    this.initial = Number(root.dataset.initial);
    this.data = null;
    this.from = 0;
    this.to = 0;
    this.follow = true; // the window ends now, and moves on with each update
    this.hover = null; // the slot pointed at, or null
    this.info = root.querySelector('.tl-info');
    this.overview = root.querySelector('.overview'); // optional
    this.series = root.dataset.overview; // the series the overview shows, if there is one
    this.spanButtons = [...root.querySelectorAll('button[data-span]')];
    this.charts = [...root.querySelectorAll('[data-chart]')].map((el) => ({
      ...CHARTS[el.dataset.chart],
      name: el.querySelector('.chart-title').textContent,
      plot: el.querySelector('.plot'),
      readout: el.querySelector('.readout'),
      legend: el.querySelector('.legend'), // for split bars
    }));
    for (const b of this.spanButtons) {
      b.addEventListener('click', () => this.preset(Number(b.dataset.span)));
    }
    for (const b of root.querySelectorAll('button[data-zoom]')) {
      b.addEventListener('click', () => this.zoom(Number(b.dataset.zoom), this.follow ? this.to : (this.from + this.to) / 2));
    }
    for (const c of this.charts) this.bindPlot(c);
    this.bindOverview();
    new ResizeObserver(() => this.render()).observe(root);
  }

  // n is the number of slots: the length of every series.
  get n() { return this.data ? this.data[this.key].length : 0; }

  // setData takes new data. The window keeps showing the same times, or keeps ending now.
  setData(d) {
    const first = !this.data;
    let shift = 0;
    if (first) this.key = Object.keys(d).find((k) => Array.isArray(d[k]) && k !== 'bounds');
    if (!first && d.start !== this.data.start) {
      shift = typeof d.start === 'number'
        ? (d.start - this.data.start) / (this.kind.slotSeconds || 60)
        : Math.round((Date.parse(d.start) - Date.parse(this.data.start)) / 86400000);
    }
    const span = this.to - this.from;
    this.data = d;
    this.overviewBars = null;
    if (first) this.preset(this.initial);
    else if (this.follow) this.setWindow(this.n - span, this.n);
    else this.setWindow(this.from - shift, this.to - shift);
  }

  // setWindow shows slots from to to, kept within the data and the zoom limits.
  setWindow(from, to) {
    if (!this.data) return;
    const n = this.n;
    const span = Math.min(Math.max(to - from, this.kind.minSpan), n);
    from = Math.min(Math.max(from, 0), n - span);
    this.from = from;
    this.to = from + span;
    this.follow = this.to >= n - 1e-6;
    this.render();
  }

  // zoom makes the window factor times as long, keeping slot at in place.
  zoom(factor, at) {
    const span = Math.min(Math.max((this.to - this.from) * factor, this.kind.minSpan), this.n);
    const from = at - (at - this.from) * (span / (this.to - this.from));
    this.setWindow(from, from + span);
  }

  pan(slots) { this.setWindow(this.from + slots, this.to + slots); }

  // preset shows the last span slots. Where the data has more detail only from a point
  // (data.fine) and the span starts less than a day before it, it starts there instead: "7 days"
  // then shows all the detail rather than whole days.
  preset(span) {
    let from = this.n - span;
    const fine = this.data?.fine;
    if (fine != null && from < fine && from > fine - 144) from = fine;
    this.setWindow(from, this.n);
  }

  presetShown(span) {
    if (!this.follow) return false;
    const fine = this.data?.fine;
    const from = fine != null && this.n - span < fine && this.n - span > fine - 144 ? fine : Math.max(this.n - span, 0);
    return Math.abs(this.from - from) < 1e-6;
  }

  setHover(slot) {
    if (slot === this.hover) return;
    this.hover = slot;
    this.render();
  }

  // render draws everything on the next frame.
  render() {
    if (this.queued || !this.data) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.draw();
    });
  }

  draw() {
    const d = this.data;
    const width = Math.min(...this.charts.map((c) => c.plot.clientWidth));
    if (!width) return;
    const plotW = width - PAD.l - PAD.r;
    // Groups of slots: the smallest that leaves each bar at least 3px.
    const span = this.to - this.from;
    const least = this.kind.minGroup ? this.kind.minGroup(d, this.from) : 1;
    const g = this.kind.groups.find((size) => size >= least && span / size <= plotW / 3) || this.kind.groups.at(-1);
    const k = this.kind.align(d, g, this.from);
    let groups = this.kind.groupsFor?.(d, g, this.from, this.to);
    if (groups) groups = groups.map(([s, e]) => [s, Math.min(e, this.n)]);
    else {
      groups = [];
      for (let s = Math.floor((this.from + k) / g) * g - k; s < this.to; s += g) {
        groups.push([Math.max(s, 0), Math.min(s + g, this.n)]);
      }
    }
    this.g = g;
    const hovered = this.hover == null ? -1 : groups.findIndex(([s, e]) => this.hover >= s && this.hover < e);
    for (const c of this.charts) this.drawChart(c, groups, hovered);
    this.drawOverview();

    for (const b of this.spanButtons) {
      b.setAttribute('aria-pressed', String(this.presetShown(Number(b.dataset.span))));
    }
    const shown = [Math.floor(this.from), Math.min(Math.ceil(this.to), this.n)];
    this.info.textContent = `${this.kind.name(d, shown[0], shown[1])} · each bar or point: ${this.kind.groupName[g]}`;
  }

  drawChart(c, groups, hovered) {
    const d = this.data;
    const w = c.plot.clientWidth;
    const h = c.plot.clientHeight;
    const plotW = w - PAD.l - PAD.r;
    const plotH = h - PAD.t - PAD.b;
    const span = this.to - this.from;
    const x = (slot) => PAD.l + ((slot - this.from) / span) * plotW;
    const values = groups.map(([s, e]) => c.value(d, s, e));
    // Split bars show shares: each bar is 100%, split by its parts.
    const stack = c.kind === 'stack';
    const parts = stack ? groups.map(([s, e]) => c.parts(d, s, e)) : null;
    const top = stack ? 100 : niceMax(values, c.min);
    const y = (v) => PAD.t + plotH - Math.min(v / top, 1) * plotH;
    const axis = stack ? (v) => `${Math.round(v)}%` : c.axis || c.format;
    const id = `clip-${c.plot.closest('[data-chart]').dataset.chart}`;

    let svg = `<svg xmlns="${SVG_NS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(c.name)}">`;
    svg += `<defs><clipPath id="${id}"><rect x="${PAD.l}" y="0" width="${plotW}" height="${h}"/></clipPath></defs>`;
    // The grid: the baseline, the middle and the top, labelled on the left.
    for (const f of [0, 0.5, 1]) {
      const yy = (PAD.t + plotH - f * plotH).toFixed(1);
      svg += `<line class="${f ? 'grid' : 'axis'}" x1="${PAD.l}" x2="${w - PAD.r}" y1="${yy}" y2="${yy}"/>`;
      svg += `<text x="${PAD.l - 6}" y="${yy}" text-anchor="end" dominant-baseline="middle">${esc(axis(f * top))}</text>`;
    }
    svg += this.ticks(x, plotW, h);

    svg += `<g clip-path="url(#${id})"${hovered >= 0 ? ' class="hovering"' : ''}>`;
    svg += this.dayLines(x, plotW, h);
    if (stack) {
      groups.forEach(([s, e], j) => {
        const total = values[j];
        if (!total) return;
        const x0 = x(s);
        const x1 = x(e);
        const gap = x1 - x0 > 5 ? 2 : x1 - x0 > 2 ? 1 : 0;
        const bw = Math.max(x1 - x0 - gap, 1);
        let base = PAD.t + plotH;
        parts[j].forEach((n, i) => {
          if (!n) return;
          const hh = (n / total) * plotH;
          base -= hh;
          // The surface between the parts, as between bars.
          const cut = base > PAD.t + 0.5 && hh > 3 ? 1.5 : 0;
          svg += `<rect class="seg s${i}${j === hovered ? ' on' : ''}" x="${(x0 + gap / 2).toFixed(1)}" y="${(base + cut).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(hh - cut, 0.5).toFixed(1)}"/>`;
        });
      });
    } else if (c.kind === 'bars') {
      groups.forEach(([s, e], j) => {
        const v = values[j];
        if (!v) return;
        const x0 = x(s);
        const x1 = x(e);
        const gap = x1 - x0 > 5 ? 2 : x1 - x0 > 2 ? 1 : 0; // the surface between bars
        const bw = Math.max(x1 - x0 - gap, 1);
        const bh = Math.max(v / top * plotH, 1);
        svg += `<rect class="bar${c.className ? ` ${c.className}` : ''}${j === hovered ? ' on' : ''}" x="${(x0 + gap / 2).toFixed(1)}" y="${(PAD.t + plotH - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${Math.min(2, bw / 2).toFixed(1)}"/>`;
      });
    } else {
      let path = '';
      groups.forEach(([s, e], j) => {
        const v = values[j];
        if (v == null) return;
        const cx = x((s + e) / 2).toFixed(1);
        const cy = y(v).toFixed(1);
        const joined = j > 0 && values[j - 1] != null;
        path += `${joined ? 'L' : 'M'}${cx} ${cy}`;
        // A point without neighbours would be invisible as a line.
        if (!joined && (j + 1 >= values.length || values[j + 1] == null)) svg += `<circle class="point" cx="${cx}" cy="${cy}" r="2.5"/>`;
      });
      if (path) svg += `<path class="line" d="${path}"/>`;
    }
    if (hovered >= 0) {
      const [s, e] = groups[hovered];
      const cx = x((s + e) / 2).toFixed(1);
      svg += `<line class="cross" x1="${cx}" x2="${cx}" y1="${PAD.t}" y2="${PAD.t + plotH}"/>`;
      if (c.kind === 'line' && values[hovered] != null) svg += `<circle class="marker" cx="${cx}" cy="${y(values[hovered]).toFixed(1)}" r="4"/>`;
    }
    svg += '</g>';
    if (values.every((v) => v == null)) {
      svg += `<text class="hint" x="${PAD.l + plotW / 2}" y="${PAD.t + plotH / 2}" text-anchor="middle">No data in this range</text>`;
    }
    svg += '</svg>';
    c.plot.innerHTML = svg;

    // The value pointed at, or else the latest one shown.
    let j = hovered;
    if (j < 0 && this.kind.busiest) j = values.reduce((best, v, i) => (v > (values[best] ?? 0) ? i : best), -1);
    else if (j < 0) for (j = values.length - 1; j >= 0 && values[j] == null; j--);
    if (j < 0) {
      c.readout.textContent = '';
    } else {
      const [s, e] = groups[j];
      const v = values[j];
      const idle = this.kind.busiest ? 'busiest ' : 'latest ';
      c.readout.innerHTML = `<span class="when">${esc((hovered < 0 ? idle : '') + this.kind.name(d, s, e, this.g))}</span>${esc(v == null ? 'no data' : c.format(v))}`;
    }
    // The legend: each part's colour and name, with its share and count where pointed at
    // (or the latest).
    if (c.legend) {
      c.legend.innerHTML = d.parts.map((p, i) => {
        let numbers = '';
        if (j >= 0 && values[j]) {
          const n = parts[j][i];
          const share = (n / values[j]) * 100;
          numbers = `<span class="legend-num">${share > 0 && share < 1 ? '<1' : Math.round(share)}% · ${count(n)}</span>`;
        }
        return `<li><svg class="swatch" width="10" height="10" aria-hidden="true"><rect class="seg s${i}" width="10" height="10" rx="2"/></svg>${esc(p.value)}${numbers}</li>`;
      }).join('');
    }
  }

  // dayLines marks the day's quarters behind the data: a line at 00:00, 06:00, 12:00 and
  // 18:00, each drawn its own way (see admin.css).
  dayLines(x, plotW, h) {
    const q = this.kind.quarter;
    if (!q || (q / (this.to - this.from)) * plotW < 8) return ''; // too close together to help
    const k = this.kind.align(this.data, q, this.from);
    let out = '';
    for (let i = Math.ceil((this.from + k) / q) * q - k; i <= this.to; i += q) {
      const xx = x(i);
      if (xx < PAD.l || xx > PAD.l + plotW || i < 0 || i > this.n) continue;
      out += `<line class="day-line h${this.kind.hourAt(this.data, i)}" x1="${xx.toFixed(1)}" x2="${xx.toFixed(1)}" y1="${PAD.t}" y2="${h - PAD.b}"/>`;
    }
    return out;
  }

  // ticks labels the x-axis, as often as there's room for: every 10 minutes up to every two
  // days, or every day up to every four weeks.
  ticks(x, plotW, h) {
    const d = this.data;
    const span = this.to - this.from;
    const every = this.kind.ticks.find((t) => (t / span) * plotW >= 64) || this.kind.ticks.at(-1);
    const k = this.kind.align(d, every, this.from);
    let out = '';
    for (let i = Math.ceil((this.from + k) / every) * every - k; i <= this.to; i += every) {
      const xx = x(i);
      if (xx < PAD.l - 0.5 || xx > PAD.l + plotW + 0.5 || i < 0 || i > this.n) continue;
      const anchor = xx < PAD.l + 24 ? 'start' : xx > PAD.l + plotW - 24 ? 'end' : 'middle';
      out += `<line class="axis" x1="${xx.toFixed(1)}" x2="${xx.toFixed(1)}" y1="${h - PAD.b}" y2="${h - PAD.b + 4}"/>`;
      out += `<text x="${xx.toFixed(1)}" y="${h - 5}" text-anchor="${anchor}">${esc(this.kind.tick(d, i, every))}</text>`;
    }
    return out;
  }

  // drawOverview draws all the data small (requests), with the window shown in the charts.
  drawOverview() {
    if (!this.overview) return;
    const w = this.overview.clientWidth;
    const h = this.overview.clientHeight;
    if (!w) return;
    const n = this.n;
    if (!this.overviewBars || this.overviewBars.w !== w) {
      const per = Math.max(this.kind.overviewGroup || 1, Math.ceil(n / w));
      const values = [];
      for (let s = 0; s < n; s += per) values.push(sum(this.series)(this.data, s, Math.min(s + per, n)) || 0);
      const top = Math.max(1, ...values);
      const bw = (per / n) * w;
      let bars = '';
      values.forEach((v, j) => {
        if (!v) return;
        const bh = Math.max((v / top) * (h - 4), 1);
        bars += `<rect class="ov-bar" x="${(j * bw).toFixed(1)}" y="${(h - 2 - bh).toFixed(1)}" width="${Math.max(bw - 0.5, 0.5).toFixed(1)}" height="${bh.toFixed(1)}"/>`;
      });
      this.overviewBars = { w, bars };
    }
    const x0 = (this.from / n) * w;
    const x1 = (this.to / n) * w;
    this.overview.innerHTML = `<svg xmlns="${SVG_NS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">`
      + `<rect class="ov-track" width="${w}" height="${h}" rx="6"/>${this.overviewBars.bars}`
      + `<rect class="ov-shade" width="${x0.toFixed(1)}" height="${h}"/>`
      + `<rect class="ov-shade" x="${x1.toFixed(1)}" width="${Math.max(w - x1, 0).toFixed(1)}" height="${h}"/>`
      + `<rect class="ov-window" x="${(x0 + 0.75).toFixed(1)}" y="0.75" width="${Math.max(x1 - x0 - 1.5, 2).toFixed(1)}" height="${h - 1.5}" rx="5"/></svg>`;
  }

  bindPlot(c) {
    const p = c.plot;
    const pointers = new Map(); // pointer id → its last x
    const plotW = () => p.clientWidth - PAD.l - PAD.r;
    const slotAt = (clientX) => {
      const x = clientX - p.getBoundingClientRect().left;
      return this.from + ((x - PAD.l) / plotW()) * (this.to - this.from);
    };
    const inData = (slot) => (slot >= this.from && slot < this.to ? slot : null);

    p.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.data) return;
      p.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, e.clientX);
      p.classList.add('dragging');
      if (e.pointerType !== 'mouse') this.setHover(inData(slotAt(e.clientX))); // a tap shows the values there
    });
    p.addEventListener('pointermove', (e) => {
      if (!this.data) return;
      if (!pointers.has(e.pointerId)) {
        if (e.pointerType === 'mouse') this.setHover(inData(slotAt(e.clientX)));
        return;
      }
      const last = pointers.get(e.pointerId);
      pointers.set(e.pointerId, e.clientX);
      if (pointers.size === 1) {
        this.pan((-(e.clientX - last) / plotW()) * (this.to - this.from));
      } else if (pointers.size === 2) {
        // Pinching: zoom by how much the fingers moved apart, around the point between them.
        const other = [...pointers].find(([id]) => id !== e.pointerId)[1];
        const before = Math.abs(last - other);
        const after = Math.abs(e.clientX - other);
        if (before > 8 && after > 8) this.zoom(before / after, slotAt((e.clientX + other) / 2));
      }
    });
    const up = (e) => {
      pointers.delete(e.pointerId);
      if (!pointers.size) p.classList.remove('dragging');
    };
    p.addEventListener('pointerup', up);
    p.addEventListener('pointercancel', up);
    p.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && !pointers.size) this.setHover(null);
    });
    p.addEventListener('wheel', (e) => {
      if (!this.data) return;
      if (e.ctrlKey || e.metaKey) { // also a pinch on a trackpad, in Chrome and Firefox
        e.preventDefault();
        this.zoom(Math.exp(e.deltaY * 0.005), slotAt(e.clientX));
      } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        this.pan((e.deltaX / plotW()) * (this.to - this.from));
      }
    }, { passive: false });
    // Safari reports a pinch on a trackpad as a gesture. (On a touch screen it does too, but
    // there the pointers above handle it.)
    let scale = 1;
    p.addEventListener('gesturestart', (e) => { e.preventDefault(); scale = 1; });
    p.addEventListener('gesturechange', (e) => {
      e.preventDefault();
      if (pointers.size || !this.data) return;
      this.zoom(scale / e.scale, slotAt(e.clientX));
      scale = e.scale;
    });
    p.addEventListener('dblclick', (e) => this.zoom(e.shiftKey ? 2 : 0.5, slotAt(e.clientX)));
    p.addEventListener('keydown', (e) => {
      const span = this.to - this.from;
      const step = {
        ArrowLeft: () => this.pan(-span / 8), ArrowRight: () => this.pan(span / 8),
        '+': () => this.zoom(0.5, this.from + span / 2), '=': () => this.zoom(0.5, this.from + span / 2),
        '-': () => this.zoom(2, this.from + span / 2),
      }[e.key];
      if (step && this.data) {
        e.preventDefault();
        step();
      }
    });
  }

  // In the overview, dragging the window scrolls it; pressing outside it moves it there first.
  bindOverview() {
    const o = this.overview;
    if (!o) return;
    let grab = null; // where in the window it was grabbed, in slots
    const slotAt = (clientX) => ((clientX - o.getBoundingClientRect().left) / o.clientWidth) * this.n;
    o.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.data) return;
      o.setPointerCapture(e.pointerId);
      o.classList.add('dragging');
      const slot = slotAt(e.clientX);
      const span = this.to - this.from;
      grab = slot >= this.from && slot <= this.to ? slot - this.from : span / 2;
      this.setWindow(slot - grab, slot - grab + span);
    });
    o.addEventListener('pointermove', (e) => {
      if (grab == null) return;
      const span = this.to - this.from;
      const from = slotAt(e.clientX) - grab;
      this.setWindow(from, from + span);
    });
    const up = () => { grab = null; o.classList.remove('dragging'); };
    o.addEventListener('pointerup', up);
    o.addEventListener('pointercancel', up);
  }
}
