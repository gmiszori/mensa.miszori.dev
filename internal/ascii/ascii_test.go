package ascii

import (
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"mensaplan/internal/photos"
)

func TestDraw(t *testing.T) {
	dir := t.TempDir()
	// A photo as the photo handler saves them, red on the left and green on the right.
	photo := func(name string, w, h int) string {
		img := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := range h {
			for x := range w {
				c := color.RGBA{200, 40, 30, 255}
				if x >= w/2 {
					c = color.RGBA{40, 180, 50, 255}
				}
				img.Set(x, y, c)
			}
		}
		path := filepath.Join(dir, name)
		f, err := os.Create(path)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := jpeg.Encode(f, img, nil); err != nil {
			t.Fatal(err)
		}
		return path
	}
	for _, c := range []struct {
		name  string
		src   string
		large bool
		w, h  int
	}{
		{"thumbnail", photo("thumb.jpg", photos.Size, photos.Size), false, photos.Size, photos.Size},
		{"large", photo("large.jpg", photos.LargeWidth, photos.LargeWidth*2/3), true, photos.LargeWidth, 545},
		{"large, small photo", photo("small.jpg", 480, 270), true, 480, 0},
	} {
		dst := filepath.Join(dir, c.name+".png")
		if err := Draw(c.src, dst, c.large); err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		f, err := os.Open(dst)
		if err != nil {
			t.Fatal(err)
		}
		art, err := png.Decode(f)
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
		b := art.Bounds()
		if b.Dx() != c.w || c.h != 0 && (b.Dy() < c.h-20 || b.Dy() > c.h+20) {
			t.Errorf("%s: drawn %dx%d, want %d wide (and about %d high)", c.name, b.Dx(), b.Dy(), c.w, c.h)
		}
		// The characters keep the photo's colours: reds on the left, greens on the right.
		var red, green int
		for y := b.Min.Y; y < b.Max.Y; y++ {
			for x := b.Min.X; x < b.Max.X; x++ {
				r, g, bl, _ := art.At(x, y).RGBA()
				switch {
				case r>>8 > 120 && r > 2*g && r > 2*bl && x < b.Dx()/2:
					red++
				case g>>8 > 120 && g > 2*r && g > 2*bl && x >= b.Dx()/2:
					green++
				}
			}
		}
		if red == 0 || green == 0 {
			t.Errorf("%s: %d red and %d green pixels, want both", c.name, red, green)
		}
	}
}

// The palette keeps each pixel close to its colour, also a rare one far from all others, and a
// picture with few colours keeps them exactly.
func TestPaletted(t *testing.T) {
	smooth := image.NewRGBA(image.Rect(0, 0, 200, 100))
	for y := range 100 {
		for x := range 200 {
			smooth.SetRGBA(x, y, color.RGBA{uint8(x), uint8(x / 2), uint8(2 * y), 255})
		}
	}
	smooth.SetRGBA(7, 7, color.RGBA{0, 255, 0, 255})
	few := image.NewRGBA(image.Rect(0, 0, 30, 10))
	for i := range 300 {
		few.SetRGBA(i%30, i/30, []color.RGBA{background, {200, 40, 30, 255}, {255, 255, 255, 255}}[i%3])
	}
	for _, c := range []struct {
		name string
		img  *image.RGBA
		most int // how far a channel may be off
	}{{"smooth", smooth, 24}, {"few colours", few, 0}, {"one pixel", image.NewRGBA(image.Rect(0, 0, 1, 1)), 0}, {"no pixels", image.NewRGBA(image.Rectangle{}), 0}} {
		out := paletted(c.img)
		if out.Rect != c.img.Rect || len(out.Palette) > maxColors {
			t.Errorf("%s: %v with %d colours", c.name, out.Rect, len(out.Palette))
		}
		off := 0
		for y := range c.img.Rect.Dy() {
			for x := range c.img.Rect.Dx() {
				want, got := c.img.RGBAAt(x, y), out.At(x, y).(color.RGBA)
				for _, d := range []int{int(want.R) - int(got.R), int(want.G) - int(got.G), int(want.B) - int(got.B)} {
					off = max(off, d, -d)
				}
			}
		}
		if off > c.most {
			t.Errorf("%s: a channel is off by %d, want at most %d", c.name, off, c.most)
		}
	}
}
