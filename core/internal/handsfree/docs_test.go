package handsfree

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// Every sentence in the table of docs/hands-free.md has to do what the table says.
func TestDocs(t *testing.T) {
	raw, err := os.ReadFile("../../../docs/hands-free.md")
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][]Kind{
		"Hear what is new": {News}, "Hear only who wrote": {Overview}, "Hear one person": {Read}, "Answer": {Reply}, "Write to someone": {Send}, "Send it later": {Send},
		"React": {React}, "Change your last message": {Edit}, "Delete your last message": {Delete}, "Pass a message on": {Forward},
		"Be reminded": {Remind}, "Tidy up": {Archive, MarkRead, Mute}, "Take it back": {Undo}, "Label a chat": {Label},
		"Hear and find mail": {Mail, MailSearch}, "Write a mail": {MailTo}, "Open a chat": {Show}, "Use the window": {App, App, App, App}, "Change how it talks": {App},
		"Hand a message to an agent": {Agent}, "Start an agent": {Agent},
		"Ask how it goes": {Agents}, "Answer the agent": {AgentTo}, "Send its answer back": {Forward}, "Move on or end": {Next, Repeat, More, Stop},
	}
	_, table, _ := strings.Cut(string(raw), "| To | Dutch | English |")
	table, _, _ = strings.Cut(table, "\n\n")
	between := regexp.MustCompile(`\. `)
	seen := 0
	for _, line := range strings.Split(table, "\n") {
		cells := strings.Split(strings.Trim(line, "| \r"), " | ")
		kinds, ok := want[cells[0]]
		if len(cells) != 3 || !ok {
			continue
		}
		seen++
		for _, cell := range cells[1:] {
			said := between.Split(cell, -1)
			if len(said) != len(kinds) {
				t.Fatalf("%q has %d sentences, want %d", cell, len(said), len(kinds))
			}
			for i, s := range said {
				in := Parse(s)
				if in.Kind != kinds[i] {
					t.Errorf("%q is %q, want %q", s, in.Kind, kinds[i])
				}
				if cells[0] == "Send it later" && in.When == "" {
					t.Errorf("%q has no time", s)
				}
			}
		}
	}
	if seen != len(want) {
		t.Errorf("found %d rows, want %d", seen, len(want))
	}
}
