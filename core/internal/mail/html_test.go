package mail

import (
	"strings"
	"testing"
)

// Next to a column of 100% the column with a picture closed, and the picture was over the text.
func TestPicturesKeepTheirWidth(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		`<img width="48" height="48">`:                         `style="min-width:min(48px,25vw)"`,
		`<img style="height: 48px; width: 48px" width="48">`:   `style="min-width:min(48px,25vw);height: 48px; width: 48px"`,
		`<img width="600" style="width:24px !important">`:      `min-width:min(24px,25vw)`,
		`<img style="width:24px" width="600">`:                 `min-width:min(24px,25vw)`,
		`<img width="600" style="max-width:100%">`:             `min-width:min(600px,25vw)`,
		`<img width="600" style="max-width:80px">`:             `min-width:min(80px,25vw)`,
		`<img width="600" style="width:100%">`:                 "",
		`<img width="100%">`:                                   "",
		`<img>`:                                                "",
		`<img width="48" style="min-width:20px">`:              "",
		`<img width="4;color:red">`:                            "",
		`<table width="48"><tbody><tr><td>a</td></tr></tbody>`: "",
	} {
		out, _ := cleanHTML(in, func(string) string { return "" })
		if want == "" && strings.Contains(out, "min-width:min(") || !strings.Contains(out, want) {
			t.Errorf("%s: %s", in, out)
		}
	}
}
