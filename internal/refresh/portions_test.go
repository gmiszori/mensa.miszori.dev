package refresh

import (
	"context"
	"net/http"
	"testing"

	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
	"mensaplan/internal/sv"
)

func ethDish(name, line string, energy float64) menu.Dish {
	return menu.Dish{Name: menu.Text{EN: "in English", DE: name}, Line: menu.Same(line), Nutrition: &menu.Nutrition{Per100g: menu.Nutrients{"energy": energy}}}
}

func TestPortionGrams(t *testing.T) {
	published := []sv.Dish{
		{Line: "GARDEN ABEND", Name: "Oriental Naan", Grams: 566, Energy: 108},
		{Line: "HOME ABEND", Name: "Oriental Naan", Grams: 520, Energy: 123},
		{Line: "GARDEN", Name: "Weihnachtsmenu", Grams: 450, Energy: 126},
		{Line: "HOME", Name: "Weihnachtsmenu", Grams: 440, Energy: 118},
		{Line: "Pasta", Name: `Pasta "al salame piccante"`, Grams: 1165, Energy: 202},
		{Line: "Eins", Name: "Pizza", Grams: 475, Energy: 205},
		{Line: "Zwei", Name: "Pizza", Grams: 475, Energy: 205},
		{Line: "RAMEN", Name: "Miso Ramen", Grams: 810}, // no values of its own
		{Line: "BUFFET", Name: "Buffet"},
		{Line: "GARDEN", Name: "Placeholder", Grams: 1, Energy: 100},
		{Line: "GARDEN", Name: "–", Grams: 400, Energy: 100},
	}
	for _, c := range []struct {
		name, line string
		energy     float64
		want       float64
	}{
		{"Oriental Naan", "GARDEN", 109, 566},
		{"Oriental Naan", "HOME", 123, 520},
		{"Weihnachtsmenu", "GARDEN", 122, 450}, // both energies are close: the counter decides
		{"Weihnachtsmenu", "HOME", 122, 440},
		{"Weihnachtsmenu", "STREET", 122, 0},
		{"Weihnachtsmenu", "", 122, 0},
		{"Pasta «Al Salame Piccante»", "Pasta", 202, 1165},
		{"Pizza", "Drei", 205, 475}, // both weigh the same
		{"Pizza", "Eins", 260, 0},   // another recipe
		{"Miso Ramen", "RAMEN", 70, 810},
		{"Ramen", "RAMEN", 70, 0},
		{"Buffet", "BUFFET", 100, 0},
		{"Placeholder", "GARDEN", 100, 0},
		{"...", "GARDEN", 100, 0},
	} {
		if got := portionGrams(ethDish(c.name, c.line, c.energy), published); got != c.want {
			t.Errorf("%s at %q with %v kcal: %v g, want %v", c.name, c.line, c.energy, got, c.want)
		}
	}
}

// While SV can't be read, the dishes keep the weights they had, unless the recipe changed, and
// the refresh says so without counting as failed.
func TestPortionsWithoutSV(t *testing.T) {
	r := newTestRefresher(t, files{}) // every request fails
	r.Catalog = &catalog.Catalog{Canteens: []catalog.Canteen{
		{ID: "sv", ETH: 9, SV: &catalog.SVMenus{Store: 1, Lunch: 2, Dinner: 3}}, {ID: "other", ETH: 20},
	}}
	const date = "2026-12-17"
	weighed := func(d menu.Dish, grams float64) menu.Dish {
		d.Nutrition.PortionGrams = grams
		return d
	}
	r.Store.Replace("sv", date, date, map[string]menu.Day{date: {
		Lunch:  menu.Meal{Dishes: []menu.Dish{weighed(ethDish("Curry", "HOME", 120), 450), weighed(ethDish("Salad", "HOME", 80), 300)}},
		Dinner: menu.Meal{Dishes: []menu.Dish{weighed(ethDish("Curry", "HOME", 120), 500)}},
	}})
	menus := func() map[int]map[string]menu.Day {
		return map[int]map[string]menu.Day{
			9: {date: {
				Lunch:  menu.Meal{Dishes: []menu.Dish{ethDish("Curry", "HOME", 120), ethDish("Salad", "HOME", 160), {Name: menu.Same("Soup")}}},
				Dinner: menu.Meal{Dishes: []menu.Dish{ethDish("Curry", "HOME", 120)}},
			}},
			20: {date: {Lunch: menu.Meal{Dishes: []menu.Dish{ethDish("Curry", "HOME", 120)}}}},
		}
	}

	fresh := menus()
	r.addPortions(context.Background(), fresh) // no client: nothing to do
	if r.run.Portions != nil || fresh[9][date].Lunch.Dishes[0].Nutrition.PortionGrams != 0 {
		t.Errorf("without a client: %+v", r.run)
	}

	r.SV = sv.New(&http.Client{Transport: files{}})
	r.addPortions(context.Background(), fresh)
	grams := func(m menu.Meal, i int) float64 { return m.Dishes[i].Nutrition.PortionGrams }
	day := fresh[9][date]
	if grams(day.Lunch, 0) != 450 || grams(day.Lunch, 1) != 0 || grams(day.Dinner, 0) != 500 || grams(fresh[20][date].Lunch, 0) != 0 {
		t.Errorf("kept weights: lunch %v and %v, dinner %v, another canteen %v",
			grams(day.Lunch, 0), grams(day.Lunch, 1), grams(day.Dinner, 0), grams(fresh[20][date].Lunch, 0))
	}
	if p := r.run.Portions; p == nil || p.Err == "" || p.Dishes != 3 || p.Found != 0 || r.run.Failed() {
		t.Errorf("run: %+v, failed %v", p, r.run.Failed())
	}

	// Cut short by shutting down: not a problem to report.
	r.run.Portions = nil
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if r.addPortions(ctx, menus()); r.run.Portions.Err != "" {
		t.Errorf("reported while shutting down: %s", r.run.Portions.Err)
	}
}
