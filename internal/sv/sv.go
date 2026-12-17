// Package sv reads what a portion weighs from the menus of SV Group, which runs most of ETH's
// canteens. ETH's own API has nutrition values per 100 g only.
//
// SV's website (sv-gastronomie.ch) is an app without menus in its HTML. It signs every visitor
// in as the same guest and reads the menus from a Firestore database, so this package does the
// same:
//
//  1. It reads the website's two access keys from its scripts, once, and again if a sign-in
//     fails: SV may change them any time.
//  2. With them it gets a guest token, and exchanges that for a session of an hour.
//  3. It reads the menus of all canteens and weeks asked for in one request.
//
// None of this is documented, and it may stop working whenever SV changes its website.
package sv

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The addresses the website uses. Requests go only to these, whatever its scripts say.
const (
	siteURL   = "https://sv-gastronomie.ch/"
	guestURL  = "https://apps-live-eu.qnips.com/cons/api/FirebaseInfo"
	signInURL = "https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken"
	storeURL  = "https://firestore.googleapis.com/v1/"
	documents = "projects/qnips-sv-group-ch/databases/(default)/documents"
	brand     = "svgroupch"
)

// Limits on what SV may send: its website has about 50 scripts of 4 MB together, and three
// weeks of menus are 5 MB.
const (
	maxScripts  = 100
	maxResponse = 20 << 20 // 20 MB
)

// Client reads SV's menus. It must not be used by several goroutines at once.
type Client struct {
	http *http.Client
	keys *keys // nil until read
}

// keys are what the website identifies itself with.
type keys struct{ guest, firebase string }

// New returns a client for SV's website. It follows no redirects, so a redirect can't make the
// server call other addresses.
func New(httpClient *http.Client) *Client {
	client := *httpClient
	client.CheckRedirect = func(req *http.Request, _ []*http.Request) error {
		return fmt.Errorf("redirect to %s refused", req.URL.Host)
	}
	return &Client{http: &client}
}

// Week is one menu of a canteen (SV has one for lunch and one for dinner) in the week of a date.
type Week struct {
	Store, Menu int // SV's ids
	Date        time.Time
}

func (w Week) document() string {
	year, week := w.Date.ISOWeek()
	return fmt.Sprintf("%s/Release/de-CH/Menus/%d/Years/%d/Weeks/%d", documents, w.Menu, year, week)
}

// Dish is a dish on one of SV's menus, with its German name.
type Dish struct {
	Line, Name string
	Grams      float64 // the portion's weight, 0 if unknown (buffets, for example)
	Energy     float64 // kcal per 100 g, 0 if unknown
}

// Dishes returns the dishes of the given weeks, as menu id -> date ("YYYY-MM-DD") -> dishes.
// Weeks without a menu are left out. With an error, it returns the menus that could be read.
func (c *Client) Dishes(ctx context.Context, weeks []Week) (map[int]map[string][]Dish, error) {
	if len(weeks) == 0 {
		return nil, nil
	}
	session, err := c.signIn(ctx)
	if err != nil {
		return nil, fmt.Errorf("sv: %w", err)
	}
	asked := map[string]Week{}
	var names []string
	for _, w := range weeks {
		name := w.document()
		if _, ok := asked[name]; !ok {
			asked[name] = w
			names = append(names, name)
		}
	}
	var answer []struct {
		Found struct {
			Name   string   `json:"name"`
			Fields weekMenu `json:"fields"`
		} `json:"found"`
	}
	err = c.call(ctx, storeURL+documents+":batchGet", http.Header{"Authorization": {"Bearer " + session}}, map[string]any{
		"documents": names, "mask": map[string]any{"fieldPaths": []string{"StoreId", "Days"}},
	}, &answer)
	if err != nil {
		return nil, fmt.Errorf("sv: menus: %w", err)
	}
	out := map[int]map[string][]Dish{}
	var problems []error
	for _, a := range answer {
		w, ok := asked[a.Found.Name]
		if !ok {
			continue // no menu for this week
		}
		if store := int(a.Found.Fields.StoreID.value()); store != w.Store {
			problems = append(problems, fmt.Errorf("sv: menu %d belongs to store %d, not %d", w.Menu, store, w.Store))
			continue
		}
		if out[w.Menu] == nil {
			out[w.Menu] = map[string][]Dish{}
		}
		maps.Copy(out[w.Menu], a.Found.Fields.dishes())
	}
	return out, errors.Join(problems...)
}

// signIn returns a session as a guest. If the keys known from before don't work, it reads them
// from the website again.
func (c *Client) signIn(ctx context.Context) (string, error) {
	if c.keys != nil {
		if session, err := c.guestSession(ctx); err == nil || ctx.Err() != nil {
			return session, err
		}
	}
	k, err := c.readKeys(ctx)
	if err != nil {
		return "", err
	}
	c.keys = k
	return c.guestSession(ctx)
}

func (c *Client) guestSession(ctx context.Context) (string, error) {
	var guest struct{ CustomToken string }
	err := c.call(ctx, guestURL, http.Header{
		"Authorization": {c.keys.guest}, "App-Brand": {brand}, "Response-Version": {"v3"}, "Accept-Language": {"de-CH"},
	}, nil, &guest)
	if err != nil {
		return "", fmt.Errorf("guest token: %w", err)
	}
	var session struct {
		IDToken string `json:"idToken"`
	}
	// The key goes in a header: errors, which are logged, name the address.
	err = c.call(ctx, signInURL, http.Header{"X-Goog-Api-Key": {c.keys.firebase}},
		map[string]any{"token": guest.CustomToken, "returnSecureToken": true}, &session)
	if err != nil {
		return "", fmt.Errorf("guest sign-in: %w", err)
	}
	if session.IDToken == "" {
		return "", errors.New("guest sign-in: no session")
	}
	return session.IDToken, nil
}

