package weblink

import (
	_ "embed"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

//go:embed testdata.json
var cases []byte

func TestHas(t *testing.T) {
	t.Parallel()
	var texts struct{ Link, None []string }
	if err := json.Unmarshal(cases, &texts); err != nil {
		t.Fatal(err)
	}
	if len(texts.Link) == 0 || len(texts.None) == 0 {
		t.Fatal("there are no cases")
	}
	for _, text := range texts.Link {
		if !Has(text) {
			t.Errorf("%q has a link", text)
		}
	}
	for _, text := range texts.None {
		if Has(text) {
			t.Errorf("%q has no link", text)
		}
	}
	for ending, kind := range endings {
		if got := Has("see example." + ending + " now"); got != (kind == alone) {
			t.Errorf("%s alone: %v", ending, got)
		}
		if !Has("example." + ending + "/x") {
			t.Errorf("%s with a path is no link", ending)
		}
	}
}

func TestHasIsQuick(t *testing.T) {
	t.Parallel()
	start := time.Now()
	for _, part := range []string{"a", "a-", "a.", "a.com.", "a.nl@", "\xff.", "é."} {
		Has(strings.Repeat(part, 100_000))
	}
	if took := time.Since(start); took > 5*time.Second {
		t.Errorf("it took %v", took)
	}
}
