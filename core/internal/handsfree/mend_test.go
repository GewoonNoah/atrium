package handsfree

import "testing"

func TestAgentIsHeard(t *testing.T) {
	if in := Parse("Vraag D3 code om de test te repareren."); in.Kind != Agent || in.Text != "om de test te repareren." {
		t.Errorf("got %+v", in)
	}
}

// What the speech model made of commands that were said clearly, fast or in noise.
func TestMend(t *testing.T) {
	for said, want := range map[string]Kind{
		"Volgde.":                         Next,
		"Almuleer.":                       No,
		"Anuleer.":                        No,
		"Wees mijn berichten voor.":       News,
		"Stuurt Sanne dat ik later kom.":  Send,
		"Leest het gesprek met Sanne.":    Read,
		"Duur is het vandaag":             Unknown,
		"Bestel een pizza":                Unknown,
		"Verwijderd mijn laatste bericht": Unknown,
		"Morgen":                          Unknown,
		"Prachtig":                        Unknown,
		"Ik kom morgen langs":             Unknown,
		"Weet je hoe laat het is":         Unknown,
		"Nate.":                           Unknown,
	} {
		if in, _ := mend(said); in.Kind != want {
			t.Errorf("%q is %q, want %q", said, in.Kind, want)
		}
	}
}
