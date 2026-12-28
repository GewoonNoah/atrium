package agent

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
)

// Main runs a command for agents: mcp, cli or mail. ok is false when it is another command.
func Main(command string, args []string) (code int, ok bool) {
	var err error
	switch command {
	case "mcp":
		err = runMCP(args)
	case "mail":
		err = MailCLI(context.Background(), args, accessDirs(), os.Stdin, os.Stdout)
	case "cli":
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		defer stop()
		return RunCLI(ctx, accessDirs(), args, os.Stdin, os.Stdout, os.Stderr), true
	default:
		return 0, false
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "atriumd %s: %v\n", command, err)
		return 1, true
	}
	return 0, true
}

// runMCP serves the tools for AI agents on stdin and stdout. The access file is in the folder of
// this program (Atrium puts a copy there), or in the folder given as the argument. With --only it
// lists the tools of some groups, such as --only messages,calendar.
func runMCP(args []string) error {
	dirs, groups := []string{}, []string{}
	for i := 0; i < len(args); i++ {
		names, only := strings.CutPrefix(args[i], "--only=")
		if args[i] == "--only" && i+1 < len(args) {
			i++
			names, only = args[i], true
		}
		if !only {
			dirs = append(dirs, args[i])
			continue
		}
		for _, name := range strings.Split(names, ",") {
			group, ok := findGroup(name)
			if !ok {
				return fmt.Errorf("there is no group %q. The groups are %s", name, strings.Join(groupNames(), ", "))
			}
			groups = append(groups, group)
		}
	}
	if len(dirs) == 0 {
		dirs = accessDirs()
	}
	if len(dirs) == 0 {
		return errors.New("cannot find the folder of this program")
	}
	return ServeMCP(context.Background(), dirs[0], os.Stdin, os.Stdout, groups...)
}

// accessDirs are the places with an access file: beside this program, and in the usual data folder.
func accessDirs() (dirs []string) {
	if exe, err := os.Executable(); err == nil {
		dirs = append(dirs, filepath.Dir(exe))
	}
	if base, err := os.UserConfigDir(); err == nil {
		dirs = append(dirs, filepath.Join(base, "Atrium", "core", "agent"))
	}
	return dirs
}
