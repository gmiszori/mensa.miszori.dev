// Package food2050 reads menus from app.food2050.ch, the menu website of ZFV, which runs the
// UZH canteens and several others (PHZH, ZHdK, ZHAW).
//
// The site has no public API, so we read the data its pages embed for the browser (see
// nextdata.go) and pick out the objects we need by their "__typename".
//
// The site changed its data in December 2026 (renamed types, "dish" became "served", numbers
// as strings). Both the old and the new shapes are read, so a rollback on their side, or an
// old page in a cache, still works.
//
// Two kinds of pages are used:
//   - the weekly page of an outlet: dishes per day, without prices
//   - a dish's detail page: its prices and, once the canteen has uploaded one on the day
//     itself, a photo
package food2050

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"mensaplan/internal/menu"
)

// PhotoURL is where FOOD2050's dish photos are; the photo handler downloads only from here.
const PhotoURL = "https://storage.googleapis.com/dish-images-prod/"

// Origin is where FOOD2050's pages are. Pages are fetched only from here, redirects included,
// so neither the links in a page's data nor a redirect can make the server call other
// addresses, such as other containers.
const Origin = "https://app.food2050.ch"

// Client fetches pages. Use New.
type Client struct {
	http   *http.Client
	origin *url.URL
}

// New returns a client for the pages on Origin.
func New(httpClient *http.Client) *Client { return newClient(httpClient, Origin) }

// newClient returns a client for the pages on origin (a test server in tests).
func newClient(httpClient *http.Client, origin string) *Client {
	o, err := url.Parse(origin)
	if err != nil {
		panic(err)
	}
	c := &Client{origin: o}
	client := *httpClient
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return errors.New("stopped after 10 redirects")
		}
		if !c.allowed(req.URL) {
			return fmt.Errorf("redirect to %s refused: not on %s", req.URL, c.origin)
		}
		return nil
	}
	c.http = &client
	return c
}

// allowed reports whether u is on the client's origin: same scheme, host and port.
func (c *Client) allowed(u *url.URL) bool {
	return u.Scheme == c.origin.Scheme && u.Host == c.origin.Host
}

// Item is one dish from a weekly page, plus the detail page that has its prices.
type Item struct {
	Dish      menu.Dish
	DetailURL string
}

// Week returns the dishes on one weekly page for the ISO week containing day, keyed by date
// ("YYYY-MM-DD"). Dates outside that week are dropped (the page shows neighbouring days too).
func (c *Client) Week(ctx context.Context, pageURL string, day time.Time) (map[string][]Item, error) {
	year, week := day.ISOWeek()
	u := fmt.Sprintf("%s?week=%d&year=%d", pageURL, week, year)
	data, err := c.fetch(ctx, u)
	if err != nil {
		return nil, err
	}
	monday := day.AddDate(0, 0, -((int(day.Weekday()) + 6) % 7)).Format(time.DateOnly)
	sunday := day.AddDate(0, 0, 6-((int(day.Weekday())+6)%7)).Format(time.DateOnly)

	days, err := data.find("OutletMenuChannelCalendarRangeDay", "OutletMenuCategoryCalendarRangeDay")
	if err != nil {
		return nil, fmt.Errorf("GET %s: %w", u, err)
	}
	result := map[string][]Item{}
	seen := map[string]bool{} // the same item can appear in the data more than once
	for _, raw := range days {
		var d weekDay
		if json.Unmarshal(raw, &d) != nil || len(d.From.DateLocal) < 10 {
			continue
		}
		date := d.From.DateLocal[:10]
		if date < monday || date > sunday {
			continue
		}
		for _, it := range d.MenuItems {
			if it.recipe() == nil || seen[it.ID] {
				continue
			}
			seen[it.ID] = true
			if dish, ok := it.recipe().toDish(); ok {
				dish.Line = menu.Same(menu.LineName(it.Category.Name))
				result[date] = append(result[date], Item{Dish: dish, DetailURL: it.DetailURL})
			}
		}
	}
	return result, nil
}

// errNoDish means a detail page loaded but held no dish: an error or empty page, not a dish
// without prices.
var errNoDish = errors.New("no dish on the page")