var (
	scriptTag    = regexp.MustCompile(`<script[^>]* src="([\w.-]+\.js)"`)
	scriptImport = regexp.MustCompile(`(?:from|import)\s*["']\./([\w.-]+\.js)["']`)
	guestKey     = regexp.MustCompile("\\bauthHeader\\s*:\\s*[\"'`]([\\w .=+/-]+)[\"'`]")
	firebaseKey  = regexp.MustCompile("\\bapiKey\\s*:\\s*[\"'`](AIza[\\w-]+)[\"'`]")
)

// readKeys looks for the keys in the website's scripts: those its page names, then the ones
// these import, until both are found.
func (c *Client) readKeys(ctx context.Context) (*keys, error) {
	page, err := c.get(ctx, siteURL)
	if err != nil {
		return nil, fmt.Errorf("website: %w", err)
	}
	var queue []string
	seen := map[string]bool{}
	add := func(found [][][]byte) {
		for _, m := range found {
			if name := string(m[1]); !seen[name] && len(seen) < maxScripts {
				seen[name] = true
				queue = append(queue, name)
			}
		}
	}
	add(scriptTag.FindAllSubmatch(page, -1))
	k := &keys{}
	for len(queue) > 0 {
		script, err := c.get(ctx, siteURL+queue[0])
		if err != nil {
			return nil, fmt.Errorf("website: %w", err)
		}
		queue = queue[1:]
		if m := guestKey.FindSubmatch(script); m != nil && k.guest == "" {
			k.guest = string(m[1])
		}
		if m := firebaseKey.FindSubmatch(script); m != nil && k.firebase == "" {
			k.firebase = string(m[1])
		}
		if k.guest != "" && k.firebase != "" {
			return k, nil
		}
		add(scriptImport.FindAllSubmatch(script, -1))
	}
	return nil, fmt.Errorf("website: access keys not found in its %d scripts", len(seen))
}

func (c *Client) get(ctx context.Context, url string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	return c.do(req)
}

// call sends body as JSON, or a GET request if it is nil, and decodes the answer.
func (c *Client) call(ctx context.Context, url string, header http.Header, body map[string]any, into any) error {
	method, reader := http.MethodGet, io.Reader(nil)
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		method, reader = http.MethodPost, bytes.NewReader(raw)
		header.Set("Content-Type", "application/json")
	}
	req, err := http.NewRequestWithContext(ctx, method, url, reader)
	if err != nil {
		return err
	}
	header.Set("Accept", "application/json")
	req.Header = header
	raw, err := c.do(req)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, into)
}

func (c *Client) do(req *http.Request) ([]byte, error) {
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s %s: %s", req.Method, req.URL, resp.Status)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if err != nil {
		return nil, fmt.Errorf("%s %s: %w", req.Method, req.URL, err)
	}
	if len(raw) > maxResponse {
		return nil, fmt.Errorf("%s %s: response larger than %d bytes", req.Method, req.URL, maxResponse)
	}
	return raw, nil
}

// ---- Firestore's answer (only the fields we use): every value is wrapped in its type ----

type weekMenu struct {
	StoreID number `json:"StoreId"`
	Days    list[struct {
		Date struct {
			Value string `json:"timestampValue"` // midnight UTC of the day
		}
		Categories list[struct {
			Name     text
			Products list[struct {
				Name           text
				WeightInGrams  number
				NutritionFacts object[struct{ KCalPer100 number }]
			}]
		}]
	}]
}

type object[T any] struct {
	Map struct {
		Fields T `json:"fields"`
	} `json:"mapValue"`
}

type list[T any] struct {
	Array struct {
		Values []object[T] `json:"values"`
	} `json:"arrayValue"`
}

type text struct {
	Value string `json:"stringValue"`
}

// number is a whole number (sent as a string) or a decimal.
type number struct {
	Integer json.RawMessage `json:"integerValue"`
	Double  json.RawMessage `json:"doubleValue"`
}

// value is the number if it is above 0, else 0.
func (n number) value() float64 {
	raw := n.Double
	if raw == nil {
		raw = n.Integer
	}
	v, err := strconv.ParseFloat(strings.Trim(string(raw), `"`), 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
		return 0
	}
	return v
}

// dishes lists the week's dishes by date.
func (w weekMenu) dishes() map[string][]Dish {
	out := map[string][]Dish{}
	for _, d := range w.Days.Array.Values {
		date, _, _ := strings.Cut(d.Map.Fields.Date.Value, "T")
		for _, c := range d.Map.Fields.Categories.Array.Values {
			for _, p := range c.Map.Fields.Products.Array.Values {
				f := p.Map.Fields
				out[date] = append(out[date], Dish{
					Line: c.Map.Fields.Name.Value, Name: f.Name.Value,
					Grams: f.WeightInGrams.value(), Energy: f.NutritionFacts.Map.Fields.KCalPer100.value(),
				})
			}
		}
	}
	return out
}
