package web

import (
	"encoding/json"
	"fmt"
	"html"
	"html/template"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
)

// This file turns the store's menus into what templates/page.html shows.

// pageData is everything the template shows. It is the same for every visitor: their
// settings are applied in the browser.
type pageData struct {
	Lang    string                                      // pageLang: the language until boot.js knows better
	T       func(key string, args ...any) string        // a text in Lang, for attributes and meta tags
	B       func(key string, args ...any) template.HTML // a text in both languages, see tr
	Version string                                      // appended to CSS and JS links, so browsers fetch new versions
	Launch  []launchImage                               // the images iOS shows while the app starts
	SiteURL string                                      // e.g. "https://mensa.miszori.dev", for link previews

	Date      string // the day shown, YYYY-MM-DD
	Hash      string // changes whenever what the page shows changes; see pageHash
	Menus     string // changes when the menus change, but not with a deploy; see menusHash
	IsToday   bool
	Notice    template.HTML // e.g. "No menus for Saturday 24 October. Showing Monday 26 October."
	Calendar  calendar      // the day picker's weeks; no weeks when there are no menus
	DayLabel  template.HTML // the day shown, short: "Mon 26"
	Meal      string        // "lunch" or "dinner": which one to show first
	Campuses  []option
	Allergens []option
	Canteens  []canteenView
	Footer    template.HTML // where the menus come from
	Updated   template.HTML // when they were last refreshed
	JSTexts   string        // every interface text in both languages and every mode, as JSON, for app.js
	Stats     bool          // the page sends anonymous usage reports, see Server.Stats
}

type option struct {
	ID   string
	Name template.HTML
}

type canteenView struct {
	ID, Name, Campus, CampusName, MapURL string
	Order                                int        // position in the catalog
	Hours                                string     // e.g. "11:15-14:00 17:30-19:30", for app.js
	Lat, Lng                             float64    // for app.js to sort by distance
	Meals                                []mealView // lunch, then dinner
}

type mealView struct {
	Kind     string // "lunch" or "dinner"
	From, To string
	Dishes   []dishView
}

type dishView struct {
	NameEN, NameDE    string // for app.js to recognise starred dishes
	Name, Description template.HTML
	DietIcon          template.HTML // see dietIcon; "" when the diet is unknown
	Line              template.HTML // the counter's label, see lineLabel; "" for none
	Diet              string
	Allergens         template.HTML // display names, comma separated
	AllergenIDs       string        // space separated, for app.js to hide dishes
	Per100g           bool
	Prices            menu.Prices
	Photo             string
	Order             int // position on the source's menu
	// Nutrition values per 100 g for app.js, see nutrients; "" when the source published
	// none. PortionGrams is the portion's weight and PortionNutrition the values in all of it,
	// both "" when the weight is unknown (ETH doesn't publish it).
	Nutrition, PortionNutrition, PortionGrams string
}

