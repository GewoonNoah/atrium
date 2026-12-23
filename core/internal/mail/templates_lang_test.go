package mail

import (
	"testing"
	"time"
)

func TestDatesInEveryLanguage(t *testing.T) {
	at := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	for lang, want := range map[string][2]string{
		"en": {"Sunday", "1 March 2026"}, "nl": {"zondag", "1 maart 2026"}, "de": {"Sonntag", "1. März 2026"},
		"fr": {"dimanche", "1 mars 2026"}, "es": {"domingo", "1 de marzo de 2026"}, "xx": {"Sunday", "1 March 2026"},
	} {
		if day, date := dayIn(at, lang), dateIn(at, lang); day != want[0] || date != want[1] {
			t.Errorf("%s: %q, %q", lang, day, date)
		}
	}
	for lang, c := range calendars {
		if len(c.days) != 7 || len(c.months) != 12 || len(answerWords[lang]) != 3 {
			t.Errorf("%s is not complete", lang)
		}
	}
}
