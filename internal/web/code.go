package web

import (
	"bytes"
	"io/fs"
	"mensaplan/internal/script"
	"net/http"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// appParts are the parts of app.js, the files in app/, in the order they are joined (see
// script.Join). base comes first, as all others use it, and start near the end: it sets the page
// up, which needs everything before it.
var appParts = []string{
	"base",       // the page's elements, and the visitor's settings in this browser
	"texts",      // the texts in both languages, and in the modes
	"filter",     // search, diet, allergens, campuses, meal: what shows
	"status",     // open and closed labels, today's date
	"motion",     // cards and dishes glide to their new places; the columns
	"distance",   // nearest canteens first
	"dish",       // opening and closing a dish
	"nutrition",  // an opened dish's nutrition values
	"picker",     // the day and meal picker
	"days",       // in it, the days nothing matches the filters on
	"switching",  // another day, in place
	"topbar",     // the bar that scrolls away and back
	"favourites", // starred canteens and dishes
	"settings",   // the settings sheet, and the prices shown
	"budget",     // the budget, which puts dearer dishes last
	"selects",    // dropdowns where buttons don't fit
	"modes",      // the Informatiker mode
	"rain",       // its Konami code
	"saved",      // saved pages, offline, and newer menus for the page shown
	"connection", // online or offline
	"install",    // adding the site to the home screen
	"start",      // sets the page up
	"stats",      // the anonymous usage report
}

// code is the site's JavaScript and CSS as browsers get it, by path under static: app.js joined
// from its parts, and all without their comments, which are a good third of the download.
var code = sync.OnceValue(func() map[string][]byte {
	static, _ := fs.Sub(files, "static")
	out := map[string][]byte{}
	for _, pattern := range []string{"*.js", "*.css"} {
		names, _ := fs.Glob(static, pattern)
		for _, name := range names {
			data, _ := fs.ReadFile(static, name)
			out[name] = withoutComments(name, data)
		}
	}
	// In a function, so nothing of it is global.
	app := slices.Concat([]byte("(() => {\n'use strict';\n\n"), script.Join(files, "app", appParts), []byte("})();\n"))
	out["app.js"] = withoutComments("app.js", app)
	return out
})

var (
	// A line of JavaScript with nothing but a comment. A comment after code, or within /* */,
	// stays: telling it from a string or a regular expression would take a parser. For the same
	// reason, no line of a string over several lines (`...`) may start with //.
	jsComment = regexp.MustCompile(`(?m)^[ \t]*//.*\n`)
	// A CSS comment, with the rest of its line if nothing else is on it. No string in the CSS
	// may contain /*.
	cssComment = regexp.MustCompile(`(?s)/\*.*?\*/(?:[ \t]*\n)?`)
)

// withoutComments removes the comments from a JavaScript or CSS file.
func withoutComments(name string, data []byte) []byte {
	if path.Ext(name) == ".css" {
		return cssComment.ReplaceAll(data, nil)
	}
	return jsComment.ReplaceAll(data, nil)
}

// serveStatic serves the files of static, the JavaScript and CSS without their comments.
func serveStatic(static fs.FS) http.Handler {
	others := http.FileServerFS(static)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if name := strings.TrimPrefix(r.URL.Path, "/"); code()[name] != nil {
			serveCode(w, r, name)
			return
		}
		others.ServeHTTP(w, r)
	})
}

func serveCode(w http.ResponseWriter, r *http.Request, name string) {
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(code()[name]))
}
