package bridges

import (
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

// canSend says whether the user may send an event of this type in a room, by its
// power levels. A room without power levels allows everything.
func canSend(p *event.PowerLevelsEventContent, user id.UserID, typ event.Type) bool {
	if p == nil {
		return true
	}
	need, ok := p.Events[typ.Type]
	if !ok {
		need = p.EventsDefault
	}
	return p.GetUserLevel(user) >= need
}

// mayChange says whether the user may change something of a room, such as its description. Without a
// level of its own nobody said that it is closed, and the network has the last word.
func mayChange(p *event.PowerLevelsEventContent, user id.UserID, typ event.Type) bool {
	if p == nil {
		return true
	}
	need, ok := p.Events[typ.Type]
	return !ok || p.GetUserLevel(user) >= need
}
