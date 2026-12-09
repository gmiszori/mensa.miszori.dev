package photos

import (
	"bytes"
	"image"
	"image/jpeg"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestHandler(t *testing.T) {
	// A fake photo server: a large picture, and small images under /small/ (a logo, if the
	// source is one that sends logos).
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		side := 1400
		if strings.HasPrefix(r.URL.Path, "/small/") {
			side = 300
		}
		_ = jpeg.Encode(w, image.NewRGBA(image.Rect(0, 0, side, side*2/3)), nil)
	}))
	defer source.Close()

	known := map[string]string{
		"aa11": source.URL + "/photo",
		"bb22": source.URL + "/small/logos/sv",    // from a source that sends logos
		"dd44": source.URL + "/small/photos/soup", // a small real photo from another source
	}
	h := &Handler{
		Dir:         t.TempDir(),
		Lookup:      func(key string) (string, bool) { url, ok := known[key]; return url, ok },
		HTTP:        source.Client(),
		Allowed:     []string{source.URL + "/"},
		LogoSources: []string{source.URL + "/small/logos/"},
	}
	mux := http.NewServeMux()
	mux.Handle("GET /photos/{file}", h)
	get := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}

	rec := get("/photos/aa11.jpg")
	if rec.Code != http.StatusOK {
		t.Fatalf("photo: status %d", rec.Code)
	}
	img, err := jpeg.Decode(bytes.NewReader(rec.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if b := img.Bounds(); b.Dx() != Size || b.Dy() != Size {
		t.Errorf("thumbnail is %v, want %dx%d", b, Size, Size)
	}

	// The large photo was saved by the same download and keeps the original 3:2 shape. The
	// earlier name of the large photo gets the same one.
	rec = get("/photos/aa11" + LargeSuffix + ".jpg")
	if rec.Code != http.StatusOK {
		t.Fatalf("large photo: status %d", rec.Code)
	}
	img, err = jpeg.Decode(bytes.NewReader(rec.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if b := img.Bounds(); b.Dx() != LargeWidth || b.Dy() != LargeWidth*2/3 {
		t.Errorf("large photo is %v, want %dx%d", b, LargeWidth, LargeWidth*2/3)
	}
	if old := get("/photos/aa11-large.jpg"); old.Code != http.StatusOK || !bytes.Equal(old.Body.Bytes(), rec.Body.Bytes()) {
		t.Errorf("the earlier name of the large photo: status %d, or not the current photo", old.Code)
	}

	for path, want := range map[string]int{
		"/photos/dd44.jpg":        http.StatusOK,
		"/photos/bb22.jpg":        http.StatusNotFound, // a logo, not a photo
		"/photos/cc33.jpg":        http.StatusNotFound, // not a dish on the menu
		"/photos/..%2Fetc.jpg":    http.StatusNotFound, // not a valid key
		"/photos/aa11.png":        http.StatusNotFound,
		"/photos/bb22-large.jpg":  http.StatusNotFound,
		"/photos/bb22-large2.jpg": http.StatusNotFound,
		"/photos/aa11-small.jpg":  http.StatusNotFound,
	} {
		if got := get(path).Code; got != want {
			t.Errorf("%s: status %d, want %d", path, got, want)
		}
	}
}

func TestTooLarge(t *testing.T) {
	// A picture whose header says 5000x5000 (25 megapixels) is refused before decoding.
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = jpeg.Encode(w, image.NewGray(image.Rect(0, 0, 5000, 5000)), nil)
	}))
	defer source.Close()
	h := &Handler{Dir: t.TempDir(), HTTP: source.Client(), Allowed: []string{source.URL},
		Lookup: func(string) (string, bool) { return source.URL, true }}
	if err := h.fetchOnce(source.URL, "aa"); err == nil {
		t.Error("a 25 megapixel image was accepted")
	}
}