// Detail returns the prices, photo URL and nutrition values on a dish's detail page. A page
// without a dish is an error, so the caller keeps what it knew instead of blank values.
func (c *Client) Detail(ctx context.Context, detailURL string) (menu.Detail, error) {
	data, err := c.fetch(ctx, detailURL)
	if err != nil {
		return menu.Detail{}, err
	}
	items, err := data.find("OutletMenuItemDish")
	if err != nil {
		return menu.Detail{}, fmt.Errorf("GET %s: %w", detailURL, err)
	}
	for _, raw := range items {
		var it menuItem
		if json.Unmarshal(raw, &it) != nil {
			continue
		}
		r := it.recipe()
		if r == nil && len(it.Prices) == 0 {
			continue
		}
		d := menu.Detail{Prices: prices(it)}
		if r != nil {
			d.Photo = r.ImageURL
			d.Nutrition = r.Stats.nutrition()
		}
		return d, nil
	}
	return menu.Detail{}, fmt.Errorf("GET %s: %w", detailURL, errNoDish)
}

// recipe returns the dish the item serves, from whichever field the page uses.
func (it menuItem) recipe() *dish {
	if it.Served != nil {
		return it.Served
	}
	return it.Dish
}

// prices sorts a menu item's prices into the three customer groups.
func prices(it menuItem) menu.Prices {
	var p menu.Prices
	for _, price := range it.Prices {
		amount, err := parseAmount(price.Amount)
		if err != nil || amount <= 0 || price.Currency != "" && price.Currency != "CHF" {
			continue
		}
		switch group := strings.ToLower(price.Category.Name); {
		case strings.Contains(group, "stud"):
			p.Student = amount
		case strings.Contains(group, "mitarb") || strings.Contains(group, "angest") || strings.Contains(group, "staff"):
			p.Staff = amount
		case strings.Contains(group, "extern") || strings.Contains(group, "gast") || strings.Contains(group, "gäst") || strings.Contains(group, "guest"):
			p.External = amount
		case len(it.Prices) == 1: // a single price applies to everyone
			p = menu.Prices{Student: amount, Staff: amount, External: amount}
		}
	}
	return p
}

// ---- page data shapes (only the fields we use) ----

type weekDay struct {
	From struct {
		DateLocal string `json:"dateLocal"` // "2026-10-26T00:00:00+01:00"
	} `json:"from"`
	MenuItems []menuItem `json:"menuItems"`
}

type menuItem struct {
	ID        string   `json:"id"`
	DetailURL string   `json:"detailUrl"`
	Served    *dish    `json:"served"` // since December 2026
	Dish      *dish    `json:"dish"`   // before
	Category  category `json:"category"`
	Prices    []struct {
		Amount   string `json:"amount"` // a string, e.g. "9" or "7.50"
		Currency string `json:"currency"`
		Category struct {
			Name string `json:"name"` // "Studierende", "Mitarbeitende", "Externe"
		} `json:"priceCategory"`
	} `json:"prices"`
}

// category is the counter a dish is served at ("garden", "butcher", "voll anders"). Anything
// other than an object, such as a reference the page data couldn't resolve, is read as no
// category, so the dish is still shown.
type category struct {
	Name string
}

func (c *category) UnmarshalJSON(b []byte) error {
	var v struct {
		Name string `json:"name"`
	}
	if json.Unmarshal(b, &v) == nil {
		c.Name = v.Name
	}
	return nil
}

type dish struct {
	Name         string `json:"name"`
	Description  string `json:"description"`
	IsVegan      bool   `json:"isVegan"`
	IsVegetarian bool   `json:"isVegetarian"`
	ImageURL     string `json:"imageUrl"` // only on detail pages, and only once a photo was uploaded
	Stats        *stats `json:"stats"`    // only on detail pages
	// Allergens the dish contains. "traceAllergens" (may contain traces) are left out.
	Allergens []struct {
		ExternalID string `json:"externalId"` // "cerealsContainingGluten", "soybeans", ...
		Allergen   struct {
			ExternalID string `json:"externalId"`
		} `json:"allergen"` // before December 2026, the ID was wrapped in this
	} `json:"allergens"`
}

// stats holds a dish's nutrition values, each per 100 g and for the whole portion.
type stats struct {
	ServingWeight *struct {
		Amount number `json:"amount"`
		Unit   string `json:"unit"` // "g"
	} `json:"servingWeight"`
	Energy        *amount `json:"energy"`
	Fat           *amount `json:"fat"`
	SaturatedFat  *amount `json:"saturatedFat"`
	Carbohydrates *amount `json:"carbohydrates"`
	Sugar         *amount `json:"sugar"`
	Fibers        *amount `json:"fibers"`
	Protein       *amount `json:"protein"`
	Salt          *amount `json:"salt"`
}

type amount struct {
	Per100g  number `json:"amountPer100g"`
	Total    number `json:"amountTotal"` // in the whole portion
	OldTotal number `json:"amount"`      // the same, before December 2026
	Unit     string `json:"unit"`        // "kcal" for energy, "g" for the rest
}

