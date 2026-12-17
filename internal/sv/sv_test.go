package sv

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

// site stands in for SV's website and the services behind it, so the test never goes online. It
// accepts only the current keys.
type site struct {
	guest, firebase string
	asked           []string // the paths of all requests
	redirect        bool     // the guest service redirects elsewhere
}

const menus = `[
 {"found": {"name": "projects/qnips-sv-group-ch/databases/(default)/documents/Release/de-CH/Menus/7/Years/2026/Weeks/53", "fields": {
  "StoreId": {"integerValue": "42"},
  "Days": {"arrayValue": {"values": [
   {"mapValue": {"fields": {"Date": {"timestampValue": "2026-12-28T00:00:00Z"}, "Categories": {"arrayValue": {"values": [
    {"mapValue": {"fields": {"Id": {"integerValue": "1"}, "Name": {"stringValue": "GARDEN"}, "Products": {"arrayValue": {"values": [
     {"mapValue": {"fields": {"Name": {"stringValue": "Curry"}, "WeightInGrams": {"doubleValue": 450.5},
      "NutritionFacts": {"mapValue": {"fields": {"KCalPer100": {"integerValue": "126"}}}}}}},
     {"mapValue": {"fields": {"Name": {"stringValue": "Ramen"}, "WeightInGrams": {"integerValue": "810"}, "NutritionFacts": {"nullValue": null}}}},
     {"mapValue": {"fields": {"Name": {"stringValue": "Buffet"}, "WeightInGrams": {"doubleValue": "NaN"}}}}
    ]}}}}},
    {"mapValue": {"fields": {"Name": {"stringValue": "Closed"}, "Products": {"arrayValue": {}}}}}
   ]}}}}},
   {"mapValue": {"fields": {"Date": {"timestampValue": "2026-12-29T00:00:00Z"}, "Categories": {"arrayValue": {}}}}}
  ]}}}}},
 {"missing": "projects/qnips-sv-group-ch/databases/(default)/documents/Release/de-CH/Menus/7/Years/2027/Weeks/1"},
 {"found": {"name": "projects/qnips-sv-group-ch/databases/(default)/documents/Release/de-CH/Menus/8/Years/2026/Weeks/53", "fields": {"StoreId": {"integerValue": "43"}}}}
]`

func (s *site) RoundTrip(r *http.Request) (*http.Response, error) {
	s.asked = append(s.asked, r.URL.Host+r.URL.Path)
	status, body, header := http.StatusOK, "", http.Header{}
	switch r.URL.String() {
	case siteURL:
		body = `<script>inline()</script><script src="https://elsewhere.example/a.js"></script><script src="main-1.js" type="module"></script>`
	case siteURL + "main-1.js":
		body = "import{a as b}from\"./chunk-A.js\";import\"./chunk-B.js\";import(\"./chunk-A.js\");x={apiKey:t.apiKey}"
	case siteURL + "chunk-A.js":
		body = "import\"./main-1.js\";y={appsApi:{authHeader:`" + s.guest + "`}}"
	case siteURL + "chunk-B.js":
		body = `z={apiKey:"` + s.firebase + `"}`
	case guestURL:
		switch {
		case s.redirect:
			status = http.StatusFound
			header.Set("Location", "https://elsewhere.example/")
		case r.Header.Get("Authorization") != s.guest || r.Header.Get("App-Brand") != brand:
			status = http.StatusUnauthorized
		default:
			body = `{"CustomToken": "guest"}`
		}
	case signInURL:
		var in struct{ Token string }
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Token != "guest" || r.Header.Get("X-Goog-Api-Key") != s.firebase {
			status = http.StatusBadRequest
			break
		}
		body = `{"idToken": "session"}`
	case storeURL + documents + ":batchGet":
		if r.Header.Get("Authorization") != "Bearer session" {
			status = http.StatusForbidden
			break
		}
		body = menus
	default:
		return nil, fmt.Errorf("unexpected request %s", r.URL)
	}
	return &http.Response{StatusCode: status, Status: fmt.Sprint(status), Header: header, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}

// The last days of 2026 are in its week 53, the first Monday of 2027 in week 1.
var weeks = []Week{
	{Store: 42, Menu: 7, Date: time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC)},
	{Store: 42, Menu: 7, Date: time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)}, // the same week
	{Store: 42, Menu: 7, Date: time.Date(2027, 1, 4, 0, 0, 0, 0, time.UTC)},
}

func TestDishes(t *testing.T) {
	s := &site{guest: "key one", firebase: "AIzaOne"}
	c := New(&http.Client{Transport: s})
	want := map[int]map[string][]Dish{7: {"2026-12-28": {
		{Line: "GARDEN", Name: "Curry", Grams: 450.5, Energy: 126},
		{Line: "GARDEN", Name: "Ramen", Grams: 810},
		{Line: "GARDEN", Name: "Buffet"},
	}}}
	got, err := c.Dishes(context.Background(), weeks)
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("dishes: %+v, %v", got, err)
	}
	// The page, three scripts, the guest token, the session and the menus.
	if len(s.asked) != 7 {
		t.Errorf("requests: %v", s.asked)
	}

	// The keys are read once...
	s.asked = nil
	if _, err := c.Dishes(context.Background(), weeks); err != nil || len(s.asked) != 3 {
		t.Errorf("the second time: %v, requests %v", err, s.asked)
	}
	// ...and again when SV has changed them.
	s.guest, s.firebase = "key two", "AIzaTwo"
	if _, err := c.Dishes(context.Background(), weeks); err != nil {
		t.Errorf("after the keys changed: %v", err)
	}

	// A menu of another canteen is refused; the others still count.
	got, err = c.Dishes(context.Background(), append(weeks, Week{Store: 42, Menu: 8, Date: weeks[0].Date}))
	if err == nil || !reflect.DeepEqual(got, want) {
		t.Errorf("with a menu of another store: %+v, %v", got, err)
	}

	// Nothing to look up: no requests.
	s.asked = nil
	if got, err := c.Dishes(context.Background(), nil); len(got) != 0 || err != nil || len(s.asked) != 0 {
		t.Errorf("no weeks: %v, %v, requests %v", got, err, s.asked)
	}
}

func TestErrors(t *testing.T) {
	for name, c := range map[string]struct {
		site *site
		want string
	}{
		"no keys":    {&site{}, "access keys not found in its 3 scripts"},
		"redirected": {&site{guest: "secret", firebase: "AIzaSecret", redirect: true}, "redirect to elsewhere.example refused"},
	} {
		got, err := New(&http.Client{Transport: c.site}).Dishes(context.Background(), weeks)
		if err == nil || !strings.Contains(err.Error(), c.want) || len(got) != 0 {
			t.Errorf("%s: %v, %v", name, got, err)
		}
		// Errors are logged and shown on the admin page.
		if err != nil && strings.Contains(strings.ToLower(err.Error()), "secret") {
			t.Errorf("%s: the error names a key: %v", name, err)
		}
	}
}
