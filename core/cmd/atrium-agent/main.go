// Command atrium-agent is what AI agents start to use Atrium: the MCP server and the commands, and
// nothing else. The core can do the same, but it has every network in it, and every agent would
// load all of that for each conversation. Atrium installs it under the name atriumd, see
// agent.Access.
package main

import (
	"fmt"
	"os"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/version"
)

func main() {
	if len(os.Args) > 1 {
		if code, ok := agent.Main(os.Args[1], os.Args[2:]); ok {
			os.Exit(code)
		}
		if os.Args[1] == "--version" {
			fmt.Println("atriumd", version.Version)
			return
		}
	}
	fmt.Fprintln(os.Stderr, "This is the part of Atrium for AI agents. Use: atriumd mcp, atriumd cli help or atriumd mail help")
	os.Exit(2)
}
