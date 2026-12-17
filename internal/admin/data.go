package admin

import (
	"math"
	"time"

	"mensaplan/internal/monitor"
	"mensaplan/internal/stats"
)

// This file is /admin/data.json: the charts' data.

// chartData is what admin.js draws: the server's load minute by minute over the kept minutes,
// the browsers and requests over the kept days, and when browsers first open the site. A
// value is null where nothing was measured: the server wasn't running.
type chartData struct {
	Now      int64       `json:"now"` // Unix seconds
	Minutes  minuteData  `json:"minutes"`
	Usage    usageData   `json:"usage"`
	Clock    clockData   `json:"clock"`
	Features featureData `json:"features"`
	Weekdays []weekday   `json:"weekdays"` // Monday to Sunday
	Week     []weekDay   `json:"week"`     // Monday to Sunday
}

// weekdayWeeks is how many weeks back the averages per weekday go.
const weekdayWeeks = 4

// weekday is the average number of usage reports on one day of the week, over its days in the
// last weekdayWeeks weeks, newest first. Average is null without any.
type weekday struct {
	Average *float64     `json:"average"`
	Days    []dayReports `json:"days"`
}

// weekDay is the usage reports of one day of this week, or of last week for the weekdays that
// aren't over yet. Reports is null without a full day of statistics (see fullDays).
type weekDay struct {
	Date    string `json:"date"` // YYYY-MM-DD, in Zurich
	Reports *int   `json:"reports"`
	Current bool   `json:"current"` // of this week
}

type dayReports struct {
	Date    string `json:"date"` // YYYY-MM-DD, in Zurich
	Reports int    `json:"reports"`
}

// featureData is, for each field of the usage reports, how many reports had each of its
// values on each of the kept days. A day is null where nothing was recorded: the server wasn't
// running.
type featureData struct {
	Start   string              `json:"start"`   // the first day, YYYY-MM-DD, in Zurich
	Reports []*int              `json:"reports"` // all reports
	Values  map[string][]string `json:"values"`  // each field's values, in order
	Counts  map[string][]*int   `json:"counts"`  // by "field=value"
}

// usageData is the browsers and requests over the kept days, in 10-minute slots from the first
// day's midnight. From Fine on (the last days, for which requests are kept per minute) every
// slot has its own value; before that, a day has one total, in its 12:00 slot, and admin.js
// shows those days only as a whole.
type usageData struct {
	Start    int64  `json:"start"`    // the first slot's start, Unix seconds: midnight in Zurich
	Fine     int    `json:"fine"`     // the first slot with 10-minute values, at a midnight
	Browsers []*int `json:"browsers"` // usage reports, by when they arrived
	Requests []*int `json:"requests"` // visitors'
}

// clockData is the time of day the usage reports arrived over the last 7 days, in 10-minute
// slots from 00:00: when browsers first opened the site each day.
type clockData struct {
	Reports []int `json:"reports"`
}

type minuteData struct {
	Start    int64                `json:"start"`    // the first minute's start, Unix seconds
	Bounds   []float64            `json:"bounds"`   // the page-time histograms' bucket bounds, ms
	Requests []*int               `json:"requests"` // visitors'
	Errors   []*int               `json:"errors"`   // 5xx
	Page     []*monitor.Histogram `json:"page"`     // page-request durations; null without any
	Memory   []*float64           `json:"memory"`   // the container's, MiB
	CPU      []*float64           `json:"cpu"`      // percent of one core
}

func (p *Page) data() chartData {
	snap := p.Monitor.Snapshot()
	now := snap.Now.In(p.Zone)
	d := chartData{Now: now.Unix()}

	const n = monitor.MinuteSlots
	m := &d.Minutes
	m.Start = now.Unix()/60*60 - (n-1)*60
	m.Bounds = monitor.LatencyBounds[:]
	m.Requests, m.Errors = make([]*int, n), make([]*int, n)
	m.Page, m.Memory, m.CPU = make([]*monitor.Histogram, n), make([]*float64, n), make([]*float64, n)
	for _, min := range snap.Minutes {
		i := (min.At - m.Start) / 60
		if min.At == 0 || i < 0 || i >= n {
			continue
		}
		requests := visitors(min)
		m.Requests[i], m.Errors[i] = &requests, &min.Status[4]
		if sum(min.PageTime[:]) > 0 {
			m.Page[i] = &min.PageTime
		}
		if min.Memory > 0 { // sampled
			memory := round1(float64(min.Memory) / (1 << 20))
			cpu := round1(min.CPU / 60 * 100)
			m.Memory[i], m.CPU[i] = &memory, &cpu
		}
	}

	d.Usage = p.usageData(snap, now, m.Start)

	first := now.AddDate(0, 0, -(monitor.KeepDays - 1))
	f := &d.Features
	f.Start, f.Values, f.Counts = first.Format(time.DateOnly), map[string][]string{}, map[string][]*int{}
	for _, field := range usageFields {
		f.Values[field.name] = stats.Fields[field.name]
		for _, value := range stats.Fields[field.name] {
			f.Counts[field.name+"="+value] = make([]*int, monitor.KeepDays)
		}
	}
	f.Reports = make([]*int, monitor.KeepDays)
	for i := range monitor.KeepDays {
		day, ok := snap.Days[first.AddDate(0, 0, i).Format(time.DateOnly)]
		if !ok {
			continue
		}
		f.Reports[i] = ptr(day.Usage["reports"])
		for key, counts := range f.Counts {
			counts[i] = ptr(day.Usage[key])
		}
	}

	d.Weekdays, d.Week = weekdays(snap, now), week(snap, now)

	d.Clock.Reports = make([]int, 24*6)
	for i := range 7 {
		for key, n := range snap.Days[now.AddDate(0, 0, -i).Format(time.DateOnly)].Usage {
			if at, err := time.Parse("at=15:04", key); err == nil {
				d.Clock.Reports[(at.Hour()*60+at.Minute())/10] += n
			}
		}
	}
	return d
}

