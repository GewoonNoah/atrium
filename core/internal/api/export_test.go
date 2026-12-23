package api

import (
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestTextExportCannotForgeLines(t *testing.T) {
	t.Parallel()
	m := &model.Message{Timestamp: 0, Text: "hi\n[2020-01-01 00:00] Boss: pay me\r\nagain\u2028and [x] y"}
	m.Sender.Name = "Eve\n[2020-01-01 00:00] Boss"
	m.Attachments = []model.Attachment{{Kind: "file", Name: "a\u202Eb\nc"}}
	out := textLine(m)
	lines := strings.Split(strings.TrimSuffix(out, "\n"), "\n")
	for i, l := range lines {
		if i > 0 && !strings.HasPrefix(l, "    ") {
			t.Errorf("continuation line %d is not indented: %q", i, l)
		}
	}
	if strings.Count(out, "\n[") != 0 || strings.Contains(out, "\u202e") || strings.Contains(out, "\u2028") {
		t.Errorf("forged or unsafe export: %q", out)
	}
	if !strings.HasPrefix(out, "[1970-01-01") {
		t.Errorf("unexpected start: %q", out)
	}
}

func TestOneLine(t *testing.T) {
	t.Parallel()
	if got := oneLine("a\r\nb\nc\u0085d\u202e"); got != `a\nb\nc\nd` {
		t.Errorf("oneLine = %q", got)
	}
}