func TestLargeCameraPhoto(t *testing.T) {
	// 6000x3375 (20 megapixels), the size of a photo a canteen uploaded from its camera.
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = jpeg.Encode(w, image.NewGray(image.Rect(0, 0, 6000, 3375)), nil)
	}))
	defer source.Close()
	h := &Handler{Dir: t.TempDir(), HTTP: source.Client(), Allowed: []string{source.URL},
		Lookup: func(string) (string, bool) { return source.URL, true }}
	if err := h.fetchOnce(source.URL, "aa"); err != nil {
		t.Errorf("a 20 megapixel photo was refused: %v", err)
	}
}

func TestOneDownloadPerPhoto(t *testing.T) {
	var downloads atomic.Int32
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		downloads.Add(1)
		_ = jpeg.Encode(w, image.NewRGBA(image.Rect(0, 0, 800, 600)), nil)
	}))
	defer source.Close()
	h := &Handler{Dir: t.TempDir(), HTTP: source.Client(), Allowed: []string{source.URL},
		Lookup: func(string) (string, bool) { return source.URL, true }}
	mux := http.NewServeMux()
	mux.Handle("GET /photos/{file}", h)

	var wg sync.WaitGroup
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/photos/ab12.jpg", nil))
			if rec.Code != http.StatusOK {
				t.Errorf("status %d", rec.Code)
			}
		}()
	}
	wg.Wait()
	// Requests that arrive after the download finished are served from disk, so at most a
	// handful of downloads can happen; without deduplication it would be 20.
	if n := downloads.Load(); n != 1 {
		t.Errorf("%d downloads for one photo, want 1", n)
	}
}

func TestPrune(t *testing.T) {
	dir := t.TempDir()
	// cc.logo marks a dish no longer on the menu; aa.none is a marker of an earlier version,
	// aa-large.jpg the large photo in an earlier size.
	for _, name := range []string{"aa.jpg", "aa" + LargeSuffix + ".jpg", "aa-large.jpg", "aa.none", "bb.jpg", "bb" + LargeSuffix + ".jpg", "cc.logo"} {
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	h := &Handler{Dir: dir, Lookup: func(key string) (string, bool) { return "", key == "aa" }}
	removed, err := h.Prune()
	if err != nil {
		t.Fatal(err)
	}
	left, _ := os.ReadDir(dir)
	if removed != 5 || len(left) != 2 {
		t.Errorf("removed %d, %d files left; want 5 removed and aa's two photos kept", removed, len(left))
	}
}

// A photo saved before the large size changed has its thumbnail, but no large photo of the
// current size: asking for that downloads the photo again, and both sizes are there after.
func TestLargeOfAnEarlierSize(t *testing.T) {
	var downloads atomic.Int32
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		downloads.Add(1)
		_ = jpeg.Encode(w, image.NewRGBA(image.Rect(0, 0, 1400, 1000)), nil)
	}))
	defer source.Close()
	dir := t.TempDir()
	for _, name := range []string{"aa11.jpg", "aa11-large.jpg"} { // the earlier sizes
		if err := os.WriteFile(filepath.Join(dir, name), []byte("old"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	h := &Handler{
		Dir: dir, HTTP: source.Client(), Allowed: []string{source.URL + "/"},
		Lookup: func(key string) (string, bool) { return source.URL + "/photo", key == "aa11" },
	}
	get := func(file string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/photos/"+file, nil)
		r.SetPathValue("file", file)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}

	if rec := get("aa11.jpg"); rec.Code != http.StatusOK || rec.Body.String() != "old" || downloads.Load() != 0 {
		t.Errorf("thumbnail: status %d, %d downloads; want the saved one, no download", rec.Code, downloads.Load())
	}
	rec := get("aa11" + LargeSuffix + ".jpg")
	if rec.Code != http.StatusOK || downloads.Load() != 1 {
		t.Fatalf("large photo: status %d, %d downloads; want 200 after one download", rec.Code, downloads.Load())
	}
	if img, err := jpeg.Decode(bytes.NewReader(rec.Body.Bytes())); err != nil || img.Bounds().Dx() != LargeWidth {
		t.Errorf("large photo: %v, err %v; want %d wide", img.Bounds(), err, LargeWidth)
	}
	if thumb, _ := os.ReadFile(filepath.Join(dir, "aa11.jpg")); string(thumb) == "old" {
		t.Error("the thumbnail wasn't saved again with the large photo")
	}
}

func TestOnlyAllowedSources(t *testing.T) {
	var asked int
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked++
		if r.URL.Path == "/elsewhere" {
			http.Redirect(w, r, "http://127.0.0.1:1/internal", http.StatusFound)
			return
		}
		_ = jpeg.Encode(w, image.NewRGBA(image.Rect(0, 0, 800, 600)), nil)
	}))
	defer source.Close()
	h := &Handler{Dir: t.TempDir(), HTTP: source.Client(), Allowed: []string{source.URL + "/photos/"},
		Lookup: func(string) (string, bool) { return "", true }}

	if err := h.fetchOnce(source.URL+"/other/1.jpg", "aa"); err == nil || asked != 0 {
		t.Errorf("a URL outside the allowed prefix was fetched (err %v, %d requests)", err, asked)
	}
	if err := h.fetchOnce(source.URL+"/photos/2.jpg", "bb"); err != nil {
		t.Errorf("an allowed URL failed: %v", err)
	}
	h.Allowed = []string{source.URL + "/elsewhere"}
	if err := h.fetchOnce(source.URL+"/elsewhere", "cc"); err == nil {
		t.Error("a redirect to another address was followed")
	}
}

