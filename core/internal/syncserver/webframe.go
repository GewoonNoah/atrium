package syncserver

import (
	"net/http"
	"strings"

	"github.com/IAMichan/atrium/core/internal/fitframe"
)

// A mail or a document is somebody else's HTML. The app shows it in a frame with this empty page,
// which has a policy of its own: nothing of that HTML runs, and it cannot reach the page around it, this
// server or the keys. The page around it hands over the HTML, because this server never sees it, and
// hears how high it is.

const frameScript = fitframe.Watch + `addEventListener('message',e=>{if(e.source===parent&&typeof e.data?.html==='string'){document.documentElement.innerHTML=e.data.html;fit()}})`

const framePage = `<!doctype html><html><head><meta charset="utf-8"><title>Atrium</title><script>` + frameScript + `</script></head><body></body></html>`

func framePolicy(pictures bool) string {
	from := "data:"
	if pictures { // the person asked for the pictures that are on the internet
		from += " https: http:"
	}
	return "default-src 'none'; script-src " + fitframe.Source(frameScript) + "; img-src " + from +
		"; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'" +
		"; sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox"
}

func serveFrame(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-cache")
	h.Set("Content-Security-Policy", framePolicy(r.URL.Query().Get("images") == "1"))
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	page := framePage
	if r.URL.Query().Get("dark") == "1" { // no white page until the mail is there
		page = strings.Replace(page, "<title>", `<meta name="color-scheme" content="dark"><title>`, 1)
	}
	_, _ = w.Write([]byte(page))
}
