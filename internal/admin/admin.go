// Package admin serves /admin: a page for the site's operator showing what happens behind the
// scenes: the server's load, the menu refreshes, the photo downloads and the latest warnings
// and errors (see package monitor), and the anonymous usage statistics. Its buttons fetch menus
// and photos again, and acknowledge warnings and errors (manage.go).
//
// It is meant to sit behind Cloudflare Access, which asks for the login; every request is
// checked for Access's signed token as well (see Access). Without Access configured, main.go
// doesn't serve the page at all, except for local development.
package admin

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"html/template"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
	"mensaplan/internal/photos"
	"mensaplan/internal/script"
)

//go:embed admin.html admin.css app
var files embed.FS

// adminJS is admin.js, joined from its parts, the files in app/ (see script.Join).
var adminJS = script.Join(files, "app", []string{
	"base",     // numbers and times as text
	"charts",   // what each chart shows
	"kinds",    // the kinds of timeline: minutes, days, a day's clock
	"timeline", // a timeline and its charts, drawn and zoomed
	"weekdays", // the charts by weekday
	"tables",   // the sidebar, the usage table, the refreshes
	"live",     // the page keeps itself up to date
	"manage",   // the buttons
	"start",    // sets the page up
})

var page = template.Must(template.ParseFS(files, "admin.html"))

// Page serves the admin page (/admin), the data for its charts (/admin/data.json), and its CSS
// and JS.
type Page struct {
	Monitor *monitor.Monitor
	Photos  *photos.Handler
	Store   *menu.Store
	Catalog *catalog.Catalog
	Zone    *time.Location
	Release string // the running version
	// StaticVersion is the site's static files' version (web.Server.StaticVersion): the page
	// uses the site's stylesheet.
	StaticVersion string
	StaleAfter    time.Duration // as in web.Server: when a source counts as stale
	// Access checks the Cloudflare Access token. Nil means no check: only for local
	// development (ADMIN_DEV=1, see main.go).
	Access  *Access
	Fetcher Fetcher // optional: without it, Manage has no buttons for the menus
	Log     *slog.Logger

	retrying atomic.Int32 // photos being downloaded again (retryPhotos)
	fetches  limiter
	refused  refusals
}