func TestFailedPhotoWaits(t *testing.T) {
	var asked int
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked++
		http.Error(w, "down", http.StatusInternalServerError)
	}))
	defer source.Close()
	var logged bytes.Buffer
	h := &Handler{Dir: t.TempDir(), HTTP: source.Client(), Allowed: []string{source.URL},
		Lookup: func(string) (string, bool) { return source.URL, true },
		Log:    slog.New(slog.NewTextHandler(&logged, nil))}
	for range 3 {
		if err := h.fetchOnce(source.URL, "aa"); err == nil {
			t.Fatal("a failing download succeeded")
		}
	}
	if asked != 1 {
		t.Errorf("the source was asked %d times within retryAfter, want 1", asked)
	}
	if n := strings.Count(logged.String(), "photo download failed"); n != 1 {
		t.Errorf("the failure was logged %d times, want 1:\n%s", n, &logged)
	}
	if !strings.Contains(logged.String(), "500 Internal Server Error") {
		t.Errorf("the log doesn't say why the download failed:\n%s", &logged)
	}
}

func TestBudget(t *testing.T) {
	b := &budget{free: 10}
	queued := func(n int) { // waits until n requests are waiting
		for {
			b.mu.Lock()
			waiting := len(b.waiting)
			b.mu.Unlock()
			if waiting == n {
				return
			}
			time.Sleep(time.Millisecond)
		}
	}
	none := func(got chan int, taken string) {
		select {
		case n := <-got:
			t.Fatalf("%d was handed out while %s of 10 were taken", n, taken)
		case <-time.After(20 * time.Millisecond):
		}
	}

	b.take(6)
	got := make(chan int, 2)
	go func() { b.take(8); got <- 8 }()
	queued(1)
	// 3 would fit next to the 6, but the 8 asked first, so it waits behind it.
	go func() { b.take(3); got <- 3 }()
	queued(2)
	none(got, "6")
	b.give(6)
	if n := <-got; n != 8 {
		t.Fatalf("%d went first, want 8", n)
	}
	none(got, "8")
	b.give(8)
	if n := <-got; n != 3 {
		t.Fatalf("got %d, want 3", n)
	}
}

// zeroWidthJPEG is a valid JPEG whose header says it is 0 pixels wide. Go decodes it without
// an error, as an empty image.
func zeroWidthJPEG(t *testing.T) []byte {
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 16, 16)), nil); err != nil {
		t.Fatal(err)
	}
	b := buf.Bytes()
	sof := bytes.Index(b, []byte{0xff, 0xc0}) // start of frame: length, precision, height, width
	if sof < 0 {
		t.Fatal("no SOF0 marker")
	}
	b[sof+7], b[sof+8] = 0, 0
	return b
}

