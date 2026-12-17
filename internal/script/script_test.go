package script

import (
	"testing"
	"testing/fstest"
)

func TestJoin(t *testing.T) {
	files := fstest.MapFS{
		"app/b.js":    {Data: []byte("const b = 1;\n")},
		"app/a.js":    {Data: []byte("use(b);\n")},
		"other/c.css": {Data: []byte("c {}\n")},
	}
	if got := string(Join(files, "app", []string{"b", "a"})); got != "const b = 1;\n\nuse(b);\n" {
		t.Errorf("joined %q", got)
	}
	for name, parts := range map[string][]string{
		"a part not listed": {"a"},
		"a missing part":    {"a", "c"},
		"listed twice":      {"a", "b", "a"},
	} {
		func() {
			defer func() {
				if recover() == nil {
					t.Errorf("%s: no panic", name)
				}
			}()
			Join(files, "app", parts)
		}()
	}
}
