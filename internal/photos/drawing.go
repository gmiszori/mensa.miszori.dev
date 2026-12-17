package photos

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// drawRest is how long DrawASCII rests after each drawing, as a multiple of the time the drawing
// took: with 3, it uses at most a quarter of one processor core, so it never slows the site down.
const drawRest = 3

// DrawASCII draws every saved photo as ASCII art ahead of the first request for it (see
// ASCIISuffix), until ctx is cancelled: first those saved before it started that have no drawing
// yet, then each photo once it is downloaded. It draws one at a time and rests in between, so
// visitors don't notice. A photo asked for before its turn is drawn right away (serveASCII).
func (h *Handler) DrawASCII(ctx context.Context) {
	if h.ASCII == nil {
		return
	}
	// From here on, downloads add their photos. One saved meanwhile may be listed twice, which
	// draws it only once.
	h.mu.Lock()
	h.drawSoon, h.undrawn = make(chan struct{}, 1), nil
	h.mu.Unlock()
	entries, _ := os.ReadDir(h.Dir) // no folder yet: nothing saved
	for _, e := range entries {
		if name, ok := strings.CutSuffix(e.Name(), ".jpg"); ok {
			if key, large := largeKey(name); !large && validKey(key) {
				h.drawLater(key)
			}
		}
	}
	for {
		key, ok := h.nextUndrawn()
		if !ok {
			select {
			case <-ctx.Done():
				return
			case <-h.drawSoon:
			}
			continue
		}
		for _, large := range []bool{false, true} {
			started := time.Now()
			if !h.drawSaved(key, large) {
				continue
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(drawRest * time.Since(started)):
			}
		}
	}
}

// drawLater has DrawASCII draw the photo of key, if it is running.
func (h *Handler) drawLater(key string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.drawSoon == nil {
		return
	}
	h.undrawn = append(h.undrawn, key)
	select {
	case h.drawSoon <- struct{}{}:
	default: // it has been told already
	}
}

// nextUndrawn takes the next photo to draw off the list.
func (h *Handler) nextUndrawn() (key string, ok bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.undrawn) == 0 {
		return "", false
	}
	key, h.undrawn = h.undrawn[0], h.undrawn[1:]
	return key, true
}

// drawSaved draws one size of a saved photo, unless it is drawn already, no longer on any menu,
// or not saved in that size. It reports whether it tried to. A failure is logged; the photo is
// tried again when it is asked for.
func (h *Handler) drawSaved(key string, large bool) bool {
	src, dst := h.photoPath(key, large), h.asciiPath(key, large)
	if _, err := os.Stat(dst); err == nil {
		return false
	}
	if _, err := os.Stat(src); err != nil {
		return false
	}
	if _, known := h.Lookup(key); !known {
		return false
	}
	if err := h.draw(src, dst, large); err != nil {
		h.logDrawing(key, large, err)
	}
	return true
}

// asciiPath is where the thumbnail of key drawn as ASCII art is saved, or with large its large
// photo drawn so.
func (h *Handler) asciiPath(key string, large bool) string {
	if large {
		return filepath.Join(h.Dir, key+ASCIISuffix+"-large.png")
	}
	return filepath.Join(h.Dir, key+ASCIISuffix+".png")
}

// logDrawing logs a drawing that failed.
func (h *Handler) logDrawing(key string, large bool, err error) {
	if h.Log != nil {
		h.Log.Error("drawing photo as ASCII art failed", "key", key, "large", large, "err", err)
	}
}
