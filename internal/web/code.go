package web

import (
	"bytes"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"
)

// code is the site's JavaScript and CSS as browsers get it, by path under static: the files
// without their comments, which are a good third of the download.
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