// total is the amount in the whole portion.
func (a *amount) total() float64 {
	if a.Total != 0 {
		return float64(a.Total)
	}
	return float64(a.OldTotal)
}

// number is a JSON number the page writes either as a number (12.5) or as a string ("12.5").
type number float64

func (n *number) UnmarshalJSON(b []byte) error {
	s := strings.Trim(string(b), `"`)
	if s == "" || s == "null" {
		*n = 0
		return nil
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return err
	}
	*n = number(f)
	return nil
}

// nutrition returns the dish's nutrition values, or nil if the page has none.
func (s *stats) nutrition() *menu.Nutrition {
	if s == nil || s.Energy == nil || s.Energy.Per100g <= 0 {
		return nil
	}
	n := &menu.Nutrition{Per100g: menu.Nutrients{}}
	if s.ServingWeight != nil && s.ServingWeight.Unit == "g" && s.ServingWeight.Amount > 0 {
		n.PortionGrams = float64(s.ServingWeight.Amount)
		n.Portion = menu.Nutrients{}
	}
	for key, a := range map[string]*amount{"energy": s.Energy, "fat": s.Fat, "saturates": s.SaturatedFat,
		"carbohydrates": s.Carbohydrates, "sugars": s.Sugar, "fibre": s.Fibers, "protein": s.Protein, "salt": s.Salt} {
		if a == nil {
			continue
		}
		scale := 1.0 // to kcal for energy, to grams for the rest
		switch strings.ToLower(a.Unit) {
		case "kcal", "g", "":
		case "kj":
			scale = 1 / menu.KJPerKcal
		case "mg":
			scale = 0.001
		default:
			continue
		}
		if a.Per100g < 0 || a.total() < 0 {
			continue
		}
		n.Per100g[key] = float64(a.Per100g) * scale
		if n.Portion != nil {
			n.Portion[key] = a.total() * scale
		}
	}
	return n
}

// meatless matches words that suggest a dish has no meat, in English and German.
var meatless = regexp.MustCompile(`(?i)vegan|vegi|veggie|vegetar|tofu|seitan|tempeh`)

func (d *dish) toDish() (menu.Dish, bool) {
	name := menu.TidyName(d.Name)
	if name == "" {
		return menu.Dish{}, false
	}
	var names []string
	for _, a := range d.Allergens {
		id := a.ExternalID
		if id == "" {
			id = a.Allergen.ExternalID
		}
		names = append(names, id)
	}
	out := menu.Dish{
		Name:        menu.Same(name),
		Description: menu.Same(menu.CleanText(d.Description)),
		Allergens:   menu.AllergenSet(names),
	}
	switch {
	case d.IsVegan:
		out.Diet = "vegan"
	case d.IsVegetarian:
		out.Diet = "vegetarian"
	case meatless.MatchString(name + " " + d.Description):
		// The source doesn't flag every vegetarian dish ("Vegane Hackbällchen", "Butter
		// Tofu"). Calling those meat would be wrong, and the words alone don't say which of
		// vegan or vegetarian, so the dish gets no tag.
	default:
		// Not vegetarian means meat or fish; the fish allergen tells them apart.
		out.Diet = "meat"
		for _, a := range out.Allergens {
			if a == "fish" {
				out.Diet = "fish"
			}
		}
	}
	return out, true
}

// fetch downloads a page and returns its embedded Next.js data.
func (c *Client) fetch(ctx context.Context, pageURL string) (*nextData, error) {
	u, err := url.Parse(pageURL)
	if err != nil {
		return nil, err
	}
	if !c.allowed(u) {
		return nil, fmt.Errorf("GET %s refused: not on %s", pageURL, c.origin)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, pageURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mensaplan/1.0")
	// FOOD2050's CDN keeps a separate copy of each page per encoding, and its compressed
	// copies have been seen empty for an hour while the uncompressed ones had every dish.
	req.Header.Set("Accept-Encoding", "identity")
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GET %s: %s", pageURL, resp.Status)
	}
	html, err := io.ReadAll(io.LimitReader(resp.Body, 10<<20))
	if err != nil {
		return nil, err
	}
	data := parseNextData(html)
	if len(data.rows) == 0 {
		return nil, fmt.Errorf("GET %s: no page data found (did the site change?)", pageURL)
	}
	return data, nil
}

func parseAmount(s string) (float64, error) {
	var f float64
	_, err := fmt.Sscan(strings.ReplaceAll(s, ",", "."), &f)
	return f, err
}