// fullDays returns a lookup of a past day's usage reports, by date, for full days only: the
// first day with reports began before the statistics were turned on. Days on which the server
// wasn't running at all are missing too; days it ran without a report count as 0.
func fullDays(snap monitor.Snapshot) func(date string) (reports int, ok bool) {
	first := ""
	for date, d := range snap.Days {
		if d.Usage["reports"] > 0 && (first == "" || date < first) {
			first = date
		}
	}
	return func(date string) (int, bool) {
		d, ok := snap.Days[date]
		return d.Usage["reports"], ok && first != "" && date > first
	}
}

// mondayIndex numbers a weekday from 0 for Monday.
func mondayIndex(t time.Time) int { return (int(t.Weekday()) + 6) % 7 }

// weekdays averages the usage reports per weekday, over full days, without today.
func weekdays(snap monitor.Snapshot, now time.Time) []weekday {
	out := make([]weekday, 7)
	for i := range out {
		out[i].Days = []dayReports{}
	}
	reports := fullDays(snap)
	for i := 1; i <= 7*weekdayWeeks; i++ {
		day := now.AddDate(0, 0, -i)
		date := day.Format(time.DateOnly)
		if n, ok := reports(date); ok {
			w := &out[mondayIndex(day)]
			w.Days = append(w.Days, dayReports{Date: date, Reports: n})
		}
	}
	for i := range out {
		if n := len(out[i].Days); n > 0 {
			total := 0
			for _, d := range out[i].Days {
				total += d.Reports
			}
			average := float64(total) / float64(n)
			out[i].Average = &average
		}
	}
	return out
}

// week lists the usage reports of this week's days up to yesterday, and last week's from
// today's weekday on.
func week(snap monitor.Snapshot, now time.Time) []weekDay {
	out := make([]weekDay, 7)
	reports := fullDays(snap)
	for i := 1; i <= 7; i++ {
		day := now.AddDate(0, 0, -i)
		d := weekDay{Date: day.Format(time.DateOnly), Current: i <= mondayIndex(now)}
		if n, ok := reports(d.Date); ok {
			d.Reports = &n
		}
		out[mondayIndex(day)] = d
	}
	return out
}

// usageData builds the browsers and requests in 10-minute slots (see usageData). minutes is
// the first kept minute.
func (p *Page) usageData(snap monitor.Snapshot, now time.Time, minutes int64) usageData {
	const slot = 10 * 60
	midnight := func(t time.Time) time.Time { return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, p.Zone) }
	first := midnight(now.AddDate(0, 0, -(monitor.KeepDays - 1)))
	u := usageData{Start: first.Unix()}
	n := int((now.Unix()-u.Start)/slot) + 1
	index := func(t time.Time) int { return int((t.Unix() - u.Start) / slot) }
	// 10-minute values from the first midnight the minutes cover in full.
	fine := midnight(time.Unix(minutes, 0).In(p.Zone))
	if fine.Unix() < minutes {
		fine = fine.AddDate(0, 0, 1)
	}
	u.Fine = min(index(fine), n)
	u.Browsers, u.Requests = make([]*int, n), make([]*int, n)
	add := func(series []*int, i, v int) {
		if series[i] == nil {
			series[i] = new(int)
		}
		*series[i] += v
	}

	for _, m := range snap.Minutes {
		if i := int((m.At - u.Start) / slot); m.At != 0 && i >= u.Fine && i < n {
			add(u.Requests, i, visitors(m))
			add(u.Browsers, i, 0) // the server ran then: no report is 0, not missing
		}
	}
	for day := first; !day.After(now); day = day.AddDate(0, 0, 1) {
		d, ok := snap.Days[day.Format(time.DateOnly)]
		if !ok {
			continue
		}
		if noon := index(day.Add(12 * time.Hour)); noon < u.Fine {
			add(u.Requests, noon, d.Requests)
			add(u.Browsers, noon, d.Usage["reports"])
			continue
		}
		for key, count := range d.Usage {
			if at, err := time.Parse("at=15:04", key); err == nil {
				t := time.Date(day.Year(), day.Month(), day.Day(), at.Hour(), at.Minute(), 0, 0, p.Zone)
				if i := index(t); i >= u.Fine && i < n {
					add(u.Browsers, i, count)
				}
			}
		}
	}
	return u
}

// visitors counts a minute's requests from visitors: without health checks and the admin page.
func visitors(m monitor.Minute) int {
	n := 0
	for g, c := range m.Requests {
		if monitor.Group(g).Visitors() {
			n += c
		}
	}
	return n
}

func ptr(v int) *int { return &v }

func round1(v float64) float64 { return math.Round(v*10) / 10 }
