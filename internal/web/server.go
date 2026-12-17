// Package web serves the Mensaplan Zürich website: one HTML page rendered on every request from
// the current menus, plus its CSS, JavaScript, fonts and dish photos.
package web

import (
	"embed"
	"encoding/json"
	"html"
	"html/template"
	"io/fs"
	"log/slog"
	"net/http"
	"slices"
	"sync"
	"time"

	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
	"mensaplan/internal/photos"
)

//go:embed templates static app
var files embed.FS

// Server holds what the handlers need.
type Server struct {
	Catalog *catalog.Catalog
	Store   *menu.Store
	Photos  http.Handler
	Zone    *time.Location
	Log     *slog.Logger
	// StaleAfter is how old a source's last successful refresh may be before /healthz lists
	// it as stale.
	StaleAfter time.Duration
	// Domain is the public domain (e.g. "mensa.miszori.dev") for absolute links in link
	// previews. Empty or "localhost": the address of the request is used.
	Domain string
	// Release is the version from the VERSION file, e.g. "1.0.0", shown by /healthz.
	Release string
	// Admin, if set, serves /admin and /admin/... (see package admin).
	Admin http.Handler
	// Stats, if set, receives the anonymous usage reports at POST /api/stats (see package
	// stats). Only then does the page send them and offer the setting to turn them off.
	Stats http.Handler

	page    *template.Template
	version string        // changes whenever a static file changes; see staticVersion
	launch  []launchImage // see launchImages

	days struct { // the last answer of dayHashes, see there
		sync.Mutex
		today   string
		changes uint64
		hashes  map[string]string
	}
}

// Handler returns the router with all routes.
func (s *Server) Handler() http.Handler {
	s.page = template.Must(template.New("page.html").Funcs(template.FuncMap{
		"price": formatPrice,
		// The feedback address, kept from Cloudflare's Email Obfuscation: for an address, it adds
		// a script to the end of the page that the page waits for, and offline the iPhone keeps
		// that request waiting, so app.js never ran. Cloudflare leaves out what is between these
		// comments, which html/template would otherwise remove.
		"email": func(address string) template.HTML {
			a := html.EscapeString(address)
			return template.HTML(`<!--email_off--><a href="mailto:` + a + `">` + a + `</a><!--/email_off-->`)
		},
		// The address of a dish's large photo, by its key.
		"largePhoto": func(key string) string { return "/photos/" + key + photos.LargeSuffix + ".jpg" },
	}).ParseFS(files, "templates/page.html"))

	static, _ := fs.Sub(files, "static")
	s.version = staticVersion(static)
	s.launch = launchImages(static)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", s.home)
	mux.Handle("GET /static/", http.StripPrefix("/static/", cacheStatic(serveStatic(static))))
	// Browsers, bookmarks and link previews ask for /favicon.ico on their own.
	mux.Handle("GET /favicon.ico", cacheStatic(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.ServeFileFS(w, r, static, "favicon.ico")
	})))
	// The service worker (offline copies of the menus) must come from the root to act on
	// every page. Browsers check it for a new version on each visit.
	mux.HandleFunc("GET /sw.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		serveCode(w, r, "sw.js")
	})
	mux.Handle("GET /photos/{file}", s.Photos)
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET /api/days", s.dayHashes)
	if s.Stats != nil {
		mux.Handle("POST /api/stats", s.Stats)
	}
	if s.Admin != nil {
		mux.Handle("GET /admin", s.Admin)
		mux.Handle("GET /admin/", s.Admin)
		mux.Handle("POST /admin/", s.Admin) // the buttons under Manage
	}
	return securityHeaders(mux)
}

// home renders the main page for the requested (or best) day.
func (s *Server) home(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	now := time.Now().In(s.Zone)
	// A link to a day that has passed (an old bookmark or shared link) moves on to today.
	// Without menus today, it drops the day instead, so the page picks the next day with
	// menus and says so. The redirect is temporary, because "today" changes.
	today := now.Format(time.DateOnly)
	if day := q.Get("day"); day != "" && day < today {
		if _, err := time.Parse(time.DateOnly, day); err == nil {
			if slices.Contains(s.Store.Dates(), today) {
				q.Set("day", today)
			} else {
				q.Del("day")
			}
			// Not kept by Cloudflare either: "today" changes at midnight.
			w.Header().Set("Cache-Control", "no-store")
			http.Redirect(w, r, "/?"+q.Encode(), http.StatusFound)
			return
		}
	}
	data := s.buildPage(pageLang, q.Get("day"), q.Get("meal"), now)
	data.SiteURL = s.siteURL(r)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	// Browsers always ask again, since menus change. Cloudflare may answer from a copy up to a
	// minute old, which is faster than asking the server when others just opened the page. The
	// page is the same for everyone (see pageLang); what depends on the time of day, like which
	// canteens are open, app.js works out in the browser.
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("CDN-Cache-Control", "max-age=60")
	if err := s.page.Execute(w, data); err != nil {
		s.Log.Error("rendering page", "err", err)
	}
}

// health answers as long as the server runs; Docker's health check uses it. It also says when
// each source last refreshed, and lists as "stale" those that have not refreshed successfully
// for StaleAfter (or never). Stale menus still count as healthy: restarting the container
// would not bring a source back. "empty" lists the FOOD2050 menu pages ("canteen/meal") that
// have loaded without any dishes for three refreshes in a row: most likely moved to a new URL.
func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	updated := s.Store.Updated()
	stale := []string{}
	for _, source := range []string{"eth", "food2050"} {
		if at, ok := updated[source]; !ok || time.Since(at) > s.StaleAfter {
			stale = append(stale, source)
		}
	}
	empty := s.Store.Empty()
	if empty == nil {
		empty = []string{} // [] rather than null, so a monitor can look for "empty": []
	}
	writeJSON(w, map[string]any{"status": "ok", "version": s.Release, "stale": stale, "empty": empty, "updated": updated, "days": s.Store.Dates()})
}

// siteURL is the address visitors use, e.g. "https://mensa.miszori.dev". Link previews
// (Open Graph) need absolute URLs. It comes from Domain, so a request's Host header can't put
// another address into the page. Only without one (trying it out locally) is the request's
// address used.
func (s *Server) siteURL(r *http.Request) string {
	if s.Domain != "" && s.Domain != "localhost" {
		return "https://" + s.Domain
	}
	scheme := "http"
	if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
		scheme = "https"
	}
	return scheme + "://" + r.Host
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}

// securityHeaders adds standard protective headers to every response. The page loads
// nothing from other sites except Cloudflare Web Analytics, so the content security policy
// can be strict.
func securityHeaders(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self' https://static.cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com; base-uri 'none'; frame-ancestors 'none'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Permissions-Policy", "geolocation=(self), camera=(), microphone=()") // location: sorting by distance
		h.ServeHTTP(w, r)
	})
}
