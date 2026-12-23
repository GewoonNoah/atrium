package agent

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The same tools as commands, for scripts and for agents that work in a terminal.

// The exit codes of RunCLI.
const (
	exitOK = iota
	exitFailed
	exitUsage
)

const cliTimeout = waitMost + 30*time.Minute // a person may have to answer first, or someone else

const cliHelp = `Use Atrium from the command line, as far as the user allows it in Atrium
(Settings, AI and speech, Let AI agents use Atrium).

Usage:
  atriumd cli <command> [options]
  atriumd cli help <command>

The result is JSON. Exit code 0 is done, 1 is failed, 2 is a mistake in the command.
Required options can also be given without their name, in the order that help shows:
  atriumd cli search "from:sanne has:photo"
  atriumd cli send-message --chat-id ID --text "On my way"

Options for every command:
  --compact   JSON on one line
  --no-wait   do not wait for the user to approve; follow it with check-request
  --dir DIR   the folder with access.json, when it is not found by itself

Commands:
`

// RunCLI runs one command and gives the exit code. dirs are the places to look for the access file.
func RunCLI(ctx context.Context, dirs, words []string, in io.Reader, out, errOut io.Writer) int {
	c, indent := &client{patient: true}, "  "
	rest := []string{}
	command := ""
	for i := 0; i < len(words); i++ {
		switch w := words[i]; {
		case w == "--compact":
			indent = ""
		case w == "--no-wait":
			c.patient = false
		case strings.HasPrefix(w, "--dir="):
			c.dir = strings.TrimPrefix(w, "--dir=")
		case w == "--dir" && i+1 < len(words):
			i++
			c.dir = words[i]
		case command == "" && !strings.HasPrefix(w, "-"):
			command = w
		default:
			rest = append(rest, w)
			// The value of an option is taken along, so it is never read as an option itself.
			if t, ok := findTool(snake(command)); ok && i+1 < len(words) && t.takesValue(w) {
				i++
				rest = append(rest, words[i])
			}
		}
	}
	if c.dir == "" {
		c.dir = findAccess(dirs)
	}
	fail := func(code int, err error) int {
		_, _ = fmt.Fprintln(errOut, "Error:", err)
		return code
	}
	asked := slices.Contains(rest, "--help") || slices.Contains(rest, "-h")
	if command == "help" && len(rest) > 0 {
		command, asked = rest[0], true
	}
	if command == "" || command == "help" {
		_, _ = io.WriteString(out, cliHelp+commandList())
		return exitOK
	}
	t, ok := findTool(snake(command))
	if !ok {
		return fail(exitUsage, fmt.Errorf("there is no command %q. See: atriumd cli help", command))
	}
	if asked {
		_, _ = io.WriteString(out, t.usage())
		return exitOK
	}
	given, err := t.readWords(rest, in)
	if err != nil {
		return fail(exitUsage, fmt.Errorf("%w. See: atriumd cli help %s", err, kebab(t.name)))
	}
	raw, err := json.Marshal(given)
	if err != nil {
		return fail(exitUsage, err)
	}
	if _, err = parseArgs(t.params, raw); err != nil {
		return fail(exitUsage, err)
	}
	ctx, cancel := context.WithTimeout(ctx, cliTimeout)
	defer cancel()
	result, err := t.do(ctx, c, raw)
	if p, ok := result.(picture); ok && err == nil {
		_, ext, _ := strings.Cut(p.mime, "/")
		result, err = save(bytes.NewReader(p.data), "", "photo."+ext)
	}
	if err != nil {
		return fail(exitFailed, err)
	}
	_, _ = fmt.Fprintln(out, printJSON(result, indent))
	return exitOK
}

func findAccess(dirs []string) string {
	for _, dir := range dirs {
		if _, err := os.Stat(filepath.Join(dir, accessFile)); err == nil {
			return dir
		}
	}
	return cmp.Or(dirs...)
}

func snake(s string) string { return strings.ReplaceAll(s, "-", "_") }
func kebab(s string) string { return strings.ReplaceAll(s, "_", "-") }

func (t tool) param(option string) (param, bool) {
	name := snake(strings.TrimLeft(option, "-"))
	i := slices.IndexFunc(t.params, func(p param) bool { return p.name == name })
	if i < 0 {
		return param{}, false
	}
	return t.params[i], true
}

func (t tool) takesValue(word string) bool {
	if !strings.HasPrefix(word, "--") || strings.Contains(word, "=") {
		return false
	}
	p, ok := t.param(word)
	return ok && p.kind != kindBool
}