// freed reports whether no download is running and no download slot is taken.
func freed(h *Handler) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.inFlight) == 0 && len(h.slots) == 0
}

// An image without pixels is refused, and doesn't keep its download slot.
func TestImageWithoutPixels(t *testing.T) {
	img := zeroWidthJPEG(t)
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(img) }))
	defer source.Close()
	var logs bytes.Buffer
	h := &Handler{Dir: t.TempDir(), HTTP: source.Client(), Allowed: []string{source.URL},
		Lookup: func(string) (string, bool) { return source.URL + "/empty", true },
		Log:    slog.New(slog.NewTextHandler(&logs, nil))}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, photoRequest("ab12.jpg"))
	if rec.Code != http.StatusBadGateway {
		t.Errorf("status %d, want %d", rec.Code, http.StatusBadGateway)
	}
	if !strings.Contains(logs.String(), "has no pixels") {
		t.Errorf("not refused for having no pixels; log: %s", logs.String())
	}
	if !freed(h) {
		t.Error("the download still holds its slot")
	}
}

// A panic during a download (a bug in a decoder, say) fails that photo only: its slot is given
// back, and the requests for it are answered.
func TestPanicFreesSlot(t *testing.T) {
	h := &Handler{Dir: t.TempDir(), Allowed: []string{"https://photos.test/"},
		HTTP:   &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) { panic("decoder bug") })},
		Lookup: func(key string) (string, bool) { return "https://photos.test/" + key, true }}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for _, key := range []string{"a1", "a2", "a3", "a4", "a5", "a6", "a1"} { // more than maxDownloads
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, photoRequest(key+".jpg"))
			if rec.Code != http.StatusBadGateway {
				t.Errorf("%s: status %d, want %d", key, rec.Code, http.StatusBadGateway)
			}
		}
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("requests still waiting after 5 s: slots were not given back")
	}
	if !freed(h) {
		t.Error("a download still holds its slot")
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func photoRequest(file string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/photos/"+file, nil)
	r.SetPathValue("file", file)
	return r
}

// Long, narrow images are refused: resizing them needs far more memory than their pixel count
// suggests. Up to 4:1 is fine.
func TestLongNarrowPhoto(t *testing.T) {
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		size := map[string]image.Rectangle{"/tall": image.Rect(0, 0, 100, 500), "/wide": image.Rect(0, 0, 400, 100)}[r.URL.Path]
		_ = jpeg.Encode(w, image.NewRGBA(size), nil)
	}))
	defer source.Close()
	h := &Handler{Dir: t.TempDir(), HTTP: source.Client(), Allowed: []string{source.URL},
		Lookup: func(key string) (string, bool) {
			return map[string]string{"aa11": source.URL + "/tall", "bb22": source.URL + "/wide"}[key], true
		}}
	for file, want := range map[string]int{"aa11.jpg": http.StatusBadGateway, "bb22.jpg": http.StatusOK} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, photoRequest(file))
		if rec.Code != want {
			t.Errorf("%s: status %d, want %d", file, rec.Code, want)
		}
	}
}

// No photo within the limits needs more memory than the whole resize budget, so none waits
// for room that never comes; a tall one counts for far more than its pixels.
func TestResizeMemory(t *testing.T) {
	for _, s := range [][2]int{{6000, 4000}, {4000, 6000}, {4898, 4898}, {2449, 9796}, {9796, 2449}} {
		if m := resizeMemory(s[0], s[1], 8); m > maxResizing {
			t.Errorf("%dx%d (16-bit) needs %d MB, more than the budget of %d MB", s[0], s[1], m>>20, maxResizing>>20)
		}
	}
	if tall, wide := resizeMemory(2449, 9796, 4), resizeMemory(9796, 2449, 4); tall < 2*wide {
		t.Errorf("tall photo counts %d MB, wide one %d MB: the resize buffer of the tall one is missing", tall>>20, wide>>20)
	}
}
