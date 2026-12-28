package agent

import (
	"context"
	"encoding/json"
	"errors"
)

// The same tools over HTTP (/v1/agent/tools), for scripts that do not want to start a program.

var (
	// ErrNoTool is for a name that no tool has.
	ErrNoTool = errors.New("there is no such tool")

	errNoDisk = errors.New("this works with files on the computer, which goes through the program: atriumd cli or atriumd mcp. " +
		"Over HTTP use /v1/agent/files and /v1/agent/media")
)

// Tools are the tools that agents may use now, as MCP lists them.
func (a *Access) Tools() []map[string]any {
	return listTools(allowed{a.Level(), a.MailLevel(), a.CalendarLevel()}, nil)
}

// Call runs a tool. The core does it here with the key of the agent, so the level and the questions to
// the person are those of every other call. It does not touch files: whoever has the key may have
// fewer rights on this computer than the core.
func (a *Access) Call(ctx context.Context, name string, arguments json.RawMessage) (any, error) {
	t, ok := findTool(name)
	if !ok {
		return nil, ErrNoTool
	}
	limit := callTimeout
	if t.mail != "" {
		limit = mailLimit
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	out, err := t.do(ctx, &client{dir: a.dir, inCore: true}, arguments)
	if p, ok := out.(picture); ok && err == nil {
		return p.content(), nil
	}
	return out, err
}
