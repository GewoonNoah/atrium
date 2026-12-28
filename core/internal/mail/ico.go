package mail

import (
	"bytes"
	"encoding/binary"
	"image"
	rgb "image/color"
	"image/png"
)

const (
	icoHead  = 6
	icoEntry = 16
	dibHead  = 40
	icoMost  = 32 // how many pictures are looked at: a file can name thousands, all in the same place
)

// icoPicture gives the largest picture in a Windows icon (favicon.ico) as a PNG, or nil when it has
// none that can be read. Nearly every site has such an icon, and many have no other one.
func icoPicture(data []byte) []byte {
	if len(data) < icoHead || !bytes.Equal(data[:4], []byte{0, 0, 1, 0}) {
		return nil
	}
	var best []byte
	largest := 0
	for i := range min(icoMost, int(binary.LittleEndian.Uint16(data[4:]))) {
		at := icoHead + i*icoEntry
		if at+icoEntry > len(data) {
			break
		}
		size, from := uint64(binary.LittleEndian.Uint32(data[at+8:])), uint64(binary.LittleEndian.Uint32(data[at+12:]))
		if from+size > uint64(len(data)) {
			continue
		}
		one := data[from : from+size]
		if !bytes.HasPrefix(one, []byte("\x89PNG")) {
			one = dibPicture(one)
		}
		if w, h := pictureSize(one); min(w, h) > largest {
			best, largest = one, min(w, h)
		}
	}
	return best
}

// dibPicture reads the older kind of picture in an icon: rows of BGR or BGRA from the bottom up, and
// then one bit for each pixel that says where it is see-through.
func dibPicture(data []byte) []byte {
	if len(data) < dibHead {
		return nil
	}
	head := uint64(binary.LittleEndian.Uint32(data))
	w, h := int(int32(binary.LittleEndian.Uint32(data[4:]))), int(int32(binary.LittleEndian.Uint32(data[8:])))/2
	bits, packed := int(binary.LittleEndian.Uint16(data[14:])), binary.LittleEndian.Uint32(data[16:])
	if head < dibHead || head > uint64(len(data)) || w < 1 || h < 1 || w > 256 || h > 256 || bits != 24 && bits != 32 || packed != 0 {
		return nil
	}
	rows := data[head:]
	line, maskLine := (w*bits+31)/32*4, (w+31)/32*4
	if len(rows) < line*h {
		return nil
	}
	mask := rows[line*h:]
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	seen := false
	for y := range h {
		for x := range w {
			p := rows[(h-1-y)*line+x*bits/8:]
			c := rgb.NRGBA{R: p[2], G: p[1], B: p[0], A: 255}
			if bits == 32 {
				c.A = p[3]
				seen = seen || c.A > 0
			}
			img.SetNRGBA(x, y, c)
		}
	}
	// Without any alpha the bits decide.
	if !seen && len(mask) >= maskLine*h {
		for y := range h {
			for x := range w {
				c := img.NRGBAAt(x, y)
				c.A = 255
				if mask[(h-1-y)*maskLine+x/8]&(0x80>>(x%8)) != 0 {
					c.A = 0
				}
				img.SetNRGBA(x, y, c)
			}
		}
	}
	var out bytes.Buffer
	if png.Encode(&out, img) != nil {
		return nil
	}
	return out.Bytes()
}
