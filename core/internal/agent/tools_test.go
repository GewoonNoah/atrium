package agent

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestEveryToolIsComplete(t *testing.T) {
	seen := map[string]bool{}
	name := regexp.MustCompile(`^[a-z][a-z_]{2,40}$`)
	for _, tool := range tools {
		if seen[tool.name] || !name.MatchString(tool.name) {
			t.Errorf("%q is used twice or not a good name", tool.name)
		}
		seen[tool.name] = true
		if tool.group == "" || tool.title == "" || tool.help == "" || tool.run == nil || !tool.level.Valid() {
			t.Errorf("%s is not complete", tool.name)
		}
		if tool.reads && (tool.public || tool.destroys || tool.level == LevelAsk) {
			t.Errorf("%s says it only reads", tool.name)
		}
		for _, p := range tool.params {
			if p.help == "" || p.kind == "" {
				t.Errorf("%s: %s is not explained", tool.name, p.name)
			}
			if p.name == "compact" || p.name == "no_wait" || p.name == "dir" || p.name == "help" {
				t.Errorf("%s: --%s is an option of every command", tool.name, p.name)
			}
		}
		if strings.Contains(tool.usage(), "—") {
			t.Errorf("%s has an em dash", tool.name)
		}
	}
}

func TestTimes(t *testing.T) {
	zone := time.FixedZone("test", 2*3600)
	now := time.Date(2026, 5, 31, 12, 0, 0, 0, zone)
	for text, want := range map[string]time.Time{
		"2026-06-01 09:00":              time.Date(2026, 6, 1, 9, 0, 0, 0, zone),
		"2026-06-01T09:00:00Z":          time.Date(2026, 6, 1, 9, 0, 0, 0, time.UTC),
		"2026-06-01T09:00:00.123+02:00": time.Date(2026, 6, 1, 9, 0, 0, 123e6, zone),
		"2026-06-01":                    time.Date(2026, 6, 1, 0, 0, 0, 0, zone),
		"+90m":                          now.Add(90 * time.Minute),
		"+3d":                           now.AddDate(0, 0, 3),
	} {
		if got, err := parseTime(text, now); err != nil || got != want.UnixMilli() {
			t.Errorf("%s: %d %v, want %d", text, got, err, want.UnixMilli())
		}
	}
	for _, text := range []string{"", "soon", "+x", "31-05-2026", "12"} {
		if got, err := parseTime(text, now); err == nil {
			t.Errorf("%q was read as %d", text, got)
		}
	}
	// A time that Atrium shows can be given back.
	shown := showTime(json.Number("1780217999123"))
	if got, err := parseTime(shown.(string), now); err != nil || got != 1780217999123 {
		t.Errorf("%v came back as %d (%v)", shown, got, err)
	}
}

func TestAnAnswerIsMadeSmaller(t *testing.T) {
	in, err := decodeAny(strings.NewReader(`{"id":"a","avatar_url":"/x","pinned":false,"note":"","muted_until":-1,"timestamp":1780217999123,
		"capabilities":{"edit":true,"polls":false,"max_length":4096},"chats":[],"labels":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	small := shape(in, false).(map[string]any)
	if len(small) != 4 || small["muted_until"] != "forever" || small["chats"] == nil {
		t.Errorf("small: %v", small)
	}
	full := shape(in, true).(map[string]any)
	if can, _ := full["can"].([]string); len(can) != 1 || can[0] != "edit" || full["max_length"] == nil {
		t.Errorf("full: %v", full)
	}
}

func TestSavedFilesHaveASafeName(t *testing.T) {
	for in, want := range map[string]string{
		"../../.bashrc": "bashrc", `a:b?.txt`: "a_b_.txt", "CON.txt": "_CON.txt", "com1": "_com1", "": "file", "trailing. ": "trailing",
	} {
		got := safeName(in)
		if got != want && !(strings.HasPrefix(in, "..") && !strings.ContainsAny(got, `/\`) && !strings.HasPrefix(got, ".")) {
			t.Errorf("%q became %q, want %q", in, got, want)
		}
	}
	if got := safeName(strings.Repeat("é", 300) + ".pdf"); len(got) > 150 || !strings.HasSuffix(got, ".pdf") {
		t.Errorf("a long name became %q", got)
	}
	dir := downloads(t)
	if _, err := save(failing{}, dir, "a.txt"); err == nil {
		t.Error("half a file counts as saved")
	}
	if left, _ := os.ReadDir(dir); len(left) != 0 {
		t.Errorf("a failed download left %v", left)
	}
}

type failing struct{}

func (failing) Read([]byte) (int, error) { return 0, errors.New("broken") }

func TestAnActHappensOnce(t *testing.T) {
	q := NewRequests(func(Request) {})
	runs := 0
	r, err := q.AddAct(Act{Kind: "send"}, func(context.Context) (json.RawMessage, error) {
		runs++
		return nil, errors.New("offline")
	})
	if err != nil {
		t.Fatal(err)
	}
	done, err := q.Do(context.Background(), r.ID)
	if err != nil || done.Status != StatusFailed || done.Error != "offline" {
		t.Errorf("Do: %+v %v", done, err)
	}
	if _, err = q.Do(context.Background(), r.ID); err == nil || runs != 1 {
		t.Errorf("it ran %d times", runs)
	}
	other, _ := q.AddAct(Act{Kind: "send"}, func(context.Context) (json.RawMessage, error) { runs++; return nil, nil })
	q.DeclineActs()
	if _, err = q.Do(context.Background(), other.ID); err == nil || runs != 1 {
		t.Error("it ran after a no")
	}
}

func TestAccessFromBeforeLevelsKeepsWhatItHad(t *testing.T) {
	a, _ := newTestAccess(t)
	if err := os.MkdirAll(a.dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(a.dir, accessFile), []byte(`{"url":"x","token":"y"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := a.Start("http://127.0.0.1:1"); err != nil || a.Level() != LevelAccounts {
		t.Errorf("level %q, %v", a.Level(), err)
	}
	before := a.token
	if err := a.Set(true, LevelFull); err != nil || a.Level() != LevelFull || a.Allows(before) {
		t.Errorf("another level needs another key: %q %v", a.Level(), err)
	}
	if err := a.Set(true, ""); err != nil || a.Level() != LevelFull {
		t.Errorf("on again without a level: %q %v", a.Level(), err)
	}
}