// buildPage decides which day and meal to show and turns the store's data into pageData.
// lang only picks the language of attributes and meta tags; every visible text is in both.
func (s *Server) buildPage(lang, requested, meal string, now time.Time) pageData {
	today := now.Format(time.DateOnly)
	dates := s.offered(today)

	// Which day: the requested one, else today, else the next day with menus.
	date := today
	_, err := time.Parse(time.DateOnly, requested)
	unreadable := requested != "" && err != nil // e.g. "?day=foo" or "2026-02-30" in a link
	if err == nil {
		date = requested
	} else if !slices.Contains(dates, today) && len(dates) > 0 {
		date = dates[0]
	}
	day, _ := time.ParseInLocation(time.DateOnly, date, s.Zone)

	p := pageData{
		Lang:    lang,
		T:       func(key string, args ...any) string { return translate(lang, key, args...) },
		B:       tr,
		Version: s.version,
		Launch:  s.launch,
		Date:    date, IsToday: date == today,
		DayLabel: dated(both(shortDay("en", day), shortDay("de", day)), both(day.Format(time.DateOnly), "")),
	}
	switch {
	case len(dates) == 0:
		p.Notice = tr("nothingYet")
	case unreadable:
		p.Notice = dated(both(translate("en", "unreadableDay", longDay("en", day)), translate("de", "unreadableDay", longDay("de", day))),
			both(translate("en", "unreadableDay", day.Format(time.DateOnly)), translate("de", "unreadableDay", day.Format(time.DateOnly))))
	case requested == "" && date != today:
		todayTime, _ := time.ParseInLocation(time.DateOnly, today, s.Zone)
		p.Notice = dated(both(
			translate("en", "noMenusToday", longDay("en", todayTime), longDay("en", day)),
			translate("de", "noMenusToday", longDay("de", todayTime), longDay("de", day))),
			both(translate("en", "noMenusToday", today, date), translate("de", "noMenusToday", today, date)))
	}
	p.Calendar = buildCalendar(dates, date, s.Zone)
	for _, c := range s.Catalog.Campuses {
		p.Campuses = append(p.Campuses, option{ID: c.ID, Name: both(c.Name, c.Name)})
	}
	for _, a := range menu.Allergens {
		p.Allergens = append(p.Allergens, option{ID: a, Name: both(allergenNames["en"][a], allergenNames["de"][a])})
	}

	// One view per canteen, in catalog order; app.js puts the visitor's favourites first.
	menus := s.Store.On(date)
	hasDinner := false
	for i, c := range s.Catalog.Canteens {
		v := s.canteenView(c, menus[c.ID])
		v.Order = i
		if len(v.Meals[0].Dishes)+len(v.Meals[1].Dishes) == 0 {
			continue
		}
		hasDinner = hasDinner || len(v.Meals[1].Dishes) > 0
		p.Canteens = append(p.Canteens, v)
	}

	// The meal asked for (the picker keeps it when switching days); otherwise lunch, except
	// after 15:00 today, when dinner is what people are looking for. app.js decides the same
	// way for pages saved for offline use.
	switch {
	case meal == "lunch" || meal == "dinner":
		p.Meal = meal
	case p.IsToday && hasDinner && now.Hour() >= 15:
		p.Meal = "dinner"
	default:
		p.Meal = "lunch"
	}

	// When the menus were last refreshed, and the same in Unix time for the Informatiker
	// mode (null for never).
	updated, unix := "", "null"
	if times := s.Store.Updated(); len(times) > 0 {
		var latest time.Time
		for _, u := range times {
			if u.After(latest) {
				latest = u
			}
		}
		updated = latest.In(s.Zone).Format("02.01.2006 15:04")
		unix = strconv.FormatInt(latest.Unix(), 10)
	}
	p.Footer = tr("footer")
	if updated == "" {
		p.Updated = trEach("updated", func(lang string) []any { return []any{texts[lang]["never"], unix} })
	} else {
		p.Updated = tr("updated", updated, unix)
	}

	// {"en": {...}, "de": {...}, "modes": {"informatiker": {"en": {...}, "de": {...}}}}
	js, _ := json.Marshal(map[string]any{"en": texts["en"], "de": texts["de"], "modes": modeTexts})
	p.JSTexts = string(js)
	p.Stats = s.Stats != nil
	p.Menus = menusHash(p)
	p.Hash = pageHash(p)
	return p
}

// offered lists the days the picker offers: those with menus from today on, at most ten.
func (s *Server) offered(today string) []string {
	var dates []string
	for _, d := range s.Store.Dates() {
		if d >= today {
			dates = append(dates, d)
		}
	}
	if len(dates) > 10 {
		dates = dates[:10]
	}
	return dates
}

// canteenView prepares one canteen's menu in both languages. Every dish is included: app.js
// hides those the visitor's settings filter out and puts starred ones first.
func (s *Server) canteenView(c catalog.Canteen, day menu.Day) canteenView {
	v := canteenView{
		ID: c.ID, Name: c.Name, Campus: c.Campus, CampusName: s.Catalog.CampusName(c.Campus),
		Lat: c.Lat, Lng: c.Lng,
		MapURL: "https://www.google.com/maps/search/?api=1&query=" + url.QueryEscape(c.Name+", "+c.Address),
	}
	convert := func(kind string, m menu.Meal) mealView {
		out := mealView{Kind: kind, From: m.From, To: m.To}
		for i, d := range m.Dishes {
			var en, de []string
			for _, a := range d.Allergens {
				en = append(en, allergenNames["en"][a])
				de = append(de, allergenNames["de"][a])
			}
			dv := dishView{
				NameEN:      d.Name.In("en"),
				NameDE:      d.Name.In("de"),
				Name:        both(d.Name.In("en"), d.Name.In("de")),
				Description: both(d.Description.In("en"), d.Description.In("de")),
				Line:        lineLabel(d),
				Diet:        d.Diet,
				DietIcon:    dietIcon(d.Diet),
				Allergens:   both(strings.Join(en, ", "), strings.Join(de, ", ")),
				AllergenIDs: strings.Join(d.Allergens, " "),
				Per100g:     d.Per100g,
				Prices:      d.Prices,
				Photo:       photoKey(d.Photo),
				Order:       i,
			}
			if n := d.Nutrition; n != nil {
				dv.Nutrition = nutrients(n.Per100g)
				if n.PortionGrams > 0 {
					dv.PortionGrams = strconv.FormatFloat(math.Round(n.PortionGrams), 'f', -1, 64)
					dv.PortionNutrition = nutrients(n.InPortion())
				}
			}
			out.Dishes = append(out.Dishes, dv)
		}
		return out
	}
	v.Meals = []mealView{convert("lunch", day.Lunch), convert("dinner", day.Dinner)}
	for _, m := range v.Meals {
		if m.From != "" && len(m.Dishes) > 0 {
			v.Hours = strings.TrimSpace(v.Hours + " " + m.From + "-" + m.To)
		}
	}
	return v
}

