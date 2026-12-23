package bridges

import (
	"context"

	"gopkg.in/yaml.v3"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/store"
)

// marksViewOnce makes a connector hand over view-once media, marked as such, when the person chose
// to keep them.
func (m *Manager) marksViewOnce(ctx context.Context, c Connector, nc bridgev2.NetworkConnector) bool {
	if !c.CanMarkViewOnce {
		return false
	}
	if on, err := m.store.KeepsVanishing(ctx); err != nil || !on {
		return false
	}
	_, data, _ := nc.GetConfig()
	return data != nil && yaml.Unmarshal([]byte("disable_view_once: false"), data) == nil
}

// KeepChanged starts the networks again that read the setting when they start.
func (m *Manager) KeepChanged() {
	for _, c := range registry {
		if !c.CanMarkViewOnce || m.isHeld(c.Network) {
			continue
		}
		go func() {
			m.Hold(c.Network)
			if err := m.Release(c.Network); err != nil {
				m.log.Error().Err(err).Str("network", c.Network).Msg("Network failed to start")
			}
		}()
	}
}

// keepViewOnce keeps the photo or video of a view-once message, when the person chose that.
// Otherwise, or when that does not work, the file goes.
func (mx *localMX) keepViewOnce(ctx context.Context, card store.NewMessage, was store.NewMessage, mc *event.MessageEventContent) error {
	keep, err := mx.m.store.KeepsVanishing(ctx)
	has := len(was.Attachments) > 0 && was.Attachments[0].ID != ""
	if err != nil || !keep || !has {
		mx.dropMedia(ctx, mc)
		return mx.insertMessage(ctx, card)
	}
	if err = mx.insertMessage(ctx, card); err != nil {
		return err
	}
	if b, ok := ctx.Value(batchKey{}).(*messageBatch); ok {
		mx.flushBatch(ctx, b)
	}
	if err = mx.m.store.KeepViewOnce(ctx, card.ID, was.Text, was.HTML, was.Attachments); err != nil {
		mx.log.Warn().Err(err).Msg("Could not keep a view-once message")
		mx.dropMedia(ctx, mc)
	}
	return nil
}
