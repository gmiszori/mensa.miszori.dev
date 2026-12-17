package refresh

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode"

	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
	"mensaplan/internal/sv"
)

// portionsTimeout is how long reading SV's menus may take in all. ETH's menus wait for it.
const portionsTimeout = time.Minute

// addPortions adds the portions' weights to the dishes with nutrition values on ETH's new menus
// (facility id -> date -> menu), from SV's menus of the same canteens. They are an extra: if SV
// can't be read, the weights known from earlier refreshes stay, and a dish without one shows its
// values per 100 g.
func (r *Refresher) addPortions(ctx context.Context, menus map[int]map[string]menu.Day) {
	if r.SV == nil {
		return
	}
	// The meals that need weights, and the weeks of SV's menus that have them.
	type service struct {
		canteen, date string
		dinner        bool
		menu          int // SV's id
		dishes        []menu.Dish
	}
	var services []service
	var weeks []sv.Week
	for _, c := range r.Catalog.Canteens {
		if c.SV == nil {
			continue
		}
		for date, day := range menus[c.ETH] {
			at, err := time.Parse(time.DateOnly, date)
			if err != nil {
				continue
			}
			for _, s := range []service{
				{c.ID, date, false, c.SV.Lunch, withValues(day.Lunch)},
				{c.ID, date, true, c.SV.Dinner, withValues(day.Dinner)},
			} {
				if s.menu != 0 && len(s.dishes) > 0 {
					services = append(services, s)
					weeks = append(weeks, sv.Week{Store: c.SV.Store, Menu: s.menu, Date: at})
				}
			}
		}
	}

	limited, cancel := context.WithTimeout(ctx, portionsTimeout)
	defer cancel()
	published, err := r.SV.Dishes(limited, weeks)
	dishes, found := 0, 0
	for _, s := range services {
		for _, d := range s.dishes {
			dishes++
			if d.Nutrition.PortionGrams = portionGrams(d, published[s.menu][s.date]); d.Nutrition.PortionGrams > 0 {
				found++
			}
		}
	}
	// A few dishes are always missing. If most are, SV's menus have changed.
	if err == nil && found < dishes/4 {
		err = fmt.Errorf("sv: only %d of %d dishes found", found, dishes)
	}
	r.run.Portions = &monitor.Portions{Dishes: dishes, Found: found}
	if err == nil {
		r.Log.Info("portion weights read", "dishes", dishes, "found", found)
		return
	}

	for _, s := range services {
		day := r.Store.On(s.date)[s.canteen]
		meal := day.Lunch
		if s.dinner {
			meal = day.Dinner
		}
		var earlier []sv.Dish
		for _, d := range withValues(meal) {
			earlier = append(earlier, sv.Dish{Line: d.Line.DE, Name: d.Name.DE, Grams: d.Nutrition.PortionGrams, Energy: d.Nutrition.Per100g["energy"]})
		}
		for _, d := range s.dishes {
			if d.Nutrition.PortionGrams == 0 {
				d.Nutrition.PortionGrams = portionGrams(d, earlier)
			}
		}
	}
	if ctx.Err() != nil {
		return // shutting down
	}
	r.Log.Warn("reading portion weights from SV failed, keeping the earlier ones", "err", err)
	r.run.Portions.Err = err.Error()
}

// withValues lists the dishes of a meal that have nutrition values and a portion: what is sold
// by weight has none. The dishes are copies, but share their Nutrition with the meal's.
func withValues(m menu.Meal) []menu.Dish {
	var out []menu.Dish
	for _, d := range m.Dishes {
		if d.Nutrition != nil && !d.Per100g {
			out = append(out, d)
		}
	}
	return out
}

// Weights outside of these, in grams, are placeholders or mistakes.
const minPortion, maxPortion = 20, 3000

// portionGrams finds a dish of ETH's among SV's of the same canteen, day and meal, and returns
// its portion's weight, or 0 if that isn't certain. The names must be the same, and the energy
// about the same where SV has it: the weight of another recipe would give wrong values. If that
// leaves different weights, the counter decides ("GARDEN" is "GARDEN ABEND" on SV's dinner menu).
func portionGrams(d menu.Dish, published []sv.Dish) float64 {
	name, line, energy := words(d.Name.DE), words(d.Line.DE), d.Nutrition.Per100g["energy"]
	var all, atLine []float64
	for _, p := range published {
		if name == "" || words(p.Name) != name || p.Grams < minPortion || p.Grams > maxPortion {
			continue
		}
		if p.Energy > 0 && math.Abs(p.Energy-energy) > max(5, 0.1*energy) {
			continue
		}
		all = append(all, p.Grams)
		if line != "" && strings.HasPrefix(words(p.Line)+" ", line+" ") {
			atLine = append(atLine, p.Grams)
		}
	}
	if grams := agreed(all); grams > 0 {
		return grams
	}
	return agreed(atLine)
}

// agreed returns the weight if all of the given are the same, else 0.
func agreed(grams []float64) float64 {
	if len(grams) == 0 {
		return 0
	}
	for _, g := range grams {
		if g != grams[0] {
			return 0
		}
	}
	return grams[0]
}

// words is s in lower case with single spaces instead of punctuation: ETH and SV write the same
// name with different quotes, dashes and capitals.
func words(s string) string {
	return strings.Join(strings.FieldsFunc(strings.ToLower(s), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	}), " ")
}