// photoKey is the name a photo has in /photos/<key>.jpg, or "" for dishes without a photo.
func photoKey(url string) string {
	if url == "" {
		return ""
	}
	return menu.PhotoKey(url)
}

// formatPrice shows 7 as "7.00" and an unknown (zero) price as "–".
func formatPrice(f float64) string {
	if f <= 0 {
		return "–"
	}
	return fmt.Sprintf("%.2f", f)
}

// nutrients writes nutrition values as app.js reads them: the amounts in the order of
// menu.NutrientKeys, separated by spaces, with "-" for one the source didn't publish. Energy is
// in whole kcal, salt in grams with two decimals, the rest in grams with one.
func nutrients(n menu.Nutrients) string {
	parts := make([]string, len(menu.NutrientKeys))
	for i, key := range menu.NutrientKeys {
		v, ok := n[key]
		decimals := 1
		switch key {
		case "energy":
			decimals = 0
		case "salt":
			decimals = 2
		}
		parts[i] = "-"
		if ok {
			parts[i] = strconv.FormatFloat(v, 'f', decimals, 64)
		}
	}
	return strings.Join(parts, " ")
}

// lineLabel is the label of the counter a dish is served at, shown after its name. A label
// the dish's name already contains, such as "Pasta" on "Pasta Arrabbiata", is left out, in
// each language on its own.
func lineLabel(d menu.Dish) template.HTML {
	en, de := d.Line.In("en"), d.Line.In("de")
	if repeats(en, d.Name.In("en")) {
		en = ""
	}
	if repeats(de, d.Name.In("de")) {
		de = ""
	}
	label := func(lang, text string) string {
		if text == "" {
			return ""
		}
		attr := ""
		if lang != "" {
			attr = ` lang="` + lang + `"`
		}
		return `<span class="dish-line"` + attr + `>` + html.EscapeString(text) + `</span>`
	}
	if en == de {
		return template.HTML(label("", en))
	}
	return template.HTML(label("en", en) + label("de", de))
}

// repeats reports whether the words of line appear one after another in name, ignoring case
// and punctuation: "Tagessuppe" repeats in "Tagessuppe: Kürbis", "Hit" does not in "White".
func repeats(line, name string) bool {
	words := func(s string) string {
		return " " + strings.Join(strings.FieldsFunc(strings.ToLower(s), func(r rune) bool {
			return !unicode.IsLetter(r) && !unicode.IsDigit(r)
		}), " ") + " "
	}
	l := words(line)
	return strings.TrimSpace(l) != "" && strings.Contains(words(name), l)
}

// dietIcon is the diet's icon from the page's sprite, shown before the dish's name. Its name
// is the icon's tooltip and what screen readers say, in each language.
func dietIcon(diet string) template.HTML {
	en, de := dietNames["en"][diet], dietNames["de"][diet]
	if en == "" {
		return ""
	}
	icon := func(lang, name string) string {
		attr := ""
		if lang != "" {
			attr = ` lang="` + lang + `"`
		}
		name = html.EscapeString(name)
		return `<span class="diet-icon"` + attr + ` role="img" aria-label="` + name + `" title="` + name + `">` +
			`<svg aria-hidden="true"><use href="#diet-` + diet + `"/></svg></span>`
	}
	if en == de {
		return template.HTML(icon("", en))
	}
	return template.HTML(icon("en", en) + icon("de", de))
}
