package places

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestFind(t *testing.T) {
	t.Parallel()
	var asked *http.Request
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = r
		_, _ = w.Write([]byte(`{"features":[
			{"properties":{"name":"De Bijenkorf","street":"Dam","housenumber":"1","postcode":"1012 JS","city":"Amsterdam","country":"Nederland"},"geometry":{"coordinates":[4.893942,52.3733488]}},
			{"properties":{"street":"Dam","housenumber":"1","city":"Zaandam","country":"Nederland"},"geometry":{"coordinates":[4.82,52.43]}},
			{"properties":{"street":"Dam","housenumber":"1","city":"Zaandam","country":"Nederland"},"geometry":{"coordinates":[4.821,52.431]}},
			{"properties":{"name":"Amsterdam","city":"Amsterdam","country":"Nederland"},"geometry":{"coordinates":[4.9,52.37]}},
			{"properties":{"housenumber":"5"},"geometry":{"coordinates":[4,52]}},
			{"properties":{"name":"Nowhere"},"geometry":{"coordinates":[4,152]}},
			{"properties":{"name":"Without a place"},"geometry":{"coordinates":[]}}]}`))
	}))
	defer ts.Close()
	got, err := Finder{Client: ts.Client(), Address: ts.URL}.Find(t.Context(), "Dam 1 & more", "nl")
	want := []Place{
		{"De Bijenkorf", "Dam 1, 1012 JS Amsterdam, Nederland", 52.3733488, 4.893942},
		{"Dam 1", "Zaandam, Nederland", 52.43, 4.82},
		{"Amsterdam", "Nederland", 52.37, 4.9},
	}
	if err != nil || !slices.Equal(got, want) {
		t.Errorf("found %+v, %v", got, err)
	}
	if q := asked.URL.Query(); q.Get("q") != "Dam 1 & more" || q.Has("lang") || asked.UserAgent() != "Atrium" {
		t.Errorf("asked %s as %s", asked.URL, asked.UserAgent())
	}
	if _, err = (Finder{Client: ts.Client(), Address: ts.URL}).Find(t.Context(), "Dam", "de"); err != nil || asked.URL.Query().Get("lang") != "de" {
		t.Errorf("asked %s, %v", asked.URL, err)
	}
}

func TestErrorsDoNotTellTheSearch(t *testing.T) {
	t.Parallel()
	ts := httptest.NewServer(http.NotFoundHandler())
	f := Finder{Client: ts.Client(), Address: ts.URL}
	if _, err := f.Find(t.Context(), "secret street", ""); err == nil || strings.Contains(err.Error(), "secret") {
		t.Errorf("refused: %v", err)
	}
	ts.Close()
	if _, err := f.Find(t.Context(), "secret street", ""); err == nil || strings.Contains(err.Error(), "secret") {
		t.Errorf("not there: %v", err)
	}
}
