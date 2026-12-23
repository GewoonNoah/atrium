package agent

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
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
// this program (Atrium puts a copy there), or in the folder given as the argument.
func runMCP(args []string) error {
	dirs := args
	if len(dirs) == 0 {
		dirs = accessDirs()
	}
	if len(dirs) == 0 {
		return errors.New("cannot find the folder of this program")
	}
	return ServeMCP(context.Background(), dirs[0], os.Stdin, os.Stdout)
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
