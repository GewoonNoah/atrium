package api

import (
	"context"
	"errors"
	"net/http"

	"github.com/IAMichan/atrium/core/internal/push"
)

// Notifications for a browser that is not open, see internal/push.

func (s *Server) pushOn() error {
	if s.Push == nil {
		return &apiError{http.StatusNotFound, "not_found", "This Atrium cannot send notifications"}
	}
	return nil
}

// pushKey gives the key that a browser needs to turn notifications on.
func (s *Server) pushKey(_ http.ResponseWriter, r *http.Request) (any, error) {
	if err := s.pushOn(); err != nil {
		return nil, err
	}
	key, err := s.Push.Key(r.Context())
	return map[string]string{"key": key}, err
}

func (s *Server) putPushDevice(w http.ResponseWriter, r *http.Request) (any, error) {
	if err := s.pushOn(); err != nil {
		return nil, err
	}
	var in push.Device
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	in.Mail = in.Mail && s.webMail() // who may not read the mail there hears nothing of it either
	err := s.Push.Add(r.Context(), in)
	if errors.Is(err, push.ErrDevice) {
		return nil, badRequest(err.Error())
	}
	return nil, err
}

// aboutDevice runs something for the browser with the address in the body: an address in the path
// would end up in logs.
func (s *Server) aboutDevice(fn func(context.Context, string) (any, error)) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) (any, error) {
		if err := s.pushOn(); err != nil {
			return nil, err
		}
		var in struct {
			Endpoint string `json:"endpoint"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return fn(r.Context(), in.Endpoint)
	}
}

// pushShown hears what the page of a browser showed itself, so no notification of it follows there.
func (s *Server) pushShown(w http.ResponseWriter, r *http.Request) (any, error) {
	if err := s.pushOn(); err != nil {
		return nil, err
	}
	var in struct {
		Endpoint string   `json:"endpoint"`
		IDs      []string `json:"ids"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if len(in.Endpoint) > 2000 || len(in.IDs) > 500 {
		return nil, badRequest("That is too much at once")
	}
	s.Push.Shown(in.Endpoint, in.IDs)
	return nil, nil
}

func (s *Server) pushRoutes(route func(string, handlerFunc)) {
	route("GET /v1/push", s.pushKey)
	route("PUT /v1/push/devices", s.putPushDevice)
	route("POST /v1/push/devices/find", s.aboutDevice(func(ctx context.Context, e string) (any, error) {
		d, err := s.Push.Has(ctx, e)
		if d == nil {
			return map[string]any{"on": false, "preview": false, "lang": "", "mail": false, "has_mail": s.webMail(), "events": false, "has_events": s.calendarsHere(ctx)}, err
		}
		return map[string]any{"on": true, "preview": d.Preview, "lang": d.Lang, "reads": d.Reads, "mail": d.Mail, "has_mail": s.webMail(),
			"events": d.Events, "before": d.Before, "zone": d.Zone, "has_events": s.calendarsHere(ctx)}, err
	}))
	route("POST /v1/push/devices/remove", s.aboutDevice(func(ctx context.Context, e string) (any, error) {
		return nil, s.Push.Remove(ctx, e)
	}))
	route("POST /v1/push/shown", s.pushShown)
	route("POST /v1/push/test", s.aboutDevice(func(ctx context.Context, e string) (any, error) {
		return nil, s.Push.Test(ctx, e)
	}))
}
