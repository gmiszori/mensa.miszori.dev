// Package photos serves dish photos in two sizes: a small square thumbnail for the dish list
// and a large one for an opened dish, in the photo's original shape but never taller than wide
// (a portrait photo is cropped to its middle square).
//
// The sources' photos are large (ETH 1920x1280, UZH about 1400x1400, a few hundred KB each),
// far too big for a phone. The first request for a photo downloads it once and saves both
// sizes on disk; every later request is served from those files.
//
// Pages link to /photos/<key>.jpg (thumbnail) and /photos/<key>-large3.jpg (see LargeSuffix),
// where key is menu.PhotoKey of the source URL. The handler only fetches URLs it can look up by key, i.e.
// photos of dishes on the menus, so it cannot be abused to download arbitrary addresses.
package photos

import (
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// Size is the thumbnail edge length in pixels: three times the 56px it is shown at, so it
// stays sharp on high-density phone screens.
const Size = 168

// LargeWidth is the width of the large photo: an opened dish shows it nearly as wide as a
// phone screen (about 350px), so this is sharp at well over twice that. With LargeQuality,
// such a photo is about 75 KB, little more than half of one 1080 pixels wide at quality 80,
// which phones download for every dish on every day they keep for offline use.
const LargeWidth = 828

// Quality and LargeQuality are the JPEG qualities of the thumbnail and the large photo.
const (
	Quality      = 80
	LargeQuality = 75
)

// LargeSuffix ends the large photo's name (<key>-large3.jpg). Its number goes up whenever
// the large photo's size, shape or quality change: browsers keep a photo for a month and the
// offline copies for as long as a page shows it, so only a new name makes them fetch the new
// one. The earlier names, -large and -large2 (before portrait photos were cropped), are still
// answered with the current photo.
const LargeSuffix = "-large3"

// ASCIISuffix marks a photo drawn as ASCII art, for the page's hidden Informatiker mode:
// /photos/<key>-ascii2.png is the thumbnail drawn so, /photos/<key>-ascii2-large.png the large
// photo. They are drawn from the saved photos by Handler.ASCII, in the background once a photo is
// downloaded (Handler.DrawASCII) or else on the first request, and saved next to them. Like
// LargeSuffix's, its number goes up whenever the drawing changes, so browsers fetch the new one.
const ASCIISuffix = "-ascii2"

// oldLargeSuffixes are the names of earlier sizes, answered like LargeSuffix; their files
// are deleted by Prune.
var oldLargeSuffixes = []string{"-large", "-large2"}

// Handler serves GET /photos/{file}, where file is "<key>.jpg" or "<key>-large3.jpg" (or an
// earlier name of the large photo, see LargeSuffix), or one of those drawn as ASCII art,
// "<key>-ascii2.png" or "<key>-ascii2-large.png" (see ASCIISuffix).
type Handler struct {
	Dir    string                                 // where thumbnails are cached
	Lookup func(key string) (url string, ok bool) // source URL of a photo key (menu.Store.PhotoURL)
	HTTP   *http.Client
	// Allowed lists the URL prefixes photos may be downloaded from, redirects included. The
	// URLs come from the menu sources; this keeps a broken or hostile source from making the
	// server request other addresses, such as ones inside the Docker network.
	Allowed []string
	// LogoSources lists the URL prefixes whose small images are logos rather than photos
	// (see minSide). Images from other sources are shown whatever their size.
	LogoSources []string
	Log         *slog.Logger // optional: gets the reason of each failed download
	// Gone, if set, is called with a photo's source URL when the source answers 404: the
	// photo was deleted there, usually because the canteen replaced it. The menus can then
	// look up the dish's current photo (refresh.Refresher.PhotoGone).
	Gone func(url string)
	// ASCII, if set, draws a saved photo as ASCII art (see ASCIISuffix): it reads the JPEG at
	// src, the thumbnail or (large) the large photo, and writes a PNG to dst. It is called once
	// per file and one at a time. Without it, ASCII photos are not found, and the page shows the
	// photos themselves instead.
	ASCII func(src, dst string, large bool) error
	// Count, if set, is called once for every download with its outcome: "downloaded",
	// "gone" (404), "logo" (a placeholder, not a photo) or "failed" (see monitor.CountPhoto).
	Count func(outcome string)

	drawing  sync.Mutex // held while ASCII draws a photo
	mu       sync.Mutex
	undrawn  []string             // keys of saved photos for DrawASCII to draw
	drawSoon chan struct{}        // tells DrawASCII that undrawn has some; nil unless it runs
	inFlight map[string]*download // photos being downloaded right now, by key
	failed   map[string]Failure   // the last failed download of a photo, by key
	files    int                  // photo files on disk after the last Prune
	bytes    int64                // their size
	slots    chan struct{}        // one per running download, at most maxDownloads
	resizing *budget              // memory used for resizing, at most maxResizing
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	file := r.PathValue("file")
	if name, ok := strings.CutSuffix(file, ".png"); ok {
		h.serveASCII(w, r, name)
		return
	}
	name, ok := strings.CutSuffix(file, ".jpg")
	key, large := largeKey(name)
	if !ok || !validKey(key) {
		http.NotFound(w, r)
		return
	}
	path := h.photoPath(key, large)
	if !h.available(w, r, key, path) {
		return
	}
	// A key always stands for the same source URL, so browsers may keep it for a long time.
	w.Header().Set("Cache-Control", "public, max-age=2592000, immutable")
	http.ServeFile(w, r, path)
}

// photoPath is where the thumbnail of key is saved, or with large its large photo.
func (h *Handler) photoPath(key string, large bool) string {
	if large {
		return filepath.Join(h.Dir, key+LargeSuffix+".jpg")
	}
	return filepath.Join(h.Dir, key+".jpg")
}

// available makes sure the photo of key is saved at path, downloading it if it isn't yet. If
// that fails, it answers the request with the reason and returns false.
func (h *Handler) available(w http.ResponseWriter, r *http.Request, key, path string) bool {
	none := filepath.Join(h.Dir, key+".logo") // marks keys that turned out not to be photos
	if _, err := os.Stat(none); err == nil {
		http.NotFound(w, r)
		return false
	}
	if _, err := os.Stat(path); err == nil {
		return true
	}
	url, known := h.Lookup(key)
	if !known {
		http.NotFound(w, r)
		return false
	}
	err := h.fetchOnce(url, key)
	if errors.Is(err, errNotAPhoto) {
		_ = os.WriteFile(none, nil, 0o644)
		http.NotFound(w, r)
		return false
	}
	if err != nil {
		http.Error(w, "photo unavailable", http.StatusBadGateway)
		return false
	}
	return true
}

// Failure is a photo whose last download failed.
type Failure struct {
	Key string
	URL string
	Err string
	At  time.Time
}

// Status is what the admin page shows about the photos.
type Status struct {
	Files    int       // photo files on disk after the last Prune (two per photo)
	Bytes    int64     // their size
	Failures []Failure // photos on the menus whose last download failed, newest first
}

// Status returns the photo cache's size and the photos that currently fail.
func (h *Handler) Status() Status {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := Status{Files: h.files, Bytes: h.bytes}
	for key, f := range h.failed {
		if h.Lookup != nil {
			if _, known := h.Lookup(key); !known {
				continue // no longer on any menu
			}
		}
		s.Failures = append(s.Failures, f)
	}
	slices.SortFunc(s.Failures, func(a, b Failure) int { return b.At.Compare(a.At) })
	return s
}

// Retry downloads a photo again now, also if its last download failed less than retryAfter ago.
func (h *Handler) Retry(key string) error {
	url, ok := h.Lookup(key)
	if !ok {
		return fmt.Errorf("no photo %q on the menus", key)
	}
	h.mu.Lock()
	delete(h.failed, key)
	h.mu.Unlock()
	return h.fetchOnce(url, key)
}

// saved reports whether both sizes of a photo are on disk.
func (h *Handler) saved(key string) bool {
	for _, name := range []string{key + ".jpg", key + LargeSuffix + ".jpg"} {
		if _, err := os.Stat(filepath.Join(h.Dir, name)); err != nil {
			return false
		}
	}
	return true
}

// largeKey splits the name of a photo file (without .jpg) into its key and whether it is the
// large photo, by its current or an earlier name.
func largeKey(name string) (key string, large bool) {
	for _, suffix := range append([]string{LargeSuffix}, oldLargeSuffixes...) {
		if key, ok := strings.CutSuffix(name, suffix); ok {
			return key, true
		}
	}
	return name, false
}

// Prune deletes cached photos whose key Lookup no longer knows, i.e. photos of dishes that
// are no longer on any menu, large photos of an earlier size (see LargeSuffix), photos drawn
// as ASCII art of an earlier kind (see ASCIISuffix), and temporary
// files left behind by a crash. It also counts the photos left, for Status.
func (h *Handler) Prune() (removed int, err error) {
	entries, err := os.ReadDir(h.Dir)
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	files, size := 0, int64(0)
	for _, e := range entries {
		name := e.Name()
		stale := false
		if strings.HasSuffix(name, ".tmp") {
			info, err := e.Info()
			stale = err == nil && time.Since(info.ModTime()) > time.Hour
		} else if strings.HasSuffix(name, ".none") {
			// Markers of earlier versions, which also turned away small real photos: removed,
			// so those photos are tried again.
			stale = true
		} else if base, _, _ := strings.Cut(name, "."); strings.HasSuffix(name, ".png") {
			// Drawn as ASCII art: kept as long as its photo, unless drawn by an earlier
			// ASCIISuffix.
			key, _, ok := asciiKey(base)
			_, known := h.Lookup(key)
			stale = !ok || !known
		} else {
			key, large := largeKey(base)
			_, known := h.Lookup(key)
			stale = !known || large && base != key+LargeSuffix
		}
		if stale && os.Remove(filepath.Join(h.Dir, name)) == nil {
			removed++
			continue
		}
		if strings.HasSuffix(name, ".jpg") {
			if info, err := e.Info(); err == nil {
				files++
				size += info.Size()
			}
		}
	}
	h.mu.Lock()
	h.files, h.bytes = files, size
	for key := range h.failed {
		if _, known := h.Lookup(key); !known {
			delete(h.failed, key) // no longer on any menu
		}
	}
	h.mu.Unlock()
	return removed, nil
}

// validKey accepts only lowercase hex, so a key can never escape the cache folder.
func validKey(key string) bool {
	if key == "" || len(key) > 64 {
		return false
	}
	for _, r := range key {
		if !(r >= '0' && r <= '9' || r >= 'a' && r <= 'f') {
			return false
		}
	}
	return true
}
