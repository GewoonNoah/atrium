package mail

import "testing"

func TestPuttingWebMailBackAndItsFlag(t *testing.T) {
	t.Parallel()
	s := open(t, t.TempDir())
	added, err := s.Add(t.Context(), New{Provider: ProviderOutlook, Email: "a@org.example", Name: "Org"})
	if err != nil {
		t.Fatal(err)
	}
	box := added.ID
	yes, no := true, false
	put := func(tab string, rows ...WebRow) {
		t.Helper()
		if err := s.PutWeb(t.Context(), box, WebPage{Tab: tab, Messages: rows}); err != nil {
			t.Fatal(err)
		}
	}
	done := func(key string, change Job) {
		t.Helper()
		if err := s.WebDone(t.Context(), box, key, change); err != nil {
			t.Fatal(err)
		}
	}
	list := func(q Query) string { return subjectsOf(s.mustList(t, q)) }
	a := WebRow{Key: "a", From: "Ann <ann@org.example>", Subject: "A", Date: 1_700_000_000_000, Starred: &yes}
	b := WebRow{Key: "b", From: "Ben", Subject: "B", Date: 1_690_000_000_000}
	put("other", a, b)

	if got := list(Query{Starred: true}); got != "A" {
		t.Errorf("flags: %s", got)
	}
	done("b", Job{Action: JobStar})
	done("a", Job{Action: JobUnstar})
	put("other", WebRow{Key: "a", From: a.From, Subject: "A", Date: a.Date}, b) // it does not tell: what was known stays
	if got := list(Query{Starred: true}); got != "B" {
		t.Errorf("after marking: %s", got)
	}
	put("other", a, WebRow{Key: "b", From: "Ben", Subject: "B", Date: b.Date, Starred: &no})
	if got := list(Query{Starred: true}); got != "A" {
		t.Errorf("the page knows better: %s", got)
	}

	for want, change := range map[Near]Job{
		{Folder: RoleArchive, Subject: "A"}:   {Action: JobArchive},
		{Folder: RoleTrash, Subject: "A"}:     {Action: JobTrash},
		{Folder: RoleJunk, Subject: "A"}:      {Action: JobMove, Folder: RoleJunk},
		{Path: "Clients > Ann", Subject: "A"}: {Action: JobMove, To: "Clients > Ann"},
	} {
		done("a", change)
		if got := list(Query{}); got != "B" {
			t.Errorf("%+v: still there: %s", change, got)
		}
		if near := s.WebNear(t.Context(), box, "a"); near != want {
			t.Errorf("%+v: it is in %+v", change, near)
		}
		done("a", Job{Action: JobMove, Folder: RoleInbox})
		if got := list(Query{}) + "|" + list(Query{Starred: true}); got != "A,B|A" {
			t.Errorf("%+v: not back: %s", change, got)
		}
		if near := s.WebNear(t.Context(), box, "a"); near != (Near{Subject: "A", Tab: "other"}) {
			t.Errorf("%+v: back in %+v", change, near)
		}
	}

	// Somebody put it back in the page itself, or signed out.
	done("a", Job{Action: JobArchive})
	put("other", a, b)
	if _, ok := s.WebLeft(box, "a"); ok {
		t.Error("it is in the inbox, and not where it went")
	}
	done("a", Job{Action: JobArchive})
	if err := s.ForgetWeb(t.Context(), box); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.WebLeft(box, "a"); ok {
		t.Error("remembered after signing out")
	}
}