func (p *Page) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	if p.Access != nil {
		if _, err := p.Access.Check(r); err != nil {
			// Cloudflare turns away anyone not logged in, so a refused request reached the
			// server some other way: worth a warning.
			if n := p.refused.add(time.Now()); n > 0 {
				p.Log.Warn("admin page refused", "requests", n, "err", err)
			}
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
	}
	if r.Method == http.MethodPost {
		p.act(w, r)
		return
	}
	switch r.URL.Path {
	case "/admin":
		refreshes, _ := strconv.Atoi(r.URL.Query().Get("refreshes"))
		v := p.view(refreshes)
		var b strings.Builder
		if err := page.Execute(&b, v); err != nil {
			p.Log.Error("rendering the admin page failed", "err", err)
			http.Error(w, "rendering failed", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(b.String()))
	case "/admin/data.json":
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(p.data())
	case "/admin/manage.json":
		p.progress(w)
	case "/admin/admin.css":
		http.ServeFileFS(w, r, files, "admin.css")
	case "/admin/admin.js":
		http.ServeContent(w, r, "admin.js", time.Time{}, bytes.NewReader(adminJS))
	default:
		http.NotFound(w, r)
	}
}

type view struct {
	Problems      bool // something in the health part needs a look: it gets a red dot
	Unseen        unseen
	Now           string
	Clock         string // the time of day, with seconds
	ClockMS       int64  // the same as Unix milliseconds, from which admin.js goes on
	Release       string
	StaticVersion string
	Uptime        string
	Tiles         []tile
	Sources       []source
	Portions      portionsView
	Empty         []string // FOOD2050 pages listed as empty by /healthz
	Days          []dayRow
	Runs          runsView
	Photos        photoView
	Usage         usageView
	Logs          []logRow
	CanFetch      bool     // there is a Fetcher
	Targets       []target // what Manage can fetch
	Failing       []target // those whose latest fetch failed
}

// unseen is what hasn't been acknowledged yet. That is only about warnings and errors, which
// stay after their cause has gone; what fails right now is a problem in any case.
type unseen struct {
	Text   string // e.g. "server errors, 3 warnings or errors in the log"; "" if there is nothing
	Status string // the class of the status dot: "closed" if it makes a problem, else "warn"
	Until  int64  // when the page was made, in Unix nanoseconds: what came later wasn't on it
}

type tile struct {
	Label, Value, Note string
	Status             string // "", "good", "warning" or "critical"
}

type source struct {
	Name, Updated string
	Stale         bool
}

// portionsView is the line about the weights of ETH's portions, below the sources.
type portionsView struct {
	Status string // the class of the status dot, "" if no refresh has tried to read them
	Text   string
}

type dayRow struct {
	Date                                                          string
	Requests, Errors, Refreshes, RefreshFailures                  int
	PhotoDownloads, PhotoGone, PhotoFailures, PhotoLogos, Reports int
}

// runsPerPage is how many refreshes the table shows at a time.
const runsPerPage = 20

// runsView is one page of the table of refreshes, newest first.
type runsView struct {
	Rows         []runRow
	Page, Pages  int // from 1
	Newer, Older int // the pages before and after this one; 0 if there is none
}

type runRow struct {
	ID                         string
	Start, Took, ETH, Food2050 string
	OK, Empty, Failed          int
	Fetched, Cached, DFailed   int
	Status                     string
	Error                      string // ETH's and FOOD2050's errors in full: the table cuts them
	Manual                     bool   // started under Manage
	Photo                      bool   // started for a deleted photo
	Cells                      []cell // ETH, its portions' weights, then each menu page: shown when the row is clicked
}

// cell is how ETH, its portions' weights or one menu page did in a refresh.
type cell struct {
	Name          string
	Class, Symbol string
	Status        string // the class of the status dot beside Text, "" for none
	Text          string // "ok", "no dishes in any week", "failed: ..."
}

type photoView struct {
	Files, Size string
	Failures    []photoRow
}

type photoRow struct {
	Key, URL, Err, When string
}

// view collects what the page shows. refreshes is the page of the table of refreshes, from 1.
func (p *Page) view(refreshes int) view {
	snap := p.Monitor.Snapshot()
	now := snap.Now.In(p.Zone)
	v := view{
		Now:           now.Format("Mon 02.01.2006 15:04"),
		Clock:         now.Format(time.TimeOnly),
		ClockMS:       now.UnixMilli(),
		Release:       p.Release,
		StaticVersion: p.StaticVersion,
		Uptime:        duration(now.Sub(snap.Started)),
	}
	v.Sources, v.Empty = p.sources(now)
	v.Portions = p.portions(snap, now)
	v.CanFetch, v.Targets = p.Fetcher != nil, p.targets(snap, now)
	v.Failing = failing(v.Targets)
	v.Tiles = p.tiles(snap, now, len(v.Failing))
	v.Days = p.days(snap, now)
	v.Runs = p.runs(snap, refreshes)
	v.Photos = p.photos(now)
	v.Usage = p.usage(snap, now)
	logged := 0 // warnings and errors in the list that aren't acknowledged
	if p.Monitor.Logs != nil {
		entries := p.Monitor.Logs.Entries()
		v.Logs = p.logRows(entries, now)
		for i := range v.Logs {
			v.Logs[i].Acked = !v.Logs[i].latest.After(snap.Acked)
		}
		for _, e := range entries {
			if !e.Time.After(snap.Acked) {
				break // newest first: the others are acknowledged too
			}
			logged++
			if e.Level >= slog.LevelError && now.Sub(e.Time) < 24*time.Hour {
				v.Problems = true
			}
		}
	}
	var parts []string
	if snap.LastError.After(snap.Acked) && now.Sub(snap.LastError) < 24*time.Hour {
		v.Problems = true
		parts = append(parts, "server errors")
	}
	if logged > 0 {
		parts = append(parts, count(logged)+" in the list of warnings and errors")
	}
	v.Unseen = unseen{Text: strings.Join(parts, ", "), Status: "warn", Until: snap.Now.UnixNano()}
	if v.Problems {
		v.Unseen.Status = "closed"
	}
	// The tiles mark server errors not acknowledged yet, a failed refresh and failing photos.
	for _, t := range v.Tiles {
		if t.Status == "warning" || t.Status == "critical" {
			v.Problems = true
		}
	}
	for _, s := range v.Sources {
		v.Problems = v.Problems || s.Stale
	}
	v.Problems = v.Problems || len(v.Empty) > 0
	return v
}

func (p *Page) sources(now time.Time) ([]source, []string) {
	updated := p.Store.Updated()
	var out []source
	for _, name := range []string{"eth", "food2050"} {
		s := source{Name: map[string]string{"eth": "ETH", "food2050": "FOOD2050"}[name], Updated: "never", Stale: true}
		if at, ok := updated[name]; ok {
			s.Updated = when(at.In(p.Zone), now) + " (" + duration(now.Sub(at)) + " ago)"
			s.Stale = now.Sub(at) > p.StaleAfter
		}
		out = append(out, s)
	}
	return out, p.Store.Empty()
}

// portions says how the latest reading of the portions' weights went. A failure is no problem
// that Health turns red for: the menus are complete, and the weights known from before stay.
func (p *Page) portions(snap monitor.Snapshot, now time.Time) portionsView {
	failed := ""
	for _, r := range slices.Backward(snap.Runs) {
		if r.Portions == nil {
			continue
		}
		at := r.Start.In(p.Zone)
		switch {
		case r.Portions.Err != "" && failed == "":
			failed = r.Portions.Err
		case r.Portions.Err == "" && failed == "":
			return portionsView{"open", found(*r.Portions) + ", last read " + when(at, now) + " (" + duration(now.Sub(at)) + " ago)"}
		case r.Portions.Err == "":
			return portionsView{"warn", "not read since " + when(at, now) + ", keeping the earlier ones: " + failed}
		}
	}
	if failed != "" {
		return portionsView{"warn", "can't be read: " + failed}
	}
	return portionsView{}
}

// found is how many dishes have a weight, e.g. "230 of 242 ETH dishes".
func found(p monitor.Portions) string {
	return fmt.Sprintf("%d of %d ETH dishes", p.Found, p.Dishes)
}

// tiles are the headline numbers, all over the last 24 hours. failing is how many targets
// failed when they were last fetched.
func (p *Page) tiles(snap monitor.Snapshot, now time.Time, failing int) []tile {
	since := now.Add(-24 * time.Hour).Unix()
	var requests, pages, errors int
	var pageTime monitor.Histogram
	var last *monitor.Minute
	for i, m := range snap.Minutes {
		if m.Heap > 0 {
			last = &snap.Minutes[i]
		}
		if m.At < since {
			continue
		}
		requests += visitors(m)
		pages += m.Requests[monitor.GroupPage]
		errors += m.Status[4]
		for j := range pageTime {
			pageTime[j] += m.PageTime[j]
		}
	}
	tiles := []tile{
		{Label: "Requests", Value: count(requests), Note: "last 24 h, without health checks and this page"},
		{Label: "Page loads", Value: count(pages), Note: "that reached the server (not Cloudflare's copy or offline)"},
	}
	errTile := tile{Label: "Server errors", Value: count(errors), Note: "5xx, last 24 h", Status: "good"}
	switch {
	case errors > 0 && snap.LastError.After(snap.Acked):
		errTile.Status = "critical"
	case errors > 0:
		errTile.Note += ", acknowledged"
	}
	tiles = append(tiles, errTile)
	p95 := "–"
	if v, ok := percentile(pageTime, 0.95); ok {
		p95 = "≤ " + ms(v)
	}
	tiles = append(tiles, tile{Label: "Page time p95", Value: p95, Note: "last 24 h"})
	if last != nil {
		tiles = append(tiles, tile{Label: "Memory", Value: mib(float64(last.Memory)), Note: fmt.Sprintf("heap %s, %d goroutines", mib(float64(last.Heap)), last.Goroutines)})
	}
	// The last refresh of everything. What failed in it and has been fetched since isn't
	// failing any more.
	for _, r := range slices.Backward(snap.Runs) {
		if len(r.Only) > 0 {
			continue
		}
		t := tile{Label: "Last refresh", Value: duration(now.Sub(r.Start)) + " ago", Note: "took " + duration(r.Took), Status: "good"}
		if failing > 0 {
			t.Status, t.Note = "critical", fmt.Sprintf("%d failing; took %s", failing, duration(r.Took))
		}
		tiles = append(tiles, t)
		break
	}
	photos := len(p.Photos.Status().Failures)
	t := tile{Label: "Failing photos", Value: count(photos), Note: "on the menus now", Status: "good"}
	if photos > 0 {
		t.Status = "warning"
	}
	return append(tiles, t)
}

// days builds the table of the last two weeks, newest first.
func (p *Page) days(snap monitor.Snapshot, now time.Time) []dayRow {
	var rows []dayRow
	for i := range 14 {
		day := now.AddDate(0, 0, -i)
		if d, ok := snap.Days[day.Format(time.DateOnly)]; ok {
			rows = append(rows, dayRow{Date: day.Format("Mon 02.01."), Requests: d.Requests, Errors: d.Errors,
				Refreshes: d.Refreshes, RefreshFailures: d.RefreshFailures, PhotoDownloads: d.PhotoDownloads,
				PhotoGone: d.PhotoGone, PhotoFailures: d.PhotoFailures, PhotoLogos: d.PhotoLogos, Reports: d.Usage["reports"]})
		}
	}
	return rows
}

// runs lists one page of the kept refreshes, newest first. A page past either end gives the
// nearest one there is.
func (p *Page) runs(snap monitor.Snapshot, page int) runsView {
	n := len(snap.Runs)
	v := runsView{Pages: max((n+runsPerPage-1)/runsPerPage, 1)}
	v.Page = min(max(page, 1), v.Pages)
	v.Newer = v.Page - 1
	if v.Page < v.Pages {
		v.Older = v.Page + 1
	}
	newest := n - 1 - (v.Page-1)*runsPerPage
	for i := newest; i >= 0 && i > newest-runsPerPage; i-- {
		r := snap.Runs[i]
		row := runRow{ID: strconv.FormatInt(r.Start.UnixNano(), 10), Start: r.Start.In(p.Zone).Format("Mon 02.01. 15:04"), Took: duration(r.Took), ETH: "ok", Food2050: r.Food2050,
			Fetched: r.DetailsFetched, Cached: r.DetailsCached, DFailed: r.DetailsFailed, Status: "good", Manual: r.Manual, Photo: r.Photo, Cells: p.cells(r)}
		if r.ETH != "" {
			row.ETH = r.ETH
		} else if !r.Includes(monitor.TargetETH) {
			row.ETH = "–"
		}
		var errs []string
		if r.ETH != "" {
			errs = append(errs, "ETH: "+r.ETH)
		}
		if r.Portions != nil && r.Portions.Err != "" {
			errs = append(errs, "Portion weights: "+r.Portions.Err)
		}
		if r.Food2050 != "" {
			errs = append(errs, "FOOD2050: "+r.Food2050)
		}
		row.Error = strings.Join(errs, "; ")
		for _, pg := range r.Pages {
			switch pg.Result {
			case monitor.PageOK:
				row.OK++
			case monitor.PageEmpty:
				row.Empty++
			case monitor.PageFailed:
				row.Failed++
			}
		}
		if r.Failed() {
			row.Status = "critical"
		}
		v.Rows = append(v.Rows, row)
	}
	return v
}

// cells are the results of one refresh: ETH's, that of its portions' weights if it read them, then
// each menu page's in the catalog's order.
func (p *Page) cells(r monitor.Run) []cell {
	ok := cell{Class: "good", Status: "open", Text: "ok"}
	none := cell{Class: "none", Text: "not in this refresh"}
	failed := func(err string) cell {
		return cell{Class: "critical", Symbol: "✕", Status: "closed", Text: "failed: " + err}
	}
	eth := ok
	if r.ETH != "" {
		eth = failed(r.ETH)
	} else if !r.Includes(monitor.TargetETH) {
		eth = none
	}
	eth.Name = "ETH (all canteens)"
	cells := []cell{eth}
	if r.Portions != nil {
		weights := ok
		weights.Text = found(*r.Portions)
		if r.Portions.Err != "" {
			weights = cell{Class: "warning", Symbol: "–", Status: "warn", Text: "failed: " + r.Portions.Err}
		}
		weights.Name = "ETH portion weights"
		cells = append(cells, weights)
	}
	for _, c := range p.Catalog.Canteens {
		for _, page := range c.Food2050 {
			cl := none
			for _, pg := range r.Pages {
				if pg.Canteen != c.ID || pg.Meal != page.Meal {
					continue
				}
				switch pg.Result {
				case monitor.PageOK:
					cl = ok
				case monitor.PageEmpty:
					cl = cell{Class: "warning", Symbol: "–", Status: "warn", Text: "no dishes in any week"}
				case monitor.PageFailed:
					cl = failed(pg.Err)
				}
			}
			cl.Name = c.Name + " · " + page.Meal
			cells = append(cells, cl)
		}
	}
	return cells
}

func (p *Page) photos(now time.Time) photoView {
	s := p.Photos.Status()
	v := photoView{Files: count(s.Files), Size: mib(float64(s.Bytes))}
	for _, f := range s.Failures {
		v.Failures = append(v.Failures, photoRow{Key: f.Key, URL: f.URL, Err: f.Err, When: when(f.At.In(p.Zone), now)})
	}
	return v
}
