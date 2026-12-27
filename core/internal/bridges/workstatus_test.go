package bridges

import (
	"testing"
	"time"

	"go.mau.fi/mautrix-teams/pkg/msteams"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestTeamsStatusNames(t *testing.T) {
	for theirs, want := range map[string]string{
		"Available": model.StatusAvailable, "BusyIdle": model.StatusBusy, "DoNotDisturb": model.StatusQuiet, "PresenceUnknown": "",
	} {
		if got := fromTeamsStatus(theirs); got != want {
			t.Errorf("%s became %q", theirs, got)
		}
	}
}

func TestAutomaticReplies(t *testing.T) {
	from := time.Date(2026, 7, 1, 8, 0, 0, 0, time.UTC)
	in := model.AwayReply{On: true, Text: "Back <soon>\nAlex", From: from.UnixMilli(), Until: from.Add(48 * time.Hour).UnixMilli()}
	sent := toAutoReplies(&in)
	if sent.Status != repliesScheduled || sent.Internal != "Back &lt;soon&gt;<br>Alex" || sent.External != sent.Internal || !sent.Start.Equal(from) {
		t.Errorf("sent %+v", sent)
	}
	// The network gives the times back as a clock in a zone.
	back := fromAutoReplies(&msteams.AutoReplies{Status: sent.Status, Internal: sent.Internal, External: sent.External,
		Start: sent.Start.UTC(), End: sent.End.UTC(), Zone: "UTC"})
	if *back != in {
		t.Errorf("read %+v", back)
	}
	if off := toAutoReplies(&model.AwayReply{Text: "x"}); off != (msteams.AutoReplies{Status: repliesOff}) {
		t.Errorf("off is %+v", off)
	}
}
