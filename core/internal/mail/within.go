package mail

import (
	"context"
	"slices"
	"strings"
)

// The person can choose which mailboxes AI agents may reach. That choice travels with the context of
// a call. What asks for one mailbox, folder or message outside it gets ErrNotFound, and lists leave
// the others out. Work of Atrium itself has no such limit.

type withinKey struct{}

// Within limits everything that is done with the context to these mailboxes. Nil is no limit, and an
// empty list is nothing at all.
func Within(ctx context.Context, mailboxIDs []string) context.Context {
	if mailboxIDs == nil {
		return ctx
	}
	return context.WithValue(ctx, withinKey{}, slices.Clone(mailboxIDs))
}

// anywhere takes the limit away, for what a mailbox needs by itself, such as the sign-in of another one.
func anywhere(ctx context.Context) context.Context {
	return context.WithValue(ctx, withinKey{}, nil)
}

// Limited says whether a context reaches only some of the mailboxes.
func Limited(ctx context.Context) bool {
	_, limited := ctx.Value(withinKey{}).([]string)
	return limited
}

// reaches says whether a context may see this mailbox.
func reaches(ctx context.Context, mailboxID string) bool {
	list, limited := ctx.Value(withinKey{}).([]string)
	return !limited || slices.Contains(list, mailboxID)
}

// withinSQL is the same as a condition on a column, to put after others. The + keeps SQLite on the
// index that it would take without this.
func withinSQL(ctx context.Context, column string) string {
	list, limited := ctx.Value(withinKey{}).([]string)
	if !limited {
		return ""
	}
	quoted := make([]string, len(list))
	for i, id := range list {
		quoted[i] = "'" + strings.ReplaceAll(id, "'", "''") + "'"
	}
	return ` AND +` + column + ` IN (` + strings.Join(quoted, ", ") + `)`
}

// only leaves out what is of a mailbox that the context does not reach.
func only[T any](ctx context.Context, list []T, mailboxOf func(*T) string) []T {
	if !Limited(ctx) {
		return list
	}
	return slices.DeleteFunc(list, func(one T) bool { return !reaches(ctx, mailboxOf(&one)) })
}
