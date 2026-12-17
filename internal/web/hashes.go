package web

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"sync"
	"time"
)

// This file works out the hashes by which sw.js knows whether a saved page is current.

// pageHash is a short hash of what a day's page shows that can change: its menus (see
// menusHash), the program that renders them (its templates, texts, CSS and JavaScript), and
// whether it sends usage reports, which a restart with STATS changed turns on or off.
// sw.js compares it with the hashes /api/days lists, to know whether its saved copy of a page
// is current.
func pageHash(p pageData) string {
	sum := sha256.New()
	_ = json.NewEncoder(sum).Encode([]any{programVersion(), p.Menus, p.Stats})
	return hex.EncodeToString(sum.Sum(nil)[:6])
}

// menusHash is a short hash of the menus a day's page shows (a photo that arrives later
// included), its notice and the days in the picker. Not the footer's time of the last refresh,
// or the meal shown first, which depends on the time of day, and not the program: a deploy
// leaves it as it is. Opening the site, sw.js compares it between the saved copy shown and a
// newer one, to tell new menus, which show at once, from a deploy, which waits for the next
// start (see menusChanged in sw.js).
func menusHash(p pageData) string {
	sum := sha256.New()
	_ = json.NewEncoder(sum).Encode([]any{p.Date, p.Notice, p.Calendar, p.Canteens})
	return hex.EncodeToString(sum.Sum(nil)[:6])
}

// programVersion is a hash of the running program, which embeds the templates, texts and
// static files, so it changes with any change to how a page looks. Empty if the program
// can't be read; then only changes to the menus change the hashes.
var programVersion = sync.OnceValue(func() string {
	path, err := os.Executable()
	if err != nil {
		return ""
	}
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	sum := sha256.New()
	if _, err := io.Copy(sum, f); err != nil {
		return ""
	}
	return hex.EncodeToString(sum.Sum(nil)[:6])
})

// dayHashes lists the hash of each day's page (see pageHash), so sw.js can check all its
// saved copies with one small request instead of downloading each page again. Neither
// browsers nor Cloudflare keep it: it must be current.
func (s *Server) dayHashes(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, s.currentHashes(time.Now().In(s.Zone)))
}

// currentHashes is the hash of each day's page, by day. Every open page asks for them every 10
// seconds (see probe in app.js), and working them out means building every page, so they are
// kept until the menus or the date change: a running server's hashes depend on nothing else.
func (s *Server) currentHashes(now time.Time) map[string]string {
	s.days.Lock()
	defer s.days.Unlock()
	// Read before the menus: if they change meanwhile, the next request works them out again.
	today, changes := now.Format(time.DateOnly), s.Store.Changes()
	if s.days.hashes != nil && s.days.today == today && s.days.changes == changes {
		return s.days.hashes
	}
	hashes := map[string]string{}
	for _, d := range s.offered(today) {
		hashes[d] = s.buildPage(pageLang, d, "", now).Hash
	}
	s.days.today, s.days.changes, s.days.hashes = today, changes, hashes
	return hashes
}
