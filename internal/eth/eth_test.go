package eth

import (
	"context"
	"math"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"mensaplan/internal/menu"
)

// The testdata files are real API responses for the week of 2026-10-12.
func TestMenus(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("client-id") == "" {
			http.Error(w, "missing client id", http.StatusBadRequest)
			return
		}
		http.ServeFile(w, r, "testdata/rotas-"+r.URL.Query().Get("lang")+".json")
	}))
	defer api.Close()

	monday := time.Date(2026, 10, 12, 0, 0, 0, 0, time.UTC)
	menus, err := New(api.Client(), api.URL).Menus(context.Background(), monday, monday.AddDate(0, 0, 6))
	if err != nil {
		t.Fatal(err)
	}

	day, ok := menus[9]["2026-10-12"] // Mensa Polyterrasse, Monday
	if !ok {
		t.Fatal("no menu for Polyterrasse on Monday")
	}
	if day.Lunch.From != "11:15" || day.Dinner.From == "" {
		t.Errorf("serving times: lunch %s-%s, dinner %s-%s", day.Lunch.From, day.Lunch.To, day.Dinner.From, day.Dinner.To)
	}
	first := day.Lunch.Dishes[0]
	if first.Name.EN != "Arancini Bolognese" || first.Name.DE == "" {
		t.Errorf("first lunch dish: %+v", first.Name)
	}
	if first.Prices.Student <= 0 || first.Prices.External <= first.Prices.Student {
		t.Errorf("prices: %+v", first.Prices)
	}
	// 538 kJ per 100 g, without a portion weight.
	if n := first.Nutrition; n == nil || math.Round(n.Per100g["energy"]) != 129 || n.Per100g["salt"] != 0.99 || n.PortionGrams != 0 {
		t.Errorf("nutrition: %+v", n)
	}
	if len(day.Dinner.Dishes) != 4 {
		t.Errorf("got %d dinner dishes, want 4", len(day.Dinner.Dishes))
	}
	// Each dish carries its counter; the evening counters lose their "ABEND".
	if first.Line != menu.Same("STREET") {
		t.Errorf("first lunch dish's line: %+v", first.Line)
	}
	if len(day.Dinner.Dishes) > 0 && day.Dinner.Dishes[0].Line != menu.Same("STREET") {
		t.Errorf("first dinner dish's line: %+v, want STREET without ABEND", day.Dinner.Dishes[0].Line)
	}
	if _, ok := menus[9]["2026-10-17"]; ok {
		t.Error("Saturday should have no menu")
	}

	// Clausiusbar (3) and Tannenbar (11) have a menu only in German that week: their dishes
	// are kept, with the German texts in English too.
	for _, facility := range []int{3, 11} {
		dishes := 0
		for date, day := range menus[facility] {
			for _, d := range append(day.Lunch.Dishes, day.Dinner.Dishes...) {
				dishes++
				if d.Name.DE == "" || d.Name.EN != d.Name.DE {
					t.Errorf("facility %d, %s: name %+v, want the German name in both", facility, date, d.Name)
				}
			}
		}
		if dishes == 0 {
			t.Errorf("facility %d (German menu only): no dishes", facility)
		}
	}
}

func TestPhotoID(t *testing.T) {
	for in, want := range map[string]string{
		"https://idapps.ethz.ch/cookpit-pub-services/v1/images/77759": "77759",
		"":                                     "",
		"https://example.com/images/../../etc": "",
	} {
		if got := photoID(in); got != want {
			t.Errorf("photoID(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestUncut(t *testing.T) {
	for _, c := range []struct{ en, de, wantEN, wantDE string }{
		// English cut, German complete: both get the German text.
		{"Cappellacci with Vegetables and ...", "Cappellacci Verdure Ricotta di Bufala",
			"Cappellacci Verdure Ricotta di Bufala", "Cappellacci Verdure Ricotta di Bufala"},
		// Cut in both: keep each, ending in one "…".
		{"Golden Bun, Lettuce, F...", "Golden Bun, Lattich, Farmer Pom..",
			"Golden Bun, Lettuce, F…", "Golden Bun, Lattich, Farmer Pom…"},
		// Nothing cut: unchanged.
		{"Soup of the day", "Tagessuppe", "Soup of the day", "Tagessuppe"},
	} {
		en, de := uncut(c.en, c.de)
		if en != c.wantEN || de != c.wantDE {
			t.Errorf("uncut(%q, %q) = %q, %q; want %q, %q", c.en, c.de, en, de, c.wantEN, c.wantDE)
		}
	}
}

func TestPlaceholderNutrition(t *testing.T) {
	m := meal{Energy: "105", Fat: "0", Saturates: "0", Carbohydrates: "0", Sugar: "0", Protein: "0", Salt: "0"}
	if n := m.nutrition(); n != nil {
		t.Errorf("energy without fat, carbohydrates or protein: got %+v, want nil", n)
	}
}

// A redirect away from the API's host is not followed.
func TestRedirectElsewhereRefused(t *testing.T) {
	var otherHits atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		otherHits.Add(1)
		http.ServeFile(w, r, "testdata/rotas-en.json")
	}))
	defer other.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+r.URL.Path+"?"+r.URL.RawQuery, http.StatusFound)
	}))
	defer api.Close()

	monday := time.Date(2026, 10, 12, 0, 0, 0, 0, time.UTC)
	if _, err := New(api.Client(), api.URL).Menus(context.Background(), monday, monday); err == nil {
		t.Error("menus from a redirect to another address were accepted")
	}
	if n := otherHits.Load(); n != 0 {
		t.Errorf("the other address got %d requests", n)
	}
}

func TestLineName(t *testing.T) {
	if got := lineName("SOUP OF THE DAY", "TAGESSUPPE"); got != (menu.Text{EN: "SOUP OF THE DAY", DE: "TAGESSUPPE"}) {
		t.Errorf("translated line: %+v", got)
	}
	if got := lineName("", " Tofu Cashew Bowl"); got != menu.Same("Tofu Cashew Bowl") {
		t.Errorf("German only: %+v", got)
	}
}