// readWords turns options into arguments. Words without a name fill the required ones in order.
func (t tool) readWords(words []string, in io.Reader) (map[string]any, error) {
	given := map[string]any{}
	for i := 0; i < len(words); i++ {
		word := words[i]
		if !strings.HasPrefix(word, "--") {
			n := slices.IndexFunc(t.params, func(p param) bool {
				return p.required && (given[p.name] == nil || p.kind == kindList || p.kind == kindObject)
			})
			if n < 0 {
				return nil, fmt.Errorf("%q is one word too many", word)
			}
			if err := t.params[n].add(given, word, in); err != nil {
				return nil, err
			}
			continue
		}
		option, value, hasValue := strings.Cut(word, "=")
		p, ok := t.param(option)
		if !ok {
			return nil, fmt.Errorf("unknown option %s", option)
		}
		if !hasValue {
			if p.kind == kindBool {
				value = "true"
			} else if i+1 < len(words) {
				i++
				value = words[i]
			} else {
				return nil, fmt.Errorf("%s needs a value", option)
			}
		}
		if err := p.add(given, value, in); err != nil {
			return nil, err
		}
	}
	return given, nil
}

// add puts one word in the arguments. Lists and objects can be given in parts.
func (p param) add(given map[string]any, word string, in io.Reader) error {
	if word == "-" && p.kind != kindBool {
		raw, err := io.ReadAll(io.LimitReader(in, maxLine))
		if err != nil {
			return err
		}
		word = strings.TrimRight(string(raw), "\r\n")
	}
	bad := fmt.Errorf("--%s: %q is not right, %s", kebab(p.name), word, p.expects())
	switch p.kind {
	case kindBool:
		v, err := strconv.ParseBool(word)
		if err != nil {
			return bad
		}
		given[p.name] = v
	case kindInt, kindNumber:
		v, err := strconv.ParseFloat(word, 64)
		if err != nil || v-v != 0 {
			return bad
		}
		given[p.name] = v
	case kindList:
		have, _ := given[p.name].([]any)
		if have == nil {
			have = []any{} // an empty word is an empty list, such as no votes
		}
		if word != "" {
			have = append(have, word)
		}
		given[p.name] = have
	case kindObject:
		have, _ := given[p.name].(map[string]any)
		if have == nil {
			have = map[string]any{}
		}
		if json.Unmarshal([]byte(word), &have) != nil {
			// theme=dark, which needs no quotes in any shell
			key, value, ok := strings.Cut(word, "=")
			if !ok || strings.HasPrefix(strings.TrimSpace(word), "{") {
				return errors.New("--" + kebab(p.name) + " takes JSON, or name=value")
			}
			var v any
			if json.Unmarshal([]byte(value), &v) != nil {
				v = value
			}
			have[key] = v
		}
		given[p.name] = have
	case kindObjects:
		var v []any
		if json.Unmarshal([]byte(word), &v) != nil {
			return errors.New("--" + kebab(p.name) + " takes a JSON list")
		}
		given[p.name] = v
	default:
		given[p.name] = word
	}
	return nil
}

func commandList() string {
	var b strings.Builder
	group := ""
	for _, t := range tools {
		if t.group != group {
			group = t.group
			fmt.Fprintf(&b, "\n  %s\n", group)
		}
		fmt.Fprintf(&b, "    %-26s %s\n", kebab(t.name), t.title)
	}
	return b.String()
}

func (t tool) usage() string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s\n\nUsage:\n  atriumd cli %s", t.help, kebab(t.name))
	for _, p := range t.params {
		if p.required {
			fmt.Fprintf(&b, " --%s %s", kebab(p.name), p.placeholder())
		}
	}
	if len(t.params) > 0 {
		b.WriteString(" [options]\n\nOptions:")
	}
	b.WriteString("\n")
	for _, p := range t.params {
		notes := p.help
		if p.enum != nil && p.kind == kindText {
			notes = strings.TrimSpace(notes + " One of: " + strings.Join(p.enum, ", ") + ".")
		}
		if p.kind == kindList {
			notes += " Repeat the option for more than one."
		}
		if p.required {
			notes += " (required)"
		}
		fmt.Fprintf(&b, "  --%s\n      %s\n", strings.TrimSpace(kebab(p.name)+" "+p.placeholder()), notes)
	}
	return b.String()
}

func (p param) placeholder() string {
	switch p.kind {
	case kindBool:
		return ""
	case kindInt, kindNumber:
		return "N"
	case kindTime:
		return "TIME"
	case kindObject, kindObjects:
		return "JSON"
	}
	if strings.HasSuffix(p.name, "_id") || strings.HasSuffix(p.name, "_ids") {
		return "ID"
	}
	return "TEXT"
}
