package push

import (
	"slices"
	"time"
)

const (
	// shownFor is how long it counts that a page showed something: longer than settle, for a burst.
	shownFor = time.Minute
	// maxShown is how much of that is remembered.
	maxShown = 1000
)

// shown is a message, mail or call that the page of a browser showed itself.
type shown struct {
	endpoint, id string
	at           time.Time
}

// Shown hears that somebody was looking at Atrium in a browser when these came in. The page showed
// them, so that browser gets no notification of them as well.
func (s *Service) Shown(endpoint string, ids []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.shown = slices.DeleteFunc(s.shown, func(o shown) bool { return time.Since(o.at) > shownFor })
	for _, id := range ids {
		s.shown = append(s.shown, shown{endpoint, id, time.Now()})
	}
	s.shown = slices.Clone(s.shown[max(0, len(s.shown)-maxShown):])
}

// notShown leaves out the browsers that showed all of these already.
func (s *Service) notShown(list []Device, ids ...string) []Device {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.DeleteFunc(list, func(d Device) bool {
		return !slices.ContainsFunc(ids, func(id string) bool {
			return !slices.ContainsFunc(s.shown, func(o shown) bool {
				return o.endpoint == d.Endpoint && o.id == id && time.Since(o.at) <= shownFor
			})
		})
	})
}
