package proto

// Reading along in a browser: the sync server connects a browser to a computer of the same
// account and passes sealed messages on. See docs/web.md.

// RelayLabelHeader carries the sealed name of a computer that takes browsers.
const RelayLabelHeader = "X-Atrium-Label"

// RelayLabelID is the record id the name is sealed under.
const RelayLabelID = "relay-label"

// RelayMaxMessage is the largest message that is passed on, sealed.
const RelayMaxMessage = 80 << 10

// RelayHost is a computer that a browser can connect to now.
type RelayHost struct {
	ID    string `json:"id"`    // the device id
	Label []byte `json:"label"` // its name, sealed with the data key
	Since int64  `json:"since"`
}

// RelayTicketRequest asks for a ticket: a WebSocket of a browser cannot carry a token.
type RelayTicketRequest struct {
	Host string `json:"host"`
}

type RelayTicketResponse struct {
	Ticket string `json:"ticket"`
}

// RelayJoin is the first message, as text, of a browser that connects without a ticket. It can
// send what it has for the computer right behind it, so nothing waits for an answer in between.
type RelayJoin struct {
	Token string `json:"token"`
	Host  string `json:"host"`
}

// RelayRefused plus the HTTP status is the code that closes the WebSocket of such a browser. The
// reason is the code of the error.
const RelayRefused = 4000

// RelayNotice tells a computer that a browser waits for it, or that it can open a connection for
// the next one already.
type RelayNotice struct {
	Open  string `json:"open,omitempty"`  // the id to answer on
	Spare bool   `json:"spare,omitempty"` // connect to /v1/relay/spare
}
