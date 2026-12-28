package mail

import (
	"encoding/base64"
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestAMailFromTheEditorComesApart(t *testing.T) {
	src := "data:image/png;base64," + base64.StdEncoding.EncodeToString(logo(t))
	open, sign := `<div id="atrium-mail" style="font-size:11pt">`, `<div id="Signature"><div><br></div><p>Kind regards,</p><img src="`+src+`" width="16"></div>`
	w, err := ReadWritten(open + `<div>Hi</div><div><br></div>` + sign + `</div>`)
	raw, _ := json.Marshal(w.Body)
	if err != nil || w.Text != "Hi" || string(raw) != `[["div",{"style":"font-size:11pt"},["div",{},"Hi"]]]` || w.Beyond || w.Signature.Text != "Kind regards," {
		t.Errorf("%v %+v %s", err, w, raw)
	}
	stored := Signature{HTML: `<p>Kind regards,</p><img width="16" src="` + src + `">`}
	if !w.Signature.SamePictures(stored) || w.Signature.SamePictures(Signature{HTML: strings.Replace(stored.HTML, "16", "8", 1)}) || w.Signature.SamePictures(Signature{HTML: "<p>Kind regards,</p>"}) {
		t.Error("the pictures")
	}
	if w, err = ReadWritten(open + sign + `<div>PS</div></div>`); err != nil || w.Text != "" || len(w.Body) == 0 || !w.Beyond || !strings.Contains(w.Signature.Text, "PS") {
		t.Errorf("below the signature: %v %+v", err, w)
	}
	if w, err = ReadWritten(open + `<div>Hi</div></div>`); err != nil || w.Signature.HTML != "" || w.Text != "Hi" || len(w.Body) == 0 {
		t.Errorf("taken away: %v %+v", err, w)
	}
	if w, err = ReadWritten(""); err != nil || len(w.Body) != 1 {
		t.Errorf("nothing: %v %+v", err, w)
	}
}

func TestTheSignatureOfTheNewestSentMailInAWebMailbox(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	talks := map[string][]map[string]any{"new": aTalk(), "old": aTalk()}
	talks["old"][0]["html"] = `<div id="x_Signature"><p>Of Noor</p></div>`
	talks["old"][1]["html"] = `<div>Yes</div><div id="x_Signature"><p>Kind regards,</p><p><b>Org</b></p></div>`
	var read []string
	s.jobs.publish = func(j Job) {
		var answer any
		switch j.Action {
		case JobFolders:
			answer = map[string]any{"folders": []WebFolder{{Key: "Postvak IN", Name: "Postvak IN"}, {Key: "Verzonden items", Name: "Verzonden items"}}}
		case JobList:
			answer = map[string]any{"complete": true, "messages": []WebRow{{Key: "new", Subject: "Stand", Date: talkTime}, {Key: "old", Subject: "Stand", Date: talkTime - 1000}}}
		default:
			read = append(read, j.Key)
			answer = map[string]any{"subject": "Stand", "parts": talks[j.Key]}
		}
		raw, _ := json.Marshal(answer)
		go func() { _ = s.jobs.Finish(j.ID, raw, "", false) }()
	}
	if err := s.SignatureFromSent(t.Context(), box); err != nil {
		t.Fatal(err)
	}
	sig, err := s.Signature(t.Context(), box)
	if err != nil || !strings.Contains(sig.HTML, "<b>Org</b>") || strings.Contains(sig.HTML, "Noor") || !slices.Equal(read, []string{"new", "old"}) {
		t.Errorf("%v %+v %v", err, sig, read)
	}
}
