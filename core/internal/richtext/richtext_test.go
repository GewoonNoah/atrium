package richtext

import "testing"

func TestFormat(t *testing.T) {
	for _, c := range []struct{ in, plain, html string }{
		{"just text", "just text", ""},
		{"2*3*4 and some_file_name", "2*3*4 and some_file_name", ""},
		{"* a list item", "* a list item", ""},
		{"1 < 2", "1 < 2", ""},
		{"**bold** and _soft_", "bold and soft", "<strong>bold</strong> and <em>soft</em>"},
		{"*bold* 1 < 2", "bold 1 < 2", "<strong>bold</strong> 1 &lt; 2"},
		{"*a* *b* *c*", "a b c", "<strong>a</strong> <strong>b</strong> <strong>c</strong>"},
		{"~gone~\nnext", "gone\nnext", "<del>gone</del><br>next"},
		{"run `a *b* <c>`", "run a *b* <c>", "run <code>a *b* &lt;c&gt;</code>"},
		{"```\nx := 1\ny\n```", "x := 1\ny", "<pre><code>x := 1\ny</code></pre>"},
		{"it was ||the *butler*||!", "it was ||the butler||!", "it was <span data-mx-spoiler>the <strong>butler</strong></span>!"},
		{"||a|| ||b||", "||a|| ||b||", "<span data-mx-spoiler>a</span> <span data-mx-spoiler>b</span>"},
		{"a || b || c", "a || b || c", ""},
		{"hi @Sanne!", "hi @Sanne!", `hi <a href="https://matrix.to/#/@x:y">Sanne</a>!`},
	} {
		plain, html := Format(c.in, []Mention{{Name: "Sanne", Link: "https://matrix.to/#/@x:y"}}, true)
		if c.html == "" && html != "" {
			t.Errorf("%q: got %q", c.in, html)
		}
		if plain != c.plain || html != c.html {
			t.Errorf("%q:\n got %q %q\nwant %q %q", c.in, plain, html, c.plain, c.html)
		}
	}
}
