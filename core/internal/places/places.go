// Package places finds where an address or the name of a place is, so that a person can share it
// without knowing its coordinates.
package places

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/IAMichan/atrium/core/internal/mail"
)

const (
	// Photon of komoot searches the data of OpenStreetMap and needs no key. It is for people who
	// press Search: never ask it for every letter that is typed.
	photon    = "https://photon.komoot.io/api/"
	most      = 6
	maxAnswer = 1 << 20
)

// languages are the ones that Photon has names in. Otherwise a place has the name it has there.
var languages = []string{"en", "de", "fr"}

// Place is somewhere on the map.
type Place struct {
	Name string `json:"name"`
	// Detail says which one it is: the street, town and country.
	Detail string  `json:"detail,omitempty"`
	Lat    float64 `json:"lat"`
	Lng    float64 `json:"lng"`
}

// Finder looks places up. The zero value asks Photon, through the proxy when there is one.
type Finder struct {
	// Client and Address are for tests.
	Client  *http.Client
	Address string
}

type answer struct {
	Features []struct {
		Properties struct {
			Name        string `json:"name"`
			Street      string `json:"street"`
			HouseNumber string `json:"housenumber"`
			Postcode    string `json:"postcode"`
			City        string `json:"city"`
			State       string `json:"state"`
			Country     string `json:"country"`
		} `json:"properties"`
		Geometry struct {
			Coordinates []float64 `json:"coordinates"` // longitude first
		} `json:"geometry"`
	} `json:"features"`
}

// Find gives the places that fit best. An error never has the text of the search in it.
func (f Finder) Find(ctx context.Context, text, language string) ([]Place, error) {
	client, address := f.Client, f.Address
	if client == nil {
		client = mail.PublicClient()
	}
	if address == "" {
		address = photon
	}
	q := url.Values{"q": {text}, "limit": {strconv.Itoa(most)}}
	if slices.Contains(languages, language) {
		q.Set("lang", language)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address+"?"+q.Encode(), nil)
	if err != nil {
		return nil, fmt.Errorf("the address of the search is wrong")
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Atrium")
	res, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("the search for places cannot be reached") // the cause has the address in it
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("the search for places answers %d", res.StatusCode)
	}
	var found answer
	if err = json.NewDecoder(io.LimitReader(res.Body, maxAnswer)).Decode(&found); err != nil {
		return nil, fmt.Errorf("the search for places sent something else than places")
	}
	return found.places(), nil
}

func (a answer) places() []Place {
	out := []Place{}
	for _, f := range a.Features {
		at := f.Geometry.Coordinates
		if len(at) != 2 || math.Abs(at[1]) > 90 || math.Abs(at[0]) > 180 {
			continue
		}
		p := f.Properties
		street := joined(" ", p.Street, p.HouseNumber)
		if p.Street == "" {
			street = ""
		}
		place := Place{Name: p.Name, Lat: at[1], Lng: at[0]}
		if place.Name == "" {
			place.Name, street = street, ""
		}
		town := joined(" ", p.Postcode, p.City)
		if town == "" {
			town = p.State
		}
		if place.Name == "" {
			place.Name, town = town, ""
		}
		if place.Name == "" {
			continue
		}
		place.Detail = joined(", ", without(place.Name, street, town, p.Country)...)
		// The two sides of a street, or a shop that is on the map twice.
		if !slices.ContainsFunc(out, func(o Place) bool { return o.Name == place.Name && o.Detail == place.Detail }) {
			out = append(out, place)
		}
		if len(out) == most {
			break
		}
	}
	return out
}

func without(name string, parts ...string) []string {
	return slices.DeleteFunc(parts, func(p string) bool { return p == name })
}

func joined(between string, parts ...string) string {
	return strings.Join(slices.DeleteFunc(slices.Clone(parts), func(p string) bool { return p == "" }), between)
}

// Sample is what the demo finds, because nothing leaves the computer there.
func Sample(text string) []Place {
	out := []Place{}
	for _, p := range []Place{
		{Name: "Dam", Detail: "1012 JS Amsterdam, Nederland", Lat: 52.37312, Lng: 4.89266},
		{Name: "Vondelpark", Detail: "1071 AA Amsterdam, Nederland", Lat: 52.35799, Lng: 4.86862},
		{Name: "Domtoren", Detail: "Domplein 9, 3512 JC Utrecht, Nederland", Lat: 52.09066, Lng: 5.12142},
	} {
		if strings.Contains(strings.ToLower(p.Name+" "+p.Detail), strings.ToLower(text)) {
			out = append(out, p)
		}
	}
	return out
}
