package refresh

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/catalog"
	"mensaplan/internal/food2050"
	"mensaplan/internal/menu"
)

func TestNext(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	soup := []menu.Dish{{Name: menu.Same("Soup")}}
	store.Replace("a", "2026-10-29", "2026-10-29", map[string]menu.Day{"2026-10-29": {
		Lunch:  menu.Meal{From: "11:15", To: "14:00", Dishes: soup},
		Dinner: menu.Meal{From: "17:30", To: "19:30"}, // no dinner menu: not an opening
	}})
	store.Replace("b", "2026-10-29", "2026-10-29", map[string]menu.Day{"2026-10-29": {
		Lunch:  menu.Meal{From: "11:00", To: "13:30", Dishes: soup},
		Dinner: menu.Meal{From: "16:45", To: "19:00", Dishes: soup},
	}})
	r := &Refresher{Store: store, Zone: zone}
	at := func(clock string) time.Time {
		t, _ := time.ParseInLocation("2006-01-02 15:04:05", "2026-10-29 "+clock, zone)
		return t
	}
	for _, c := range []struct{ now, want string }{
		{"08:00:00", "09:00:00"},
		{"10:59:00", "11:00:00"}, // an opening on the full hour
		{"11:00:30", "11:15:00"},
		{"11:15:00", "12:00:00"}, // just refreshed for the 11:15 opening
		{"16:01:10", "16:45:00"},
		{"17:10:00", "18:00:00"}, // the 17:30 dinner has no menu
		{"23:20:00", "00:00:00"},
	} {
		want := at(c.want)
		if c.want == "00:00:00" {
			want = want.AddDate(0, 0, 1)
		}
		if got := r.next(at(c.now)); !got.Equal(want) {
			t.Errorf("next(%s) = %s, want %s", c.now, got.In(zone).Format(time.DateTime), want.Format(time.DateTime))
		}
	}
}

// files answers requests with pages from the food2050 testdata, by URL path; anything else
// fails, so the test never goes online.
type files map[string]string

func (f files) RoundTrip(r *http.Request) (*http.Response, error) {
	name, ok := f[r.URL.Path]
	if !ok {
		return nil, fmt.Errorf("unexpected request %s", r.URL)
	}
	body, err := os.ReadFile(filepath.Join("..", "food2050", "testdata", name))
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(body)), Request: r}, nil
}

// A page that loads but has no dishes in any week is logged at once, and listed for /healthz
// after emptyAfter refreshes in a row, so a menu that FOOD2050 moved to another address is
// noticed but a few empty minutes are not. A page with dishes again drops off the list; one
// whose canteen failed to load keeps its place.
func TestEmptyFood2050Page(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	client := food2050.New(&http.Client{Transport: files{
		"/full":  "week-2026-10.html",       // dishes in the week of 2026-10-26
		"/empty": "week-empty-2026-12.html", // the Obere Mensa's old menu channel, left empty
	}})
	monday := time.Date(2026, 10, 26, 0, 0, 0, 0, zone)
	// The dishes' detail pages count as fetched already, so they aren't requested.
	items, err := client.Week(context.Background(), "https://app.food2050.test/full", monday)
	if err != nil {
		t.Fatal(err)
	}
	for _, list := range items {
		for _, it := range list {
			store.CacheDetail(it.DetailURL, menu.Detail{Prices: menu.Prices{Student: 1}})
		}
	}

	var logs bytes.Buffer
	r := &Refresher{
		Catalog: &catalog.Catalog{Canteens: []catalog.Canteen{
			{ID: "full", Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.test/full", Meal: "lunch"}}},
			{ID: "empty", Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.test/empty", Meal: "lunch"}}},
			{ID: "failing", Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.test/failing", Meal: "lunch"}}},
			{ID: "fixed", Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.test/full", Meal: "lunch"}}},
		}},
		Store: store, Food2050: client, Zone: zone,
		Log: slog.New(slog.NewTextHandler(&logs, nil)),
		// Earlier refreshes found "failing" and "fixed" empty; "fixed" has dishes again now.
		emptyRuns: map[string]int{"failing/lunch": emptyAfter, "fixed/lunch": emptyAfter},
	}
	for run := 1; run <= emptyAfter; run++ {
		r.refreshFood2050(context.Background(), monday)
		want := "[failing/lunch]"
		if run == emptyAfter {
			want = "[empty/lunch failing/lunch]"
		}
		if got := fmt.Sprint(store.Empty()); got != want {
			t.Errorf("after refresh %d: empty pages = %s, want %s", run, got, want)
		}
	}

	out := logs.String()
	if !strings.Contains(out, `msg="FOOD2050 canteen has no dishes, check its URL" canteen=empty`) {
		t.Errorf("no warning for the empty page; log:\n%s", out)
	}
	if strings.Contains(out, "no dishes, check its URL\" canteen=full") || strings.Contains(out, "no dishes, check its URL\" canteen=failing") {
		t.Errorf("warning for a page with dishes or one that failed; log:\n%s", out)
	}
	if len(store.On("2026-10-26")["full"].Lunch.Dishes) == 0 {
		t.Error("the page with dishes was not stored")
	}
}
