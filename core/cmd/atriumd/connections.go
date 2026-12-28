package main

import (
	"net/http"
	"time"
)

const (
	quietFor  = 20 * time.Second // how long a connection says nothing before it is asked whether it still works
	answersIn = 10 * time.Second // how long it gets to answer
)

// dropDead makes a transport close connections that no longer work. When the network changes under
// the app, such as a VPN that goes off, the old connection gives no error. All requests to a server
// share one HTTP/2 connection, so without this every new request goes into it too and times out, until
// the system gives up on it after many minutes.
func dropDead(t *http.Transport, quiet, answer time.Duration) {
	if t.HTTP2 == nil {
		t.HTTP2 = &http.HTTP2Config{}
	}
	t.HTTP2.SendPingTimeout, t.HTTP2.PingTimeout = quiet, answer
}
