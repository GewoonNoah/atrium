package syncserver

import (
	"crypto/rand"
	"net/http"
	"sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// A push message has no room for a photo. The computer leaves it here for the browser that gets the
// notification, sealed with a key that only goes in that message. They stay in memory for as long as a
// push service holds a message, are never written to the disk, and make place for newer ones: a
// notification without its photo still says what came.
const (
	pictureFor   = 12 * time.Hour
	picturesUser = 4 << 20
	picturesMost = 500 // of one account
	picturesAll  = 32 << 20
)

type picture struct {
	id, user string
	data     []byte
	at       time.Time
}

type pictures struct {
	mu   sync.Mutex
	list []picture // oldest first
}

func (p *pictures) put(user string, data []byte, now time.Time) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	id := rand.Text()
	p.list = append(p.list, picture{id, user, data, now})
	// From the newest back, so that what does not fit any more is the oldest.
	mine, count, all, first := 0, 0, 0, len(p.list)
	keep := make([]picture, len(p.list))
	for i := len(p.list) - 1; i >= 0; i-- {
		x := p.list[i]
		if now.Sub(x.at) >= pictureFor || all+len(x.data) > picturesAll || x.user == user && (mine+len(x.data) > picturesUser || count == picturesMost) {
			continue
		}
		all += len(x.data)
		if x.user == user {
			mine += len(x.data)
			count++
		}
		first--
		keep[first] = x
	}
	p.list = keep[first:]
	return id
}

func (p *pictures) get(id string, now time.Time) []byte {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, x := range p.list {
		if x.id == id && now.Sub(x.at) < pictureFor {
			return x.data
		}
	}
	return nil
}

func (p *pictures) sweep(now time.Time) {
	p.mu.Lock()
	defer p.mu.Unlock()
	var keep []picture
	for _, x := range p.list {
		if now.Sub(x.at) < pictureFor {
			keep = append(keep, x)
		}
	}
	p.list = keep
}

func (s *Server) putPicture(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.Picture
	// In JSON it takes a third more.
	if err := decode(w, r, proto.MaxPicture*4/3+100, &in); err != nil {
		return nil, err
	}
	if len(in.Data) == 0 || len(in.Data) > proto.MaxPicture {
		return nil, bad("Invalid request")
	}
	return proto.PictureID{ID: s.pictures.put(u.ID, in.Data, s.now())}, nil
}

// getPicture needs no sign-in: a service worker has none. The name cannot be guessed, and what it gives
// cannot be read without the key.
func (s *Server) getPicture(_ http.ResponseWriter, r *http.Request) (any, error) {
	data := s.pictures.get(r.PathValue("id"), s.now())
	if data == nil {
		return nil, notFound()
	}
	return proto.Picture{Data: data}, nil
}
