package sync

import (
	"context"
	"encoding/base32"
	"errors"
	"net/http"
	"net/url"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// Two-step verification of the account (internal/syncserver/twostep.go).

type stepCodeKey struct{}

// WithStepCode gives a sign-in the code of the authenticator app, or a backup code.
func WithStepCode(ctx context.Context, code string) context.Context {
	return context.WithValue(ctx, stepCodeKey{}, code)
}

func stepCode(ctx context.Context) string {
	code, _ := ctx.Value(stepCodeKey{}).(string)
	return code
}

// TwoStep is how it is for the account.
type TwoStep struct {
	// Available is false on a server from before there was two-step verification.
	Available bool `json:"available"`
	proto.TwoStep
}

func (e *Engine) TwoStep(ctx context.Context) (TwoStep, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, err := e.signedInOnly(); err != nil {
		return TwoStep{}, err
	}
	out := TwoStep{Available: true}
	err := e.srv.do(ctx, "GET", "/v1/two-step", nil, &out.TwoStep)
	var ae *APIError
	if errors.As(err, &ae) && ae.Status == http.StatusNotFound {
		return TwoStep{}, nil
	}
	return out, err
}

// StepSecret is what an authenticator app needs, to type and as the text of a QR code.
type StepSecret struct {
	Secret string `json:"secret"`
	URI    string `json:"uri"`
}

var secretText = base32.StdEncoding.WithPadding(base32.NoPadding)

// TwoStepSecret makes a new secret. Nothing asks for its codes before TwoStepOn.
func (e *Engine) TwoStepSecret() (StepSecret, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	c, err := e.signedInOnly()
	if err != nil {
		return StepSecret{}, err
	}
	name := c.Email
	if name == "" {
		name = c.User
	}
	secret := secretText.EncodeToString(crypt.Random(20))
	return StepSecret{Secret: secret, URI: "otpauth://totp/" + url.PathEscape("Atrium:"+name) + "?secret=" + secret + "&issuer=Atrium"}, nil
}

// TwoStepOn turns it on with a code of the app that has the secret, and returns the backup codes.
func (e *Engine) TwoStepOn(ctx context.Context, secret, code string) (proto.BackupCodes, error) {
	raw, err := secretText.DecodeString(secret)
	if err != nil {
		return proto.BackupCodes{}, errors.New("That secret is not right. Start again")
	}
	req := proto.TwoStepRequest{Secret: raw, Code: code}
	var out proto.BackupCodes
	err = e.proved(ctx, "two-step-on", req.Bind(), func(p *proto.Proof) error {
		req.Proof = p
		return e.srv.do(ctx, "POST", "/v1/two-step", req, &out)
	})
	return out, err
}

// TwoStepCodes replaces the backup codes.
func (e *Engine) TwoStepCodes(ctx context.Context) (proto.BackupCodes, error) {
	var out proto.BackupCodes
	err := e.proved(ctx, "two-step-codes", nil, func(p *proto.Proof) error {
		return e.srv.do(ctx, "POST", "/v1/two-step/codes", proto.ProofRequest{Proof: p}, &out)
	})
	return out, err
}

func (e *Engine) TwoStepOff(ctx context.Context) error {
	return e.proved(ctx, "two-step-off", nil, func(p *proto.Proof) error {
		return e.srv.do(ctx, "DELETE", "/v1/two-step", proto.ProofRequest{Proof: p}, nil)
	})
}

// proved does something that takes a proof of the data key.
func (e *Engine) proved(ctx context.Context, action string, bind []byte, do func(*proto.Proof) error) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, err := e.signedInOnly(); err != nil {
		return err
	}
	p, err := e.proof(ctx, action, bind)
	if err != nil {
		return err
	}
	return do(p)
}
