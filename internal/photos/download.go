package photos

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png" // sources may send PNG or WebP instead of JPEG
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

// This file downloads photos from their sources and saves them in both sizes.

// minSide sorts out placeholders: for some dishes ETH returns a small caterer logo instead of
// a photo. The logos seen so far are 326 pixels on their short side, the smallest real ETH
// photos 365. Only sources listed in Handler.LogoSources are checked: UZH sends real photos
// as small as 480x270.
const minSide = 350

// Limits for what a source may send. Decoding needs about 4 bytes per pixel, so a huge image
// could use gigabytes of memory. Most real photos are 2-3 megapixels, but canteens also upload
// straight from phones, tablets and cameras: 12 to 24.5 megapixels (an iPhone 17 Pro's 5712 x
// 4284) and a few MB have been seen.
const (
	maxBytes  = 15 << 20   // 15 MB
	maxPixels = 25_000_000 // e.g. 6124 x 4082
)

// retryAfter is how long a photo whose download failed is not tried again: every request for
// it would otherwise start a new download from a source that is failing.
const retryAfter = 5 * time.Minute

// maxDownloads is how many photos are downloaded at the same time. The first visit to a page
// asks for dozens of photos at once; the rest wait their turn.
const maxDownloads = 4

// maxAspect is how many times longer one side of a photo may be than the other. Dish photos
// are between 1:1 and about 16:9 (or 9:16 before cropping), so a longer image is refused.
const maxAspect = 4

// resizeMemory estimates the memory, in bytes, that decoding a w x h photo and making both
// sizes of it needs: the decoded image (4 bytes per pixel, 8 for 16-bit images), the resizer's
// temporary buffer for each size (32 bytes per output column and source row) and the outputs.
// Both sizes are made from at most side (the shorter side) rows: a portrait photo is cropped.
func resizeMemory(w, h, bytesPerPixel int) int {
	side := min(w, h)
	largeW := min(w, LargeWidth)
	largeH := (side*largeW + w/2) / w
	return w*h*bytesPerPixel + largeW*side*32 + largeW*largeH*4 + Size*side*32 + Size*Size*4
}

// maxResizing is how much memory (as estimated by resizeMemory) decoding and resizing may use
// at the same time: three of the largest photos allowed, or four phone photos (as many as are
// downloaded at a time). Without it, four of the largest at once used up to 1.85 GB of memory.
// With it, in a container with the limits of docker-compose.yml, 12 photos asked for at once
// peaked at about 850 MiB when 6124 x 4082 JPEGs and at about 1000 MiB when 2500 x 10000 PNGs
// (the tallest allowed). No photo within maxPixels and maxAspect needs more than this.
var maxResizing = 3 * resizeMemory(6124, 4082, 4)

var (
	errNotAPhoto      = errors.New("image is a placeholder, not a photo")
	errRecentlyFailed = errors.New("photo download failed recently")
	errGone           = errors.New("photo no longer at its source")
)

// budget hands out a limited amount (here: bytes of memory) in the order it was asked for, so
// a large photo waiting for room is not overtaken by small ones again and again.
type budget struct {
	mu      sync.Mutex
	free    int
	waiting []*waiter
}

type waiter struct {
	n     int
	ready chan struct{}
}

// take waits until n is free and takes it. n must not be more than the whole budget.
func (b *budget) take(n int) {
	b.mu.Lock()
	if len(b.waiting) == 0 && n <= b.free {
		b.free -= n
		b.mu.Unlock()
		return
	}
	w := &waiter{n: n, ready: make(chan struct{})}
	b.waiting = append(b.waiting, w)
	b.mu.Unlock()
	<-w.ready
}

// give returns n, and lets the waiters through that now fit, first come first served.
func (b *budget) give(n int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.free += n
	for len(b.waiting) > 0 && b.waiting[0].n <= b.free {
		w := b.waiting[0]
		b.waiting = b.waiting[1:]
		b.free -= w.n
		close(w.ready)
	}
}

// download is one photo being fetched; requests for the same photo wait for it instead of
// downloading it again.
type download struct {
	done chan struct{}
	err  error
}

// fetchOnce makes sure each photo is downloaded once at a time, and at most maxDownloads
// photos in total.
func (h *Handler) fetchOnce(url, key string) (err error) {
	h.mu.Lock()
	if h.inFlight == nil {
		h.inFlight = map[string]*download{}
		h.slots = make(chan struct{}, maxDownloads)
		h.resizing = &budget{free: maxResizing}
	}
	if d, ok := h.inFlight[key]; ok {
		h.mu.Unlock()
		<-d.done
		return d.err
	}
	if f, ok := h.failed[key]; ok && time.Since(f.At) < retryAfter {
		h.mu.Unlock()
		return errRecentlyFailed
	}
	d := &download{done: make(chan struct{})}
	h.inFlight[key] = d
	slots := h.slots
	h.mu.Unlock()

	// Whatever happens below, even a panic while decoding a broken image, the requests waiting
	// for this photo are let go, and the download counts as failed or done.
	downloaded := false // false: another request had already saved it
	defer func() {
		if p := recover(); p != nil {
			d.err = fmt.Errorf("photo %s: %v", url, p)
			downloaded = true
		}
		failed := d.err != nil && !errors.Is(d.err, errNotAPhoto)
		h.mu.Lock()
		delete(h.inFlight, key)
		if failed {
			if h.failed == nil {
				h.failed = map[string]Failure{}
			}
			h.failed[key] = Failure{Key: key, URL: url, Err: d.err.Error(), At: time.Now()}
		} else {
			delete(h.failed, key)
		}
		h.mu.Unlock()
		close(d.done)
		// Logged here, once per download: the requests waiting for it and those turned away
		// until retryAfter has passed would only repeat it.
		if failed && h.Log != nil {
			h.Log.Error("photo download failed", "key", key, "url", url, "err", d.err)
		}
		if errors.Is(d.err, errGone) && h.Gone != nil {
			h.Gone(url)
		}
		if downloaded && h.Count != nil {
			h.Count(outcome(d.err))
		}
		if downloaded && d.err == nil {
			h.drawLater(key)
		}
		err = d.err
	}()

	// Another request may have finished this photo between our caller's check and now. A
	// photo saved before the large size changed has a thumbnail but no large photo of the
	// current size: it is downloaded again.
	if !h.saved(key) {
		slots <- struct{}{}
		defer func() { <-slots }() // runs first, also after a panic
		d.err = h.fetch(url, key)
		downloaded = true
	}
	return d.err
}

