package agent

import (
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Agents pay for every word they read, so the answers of the API are made smaller and easier to
// read: no pictures of people, no empty fields, and times a person would write.

const timeLayout = "2006-01-02T15:04:05.000Z07:00"

var (
	leaveOut = []string{"avatar_url", "cover_url", "cover_id", "waveform", "html", "image_url", "retry_after", "order"}
	// alwaysKeep are lists and answers that mean something when they are empty.
	alwaysKeep = []string{"chats", "messages", "contacts", "accounts", "people", "results", "has_more", "more", "added", "level", "fits", "known", "events", "free", "can_edit", "hits", "has_text"}
	timeKeys   = []string{"timestamp", "at", "read_up_to", "until"}
)

func isTimeKey(key string) bool {
	return slices.Contains(timeKeys, key) || strings.HasSuffix(key, "_at") || strings.HasSuffix(key, "_until")
}

// shape makes an answer smaller. Capabilities are only kept in detail, as a list of what is possible.
func shape(v any, detail bool) any {
	switch v := v.(type) {
	case []any:
		out := make([]any, len(v))
		for i := range v {
			out[i] = shape(v[i], detail)
		}
		return out
	case map[string]any:
		out := map[string]any{}
		for key, val := range v {
			switch {
			case slices.Contains(leaveOut, key):
				continue
			case key == "url" && strings.HasPrefix(asString(val), "/v1/media/"):
				continue
			case key == "capabilities":
				if caps, ok := val.(map[string]any); ok && detail {
					addCapabilities(out, caps)
				}
				continue
			case isTimeKey(key):
				if n, ok := val.(json.Number); ok {
					val = showTime(n)
				}
			}
			if val = shape(val, detail); !isEmpty(val) || slices.Contains(alwaysKeep, key) {
				out[key] = val
			}
		}
		return out
	}
	return v
}

func addCapabilities(out, caps map[string]any) {
	can := []string{}
	for key, val := range caps {
		if val == true {
			can = append(can, key)
		} else if !isEmpty(val) {
			out[key] = val
		}
	}
	slices.Sort(can)
	out["can"] = can
}

func asString(v any) string {
	s, _ := v.(string)
	return s
}

func isEmpty(v any) bool {
	switch v := v.(type) {
	case nil:
		return true
	case bool:
		return !v
	case string:
		return v == ""
	case json.Number:
		return v == "0"
	case []any:
		return len(v) == 0
	case map[string]any:
		return len(v) == 0
	}
	return false
}

func showTime(n json.Number) any {
	ms, err := n.Int64()
	switch {
	case err != nil:
		return n
	case ms == 0:
		return nil
	case ms < 0:
		return "forever"
	}
	return time.UnixMilli(ms).Format(timeLayout)
}

const timeHelp = `Such as "2026-05-31 09:00" (local time), "2026-05-31T09:00:00+02:00", or from now: "+30m", "+2h", "+3d".`

// parseTime reads a moment and gives it in milliseconds.
func parseTime(text string, now time.Time) (int64, error) {
	text = strings.TrimSpace(text)
	if rest, ok := strings.CutPrefix(text, "+"); ok {
		if days, ok := strings.CutSuffix(rest, "d"); ok {
			if n, err := strconv.Atoi(days); err == nil {
				return now.AddDate(0, 0, n).UnixMilli(), nil
			}
		}
		if d, err := time.ParseDuration(rest); err == nil {
			return now.Add(d).UnixMilli(), nil
		}
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05", "2006-01-02T15:04", "2006-01-02 15:04:05", "2006-01-02 15:04", "2006-01-02"} {
		if t, err := time.ParseInLocation(layout, text, now.Location()); err == nil {
			return t.UnixMilli(), nil
		}
	}
	if ms, err := strconv.ParseInt(text, 10, 64); err == nil && ms > 1e12 {
		return ms, nil
	}
	return 0, errors.New(strconv.Quote(text) + " is not a time. " + timeHelp)
}
