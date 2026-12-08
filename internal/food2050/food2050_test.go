package food2050

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/menu"
)

// The testdata files are real pages of the Untere Mensa (UZH): the weeks of 2026-10-26, in
// the site's old format, and of 2026-12-07, in its current one. Both formats must keep working.
func TestWeekAndPrices(t *testing.T) {
	for _, c := range []struct {
		name, week, monday string
		first              string // the first dish on Monday
		// A detail page for a later day, with its prices and nutrition values.
		detail               string
		prices               menu.Prices
		grams, kcal, kcal100 float64
		detailPhoto          bool
		// The same kind of page on the day itself, after the canteen uploaded a photo.
		withPhoto string
	}{
		{name: "old format", week: "week-2026-10.html", monday: "2026-10-26", first: "Nasi Goreng",
			detail: "detail-2026-10.html", prices: menu.Prices{Student: 9, Staff: 11, External: 15},
			grams: 487, kcal: 737, kcal100: 151,
			withPhoto: "detail-with-photo-2026-10.html"},
		{name: "new format", week: "week-2026-12.html", monday: "2026-12-07", first: "Gemüse Eintopf",
			// Next week's dish already has the photo from the last time it was served.
			detail: "detail-next-week-2026-12.html", prices: menu.Prices{Student: 6.1, Staff: 9, External: 13},
			grams: 755, kcal: 652, kcal100: 86, detailPhoto: true,
			withPhoto: "detail-today-2026-12.html"},
	} {
		t.Run(c.name, func(t *testing.T) {
			site := httptest.NewServer(http.FileServer(http.Dir("testdata")))
			defer site.Close()
			client := New(site.Client())
			monday, _ := time.Parse(time.DateOnly, c.monday)

			days, err := client.Week(context.Background(), site.URL+"/"+c.week, monday)
			if err != nil {
				t.Fatal(err)
			}
			first := days[c.monday]
			if len(first) == 0 {
				t.Fatalf("no dishes on Monday; got days %v", keys(days))
			}
			dish := first[0].Dish
			if dish.Name.DE != c.first || dish.Diet != "vegan" {
				t.Errorf("first dish: %+v", dish)
			}
			if len(dish.Allergens) == 0 || dish.Allergens[0] != "gluten" {
				t.Errorf("allergens: %v", dish.Allergens)
			}
			if first[0].DetailURL == "" {
				t.Error("missing detail URL")
			}
			sunday := monday.AddDate(0, 0, 6).Format(time.DateOnly)
			for date := range days {
				if date < c.monday || date > sunday {
					t.Errorf("date %s is outside the requested week", date)
				}
			}

			detail, err := client.Detail(context.Background(), site.URL+"/"+c.detail)
			if err != nil {
				t.Fatal(err)
			}
			if detail.Prices != c.prices {
				t.Errorf("prices: %+v, want %+v", detail.Prices, c.prices)
			}
			if (detail.Photo != "") != c.detailPhoto {
				t.Errorf("photo %q, want one: %v", detail.Photo, c.detailPhoto)
			}
			if n := detail.Nutrition; n == nil {
				t.Error("nutrition missing")
			} else {
				if n.PortionGrams != c.grams || math.Round(n.Portion["energy"]) != c.kcal || math.Round(n.Per100g["energy"]) != c.kcal100 {
					t.Errorf("energy: %v kcal per 100 g, %v kcal in %v g", n.Per100g["energy"], n.Portion["energy"], n.PortionGrams)
				}
				for _, key := range menu.NutrientKeys {
					if _, ok := n.Per100g[key]; !ok {
						t.Errorf("%s missing", key)
					}
				}
			}

			detail, err = client.Detail(context.Background(), site.URL+"/"+c.withPhoto)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasPrefix(detail.Photo, PhotoURL) {
				t.Errorf("photo URL: %q", detail.Photo)
			}
			if detail.Prices.Student == 0 {
				t.Errorf("prices missing: %+v", detail.Prices)
			}
			if detail.Nutrition == nil {
				t.Error("nutrition missing")
			}
		})
	}
}

func keys[V any](m map[string]V) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}

// Dishes the source flags neither vegan nor vegetarian are meat, unless their text says
// otherwise: then they get no tag.
func TestUnflaggedDiet(t *testing.T) {
	for _, c := range []struct{ name, description, diet string }{
		{"HACKBÄLLCHEN Vegane", "Pilz-Erbsen-Risotto, Rucola, Parmesan", ""},
		{"Butter Tofu", "Cashew Tomaten, Jasminreis", ""},
		{"Pasta", "Jeden Tag eine neue Kreation, Vegetarisch oder mit Fleisch", ""},
		{"Rindsgeschnetzeltes", "Rösti, Rahmsauce", "meat"},
	} {
		d, _ := (&dish{Name: c.name, Description: c.description}).toDish()
		if d.Diet != c.diet {
			t.Errorf("%s: diet %q, want %q", c.name, d.Diet, c.diet)
		}
	}
}

// A text row's announced length comes from the source's page, so a wrong one must end parsing
// instead of moving outside the text.
func TestTextRowLength(t *testing.T) {
	d := parseRows("a:T3,abc1:{\"x\":1}\n")
	if _, ok := d.rows["1"]; !ok {
		t.Errorf("row after a text row not parsed: %v", d.rows)
	}
	for _, text := range []string{
		"a:T10,xxx\n",                 // past the end
		"a:T7fffffffffffffff,xxx\n",   // would overflow the position
		"a:Tffffffffffffffffff,xxx\n", // too big to read
	} {
		if d := parseRows(text); len(d.rows) != 0 {
			t.Errorf("%q: rows %v, want none", text, d.rows)
		}
	}
}

// Rows that point at the same rows over and over would expand exponentially (3^21 copies
// here, in under 500 bytes). find must give up quickly instead of hanging the refresh.
func TestPageDataExpansionIsBounded(t *testing.T) {
	var b strings.Builder
	b.WriteString(`0:{"__typename":"OutletMenuItemDish","x":"$1"}` + "\n")
	for i := 1; i <= 0x15; i++ {
		next := fmt.Sprintf("$%x", i+1)
		fmt.Fprintf(&b, "%x:[%q,%q,%q]\n", i, next, next, next)
	}
	b.WriteString(`16:"leaf"` + "\n")
	d := parseRows(b.String())

	done := make(chan error, 1)
	go func() {
		_, err := d.find("OutletMenuItemDish")
		done <- err
	}()
	select {
	case err := <-done:
		if !errors.Is(err, errTooLarge) {
			t.Errorf("err = %v, want %v", err, errTooLarge)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("find still running after 5 s")
	}
}

// References that point at each other end as null instead of looping.
func TestPageDataReferenceLoop(t *testing.T) {
	d := parseRows(`0:{"__typename":"T","x":"$1"}` + "\n" + `1:{"y":"$2"}` + "\n" + `2:{"z":"$1"}` + "\n")
	got, err := d.find("T")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || string(got[0]) != `{"__typename":"T","x":{"y":{"z":null}}}` {
		t.Errorf("got %s", got)
	}
}