// outcome names how a download ended, for Count.
func outcome(err error) string {
	switch {
	case err == nil:
		return "downloaded"
	case errors.Is(err, errGone):
		return "gone"
	case errors.Is(err, errNotAPhoto):
		return "logo"
	}
	return "failed"
}

// allowed reports whether a photo may be downloaded from url.
func (h *Handler) allowed(url string) bool {
	return hasPrefix(url, h.Allowed)
}

func hasPrefix(url string, prefixes []string) bool {
	for _, prefix := range prefixes {
		if strings.HasPrefix(url, prefix) {
			return true
		}
	}
	return false
}

// fetch downloads one photo and stores both sizes.
func (h *Handler) fetch(url, key string) error {
	if !h.allowed(url) {
		return fmt.Errorf("photo %s: not from an allowed source", url)
	}
	client := *h.HTTP
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 || !h.allowed(req.URL.String()) {
			return fmt.Errorf("photo %s: redirect to %s refused", url, req.URL)
		}
		return nil
	}
	resp, err := client.Get(url)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return fmt.Errorf("photo %s: %s: %w", url, resp.Status, errGone)
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("photo %s: %s", url, resp.Status)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return fmt.Errorf("photo %s: %w", url, err)
	}
	if len(raw) > maxBytes {
		return fmt.Errorf("photo %s: larger than %d bytes", url, maxBytes)
	}
	raw = stripPNG(raw)
	// Check the dimensions in the header before decoding the pixels.
	config, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return fmt.Errorf("photo %s: %w", url, err)
	}
	w, ht := config.Width, config.Height
	switch {
	case w <= 0 || ht <= 0:
		return fmt.Errorf("photo %s: %dx%d has no pixels", url, w, ht)
	case w*ht > maxPixels:
		return fmt.Errorf("photo %s: %dx%d is too large", url, w, ht)
	case w > maxAspect*ht || ht > maxAspect*w:
		return fmt.Errorf("photo %s: %dx%d is too long and narrow", url, w, ht)
	}
	// Wait until there is room to decode and resize it (see maxResizing). A 16-bit image takes
	// twice the memory once decoded.
	bytesPerPixel := 4
	switch config.ColorModel {
	case color.RGBA64Model, color.NRGBA64Model, color.Gray16Model:
		bytesPerPixel = 8
	}
	weight := min(resizeMemory(w, ht, bytesPerPixel), maxResizing)
	h.resizing.take(weight)
	defer h.resizing.give(weight)
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return fmt.Errorf("photo %s: %w", url, err)
	}

	b := src.Bounds()
	// The header may promise pixels the data doesn't have (Go can't read a JPEG whose height
	// comes later in the file, and decodes it as 0 rows).
	if b.Dx() <= 0 || b.Dy() <= 0 {
		return fmt.Errorf("photo %s: %dx%d has no pixels", url, b.Dx(), b.Dy())
	}
	side := min(b.Dx(), b.Dy())
	if side < minSide && hasPrefix(url, h.LogoSources) {
		return errNotAPhoto
	}

	// Thumbnail: crop the largest centred square, then scale it down.
	crop := image.Rect(0, 0, side, side).Add(image.Pt(b.Min.X+(b.Dx()-side)/2, b.Min.Y+(b.Dy()-side)/2))
	thumb := image.NewRGBA(image.Rect(0, 0, Size, Size))
	draw.CatmullRom.Scale(thumb, thumb.Bounds(), src, crop, draw.Src, nil)

	// Large: the whole photo, scaled down to LargeWidth (never up). A portrait photo is cut to
	// the same centred square as the thumbnail: an opened dish is never taller than wide.
	whole := b
	if b.Dy() > b.Dx() {
		whole = crop
	}
	width := min(whole.Dx(), LargeWidth)
	height := (whole.Dy()*width + whole.Dx()/2) / whole.Dx() // rounded
	large := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.CatmullRom.Scale(large, large.Bounds(), src, whole, draw.Src, nil)

	if err := os.MkdirAll(h.Dir, 0o755); err != nil {
		return err
	}
	// The thumbnail is written last: pages only link to the large photo after showing the
	// thumbnail, so by then both exist.
	if err := save(large, filepath.Join(h.Dir, key+LargeSuffix+".jpg"), LargeQuality); err != nil {
		return err
	}
	return save(thumb, filepath.Join(h.Dir, key+".jpg"), Quality)
}

// save writes img as a JPEG of the given quality. It writes to a temporary name first so a
// half-written file is never served.
func save(img image.Image, path string, quality int) error {
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: quality}); err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.%d.tmp", path, time.Now().UnixNano())
	if err := os.WriteFile(tmp, buf.Bytes(), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
