// Package script joins the parts of a page's script. The site's app.js and the admin page's
// admin.js are kept in a file per topic; browsers get them as one file, so there is one request,
// and one file for the service worker to save.
package script

import (
	"bytes"
	"fmt"
	"io/fs"
	"path"
)

// Join returns the files dir/<part>.js one after the other, in the order of parts. All share one
// scope: functions can be used everywhere, but what runs right away, when the page loads, can
// only use the constants and variables of its own part and those before it.
//
// It panics when a part is missing, or a file in dir isn't listed. The files are embedded in the
// program, so this shows in every test and at the first start, never later.
func Join(files fs.FS, dir string, parts []string) []byte {
	found, _ := fs.Glob(files, path.Join(dir, "*"))
	if len(found) != len(parts) {
		panic(fmt.Sprintf("script: %s has %d files, but %d are listed", dir, len(found), len(parts)))
	}
	var out bytes.Buffer
	for _, part := range parts {
		data, err := fs.ReadFile(files, path.Join(dir, part+".js"))
		if err != nil {
			panic("script: " + err.Error())
		}
		if out.Len() > 0 {
			out.WriteByte('\n')
		}
		out.Write(data)
	}
	return out.Bytes()
}
