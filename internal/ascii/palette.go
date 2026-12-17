package ascii

import (
	"image"
	"image/color"
)

// The drawings look the same with 256 colours, and as a PNG with a palette, which has one byte per
// pixel instead of three, they are a fifth of the size and written faster.

const (
	maxColors = 256
	// Colours are told apart by the upper colorBits bits of each channel, so similar ones are
	// counted as one.
	colorBits  = 6
	colorSpace = 1 << (3 * colorBits)
)

// tally is the pixels whose colours have the same upper bits: how many, and their channels'
// sums.
type tally struct {
	n   uint32
	sum [3]uint32
}

// box is a group of similar colours, which becomes one colour of the palette.
type box struct {
	keys    []int32 // of the colours in it
	channel int     // the one its colours differ most in
	lo, hi  int32   // that channel's lowest and highest value
}

// paletted draws img, which has no transparent parts, with the palette that suits it best. It
// is found by median cut: starting with all colours in one box, the box whose colours differ
// most is split in the middle until there are maxColors.
func paletted(img *image.RGBA) *image.Paletted {
	tallies := make([]tally, colorSpace)
	var all []int32
	for i := 0; i < len(img.Pix); i += 4 {
		p := img.Pix[i : i+3 : i+3]
		k := colorKey(p)
		t := &tallies[k]
		if t.n == 0 {
			all = append(all, k)
		}
		t.n++
		t.sum[0] += uint32(p[0])
		t.sum[1] += uint32(p[1])
		t.sum[2] += uint32(p[2])
	}

	boxes := append(make([]box, 0, maxColors), newBox(all))
	for len(boxes) < maxColors {
		widest := 0
		for i, b := range boxes {
			if b.hi-b.lo > boxes[widest].hi-boxes[widest].lo {
				widest = i
			}
		}
		b := boxes[widest]
		if b.lo == b.hi {
			break // each box has one colour left
		}
		middle, at := (b.lo+b.hi)/2, 0
		for i, k := range b.keys {
			if channelOf(k, b.channel) <= middle {
				b.keys[at], b.keys[i] = k, b.keys[at]
				at++
			}
		}
		boxes[widest] = newBox(b.keys[:at])
		boxes = append(boxes, newBox(b.keys[at:]))
	}

	colors := make(color.Palette, len(boxes))
	index := make([]uint8, colorSpace)
	for i, b := range boxes {
		var t tally
		for _, k := range b.keys {
			index[k] = uint8(i)
			t.n += tallies[k].n
			for c := range t.sum {
				t.sum[c] += tallies[k].sum[c]
			}
		}
		n := max(t.n, 1) // 0 for a picture without pixels
		colors[i] = color.RGBA{uint8(t.sum[0] / n), uint8(t.sum[1] / n), uint8(t.sum[2] / n), 255}
	}
	out := image.NewPaletted(img.Rect, colors)
	for i := range out.Pix {
		out.Pix[i] = index[colorKey(img.Pix[4*i:4*i+3:4*i+3])]
	}
	return out
}

// newBox puts colours in a box.
func newBox(keys []int32) box {
	b := box{keys: keys}
	for c := range 3 {
		lo, hi := int32(1<<colorBits), int32(0)
		for _, k := range keys {
			v := channelOf(k, c)
			lo, hi = min(lo, v), max(hi, v)
		}
		if hi-lo > b.hi-b.lo {
			b.channel, b.lo, b.hi = c, lo, hi
		}
	}
	return b
}

// colorKey is the upper bits of a colour's channels, next to each other.
func colorKey(p []uint8) int32 {
	const drop = 8 - colorBits
	return int32(p[0]>>drop)<<(2*colorBits) | int32(p[1]>>drop)<<colorBits | int32(p[2]>>drop)
}

// channelOf is one channel of a key: 0 is red, 1 green, 2 blue.
func channelOf(key int32, channel int) int32 {
	return key >> ((2 - channel) * colorBits) & (1<<colorBits - 1)
}
