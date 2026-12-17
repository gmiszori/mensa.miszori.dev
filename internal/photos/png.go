package photos

import (
	"bytes"
	"encoding/binary"
)

// This file repairs PNG photos that Go would refuse.

// pngSignature starts every PNG file.
const pngSignature = "\x89PNG\r\n\x1a\n"

// pngChunks are the parts of a PNG that Go's decoder reads. It skips all others (metadata such
// as EXIF, colour profiles and text) but still refuses the whole image when one of them has a
// wrong checksum, which browsers ignore: FOOD2050 has sent photos whose EXIF chunk was broken.
var pngChunks = map[string]bool{"IHDR": true, "PLTE": true, "tRNS": true, "IDAT": true, "IEND": true}

// stripPNG returns a PNG with only the chunks in pngChunks, so broken metadata can't spoil a
// photo. Anything else, and a PNG whose chunks don't add up, is returned as it is, for the
// decoder to judge.
func stripPNG(raw []byte) []byte {
	if !bytes.HasPrefix(raw, []byte(pngSignature)) {
		return raw
	}
	out := append(make([]byte, 0, len(raw)), pngSignature...)
	rest := raw[len(pngSignature):]
	for len(rest) >= 12 { // length, type and checksum take 12 bytes
		n := binary.BigEndian.Uint32(rest)
		if uint64(n) > uint64(len(rest)-12) {
			break
		}
		chunk, kind := rest[:12+n], string(rest[4:8])
		if pngChunks[kind] {
			out = append(out, chunk...)
		}
		if kind == "IEND" {
			return out
		}
		rest = rest[12+n:]
	}
	return raw
}
