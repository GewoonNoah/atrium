package bridges

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"maunium.net/go/mautrix/bridgev2"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

const (
	loginTimeout = 15 * time.Minute
	waitTimeout  = 60 * time.Second
)

// ErrLoginNotFound is returned for unknown or finished login sessions.
var ErrLoginNotFound = errors.New("login session not found or expired")

// loginSession drives one bridgev2 login process. Display steps (QR codes)
// are awaited in the background, so a refreshed QR reaches the UI as a
// login.updated event without the UI having to ask.
type loginSession struct {
	id     string
	m      *Manager
	nb     *netBridge
	proc   bridgev2.LoginProcess
	ctx    context.Context
	cancel context.CancelFunc

	submitMu sync.Mutex
	// extra is set when this does something more for an account that is here already.
	extra bool
	// setupFlow is the login flow to start once the network's setup is done.
	setupFlow string

	mu      sync.Mutex
	step    *model.LoginStep
	changed chan struct{}
}

// StartLogin begins connecting a new account. With an account it does something more for that one,
// such as getting its old messages.
func (m *Manager) StartLogin(ctx context.Context, network, flowID, accountID string) (*model.LoginStep, error) {
	nb, err := m.net(network)
	if err != nil {
		return nil, err
	}
	user, err := nb.br.GetUserByMXID(ctx, userMXID)
	if err != nil {
		return nil, err
	}
	var override *bridgev2.UserLogin
	if accountID != "" {
		var own *netBridge
		if own, override, err = m.connectedLogin(ctx, accountID); err != nil {
			return nil, err
		}
		if own != nb {
			return nil, errors.New("this account is of another network")
		}
	}
	var proc bridgev2.LoginProcess
	if flowID == ChallengeFlow {
		if proc, err = challengeOf(ctx, override); err != nil {
			return nil, err
		}
	} else if nb.ready.Load() {
		if proc, err = nb.br.Network.CreateLogin(ctx, user, flowID); err != nil {
			return nil, err
		}
	}
	// The login outlives the HTTP request that started it.
	lctx, cancel := context.WithTimeout(nb.br.Log.WithContext(m.ctx), loginTimeout)
	ls := &loginSession{id: randomID(), m: m, nb: nb, proc: proc, ctx: lctx, cancel: cancel, changed: make(chan struct{}), extra: override != nil}
	var first *bridgev2.LoginStep
	if proc != nil {
		if first, err = startProcess(lctx, proc, flowID, override); err != nil {
			cancel()
			return nil, err
		}
	}
	m.mu.Lock()
	m.logins[ls.id] = ls
	m.mu.Unlock()
	go func() {
		<-lctx.Done()
		m.mu.Lock()
		delete(m.logins, ls.id)
		m.mu.Unlock()
	}()
	if first == nil {
		ls.setupFlow = flowID
		step := nb.conn.Setup.Step()
		step.LoginID = ls.id
		return ls.publish(step), nil
	}
	return ls.advance(first), nil
}

// ChallengeFlow is the login flow that shows a network that the user is not a robot, for an account
// that is connected already.
const ChallengeFlow = "challenge"

var errNoChallenge = errors.New("the network does not ask for this any more. Try to send your message again")

func challengeOf(ctx context.Context, ul *bridgev2.UserLogin) (bridgev2.LoginProcess, error) {
	if ul == nil {
		return nil, errNoChallenge
	}
	api, ok := ul.Client.(bridgev2.ChallengeProvidingNetworkAPI)
	if !ok {
		return nil, errNoChallenge
	}
	proc, err := api.Challenge(ctx)
	if err == nil && proc == nil {
		err = errNoChallenge
	}
	return proc, err
}

func startProcess(ctx context.Context, proc bridgev2.LoginProcess, flowID string, override *bridgev2.UserLogin) (*bridgev2.LoginStep, error) {
	if override == nil || flowID == ChallengeFlow {
		return proc.Start(ctx)
	}
	p, ok := proc.(bridgev2.LoginProcessWithOverride)
	if !ok {
		return nil, errors.New("this cannot be done for an account that is connected already")
	}
	return p.StartWithOverride(ctx, override)
}

// finishSetup stores the setup values and starts the login itself.
func (ls *loginSession) finishSetup(fields map[string]string) (*model.LoginStep, error) {
	nb := ls.nb
	if err := nb.conn.Setup.Save(nb.br.Network, nb.dir, ls.m.Vault, fields); err != nil {
		return nil, err
	}
	nb.ready.Store(true)
	user, err := nb.br.GetUserByMXID(ls.ctx, userMXID)
	if err != nil {
		return nil, err
	}
	proc, err := nb.br.Network.CreateLogin(ls.ctx, user, ls.setupFlow)
	if err != nil {
		return nil, err
	}
	first, err := proc.Start(ls.ctx)
	if err != nil {
		return nil, err
	}
	ls.setProc(proc)
	return ls.advance(first), nil
}

func (ls *loginSession) setProc(p bridgev2.LoginProcess) {
	ls.mu.Lock()
	ls.proc = p
	ls.mu.Unlock()
}

func (ls *loginSession) process() bridgev2.LoginProcess {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	return ls.proc
}

func (m *Manager) login(id string) (*loginSession, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	ls, ok := m.logins[id]
	if !ok {
		return nil, ErrLoginNotFound
	}
	return ls, nil
}

func (ls *loginSession) current() (*model.LoginStep, chan struct{}) {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	return ls.step, ls.changed
}

func (ls *loginSession) publish(dto *model.LoginStep) *model.LoginStep {
	ls.mu.Lock()
	ls.step = dto
	close(ls.changed)
	ls.changed = make(chan struct{})
	ls.mu.Unlock()
	ls.m.store.Emit("login.updated", dto)
	return dto
}

// advance publishes a new step and, for display steps, waits for the next.
func (ls *loginSession) advance(step *bridgev2.LoginStep) *model.LoginStep {
	dto := ls.publish(ls.toDTO(step))
	switch step.Type {
	case bridgev2.LoginStepTypeDisplayAndWait:
		go ls.awaitNext(dto)
	case bridgev2.LoginStepTypeComplete:
		ls.onComplete(step)
		// Leave the finished session readable for a moment for late polls.
		time.AfterFunc(time.Minute, ls.cancel)
	}
	return dto
}

func (ls *loginSession) awaitNext(shown *model.LoginStep) {
	waiter, ok := ls.process().(bridgev2.LoginProcessDisplayAndWait)
	if !ok {
		ls.fail(shown, errors.New("this login flow cannot be continued"))
		return
	}
	next, err := waiter.Wait(ls.ctx)
	switch {
	case ls.ctx.Err() != nil:
	case err != nil:
		ls.fail(shown, err)
	default:
		ls.advance(next)
	}
}

func (ls *loginSession) fail(shown *model.LoginStep, err error) {
	ls.nb.mx.log.Warn().Err(err).Msg("Login failed")
	failed := *shown
	failed.Display = nil
	failed.Error = err.Error()
	ls.publish(&failed)
	time.AfterFunc(time.Minute, ls.cancel)
}

func (ls *loginSession) onComplete(step *bridgev2.LoginStep) {
	if step.CompleteParams == nil {
		return
	}
	if ls.nb.network == "messenger" {
		// The encrypted chats may have old messages now.
		if err := ls.m.store.ReopenHistory(ls.ctx, AccountID(ls.nb.network, step.CompleteParams.UserLoginID)); err != nil {
			ls.nb.mx.log.Err(err).Msg("Failed to look for old messages again")
		}
	}
	if ls.extra {
		return // the account is here already
	}
	ls.nb.mx.selfCache.Clear()
	patch := store.AccountPatch{Network: ls.nb.network}
	if ul := step.CompleteParams.UserLogin; ul != nil {
		patch.DisplayName = firstNonEmpty(ul.RemoteName, ul.RemoteProfile.Name)
		patch.Handle = firstNonEmpty(ul.RemoteProfile.Phone, ul.RemoteProfile.Username, ul.RemoteProfile.Email)
	}
	if _, err := ls.m.store.UpsertAccount(ls.ctx, AccountID(ls.nb.network, step.CompleteParams.UserLoginID), patch); err != nil {
		ls.nb.mx.log.Err(err).Msg("Failed to save the new account")
	}
}

// SubmitLogin answers an input step.
func (m *Manager) SubmitLogin(_ context.Context, loginID string, sub model.LoginSubmit) (*model.LoginStep, error) {
	ls, err := m.login(loginID)
	if err != nil {
		return nil, err
	}
	ls.submitMu.Lock()
	defer ls.submitMu.Unlock()
	cur, _ := ls.current()
	if sub.StepID != "" && sub.StepID != cur.StepID {
		// Already moved on, for example a double click: return where we are.
		return cur, nil
	}
	proc := ls.process()
	if proc == nil {
		return ls.finishSetup(sub.Fields)
	}
	var next *bridgev2.LoginStep
	switch bridgev2.LoginStepType(cur.Type) {
	case bridgev2.LoginStepTypeUserInput:
		p, ok := proc.(bridgev2.LoginProcessUserInput)
		if !ok {
			return nil, errors.New("this login does not accept input")
		}
		next, err = p.SubmitUserInput(ls.ctx, sub.Fields)
	case bridgev2.LoginStepTypeCookies:
		p, ok := proc.(bridgev2.LoginProcessCookies)
		if !ok {
			return nil, errors.New("this login does not accept cookies")
		}
		next, err = p.SubmitCookies(ls.ctx, sub.Cookies)
	default:
		return nil, fmt.Errorf("step %q does not accept input", cur.Type)
	}
	if err != nil {
		return nil, err
	}
	return ls.advance(next), nil
}

// WaitLogin long-polls until the step changes, or returns the same step
// after a minute.
func (m *Manager) WaitLogin(ctx context.Context, loginID, _ string) (*model.LoginStep, error) {
	ls, err := m.login(loginID)
	if err != nil {
		return nil, err
	}
	cur, changed := ls.current()
	if cur.Type != string(bridgev2.LoginStepTypeDisplayAndWait) || cur.Error != "" {
		return cur, nil
	}
	select {
	case <-changed:
	case <-time.After(waitTimeout):
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	cur, _ = ls.current()
	return cur, nil
}

// CancelLogin aborts a login; unknown sessions are ignored.
func (m *Manager) CancelLogin(loginID string) {
	ls, err := m.login(loginID)
	if err != nil {
		return
	}
	if cur, _ := ls.current(); cur.Type != string(bridgev2.LoginStepTypeComplete) && ls.process() != nil {
		ls.process().Cancel()
	}
	ls.cancel()
}

func (ls *loginSession) toDTO(s *bridgev2.LoginStep) *model.LoginStep {
	out := &model.LoginStep{LoginID: ls.id, Type: string(s.Type), StepID: s.StepID, Instructions: describeStep(ls.nb.network, s)}
	if p := s.DisplayAndWaitParams; p != nil {
		out.Display = &model.LoginDisplay{Type: string(p.Type), Data: p.Data, ImageURL: p.ImageURL, CanCancel: p.CanCancel}
		if ls.nb.network == "teams" {
			out.HelpURL = teamsCodePage(s.Instructions.Text)
		}
	}
	if p := s.UserInputParams; p != nil {
		for _, f := range p.Fields {
			df := model.LoginField{
				ID: f.ID, Type: string(f.Type), Name: f.Name.Text, Description: f.Description.Text,
				Placeholder: f.Placeholder.Text, DefaultValue: f.DefaultValue, Optional: f.Optional, Pattern: f.Pattern,
			}
			for _, o := range f.Options {
				df.Options = append(df.Options, model.LoginOption{Value: o.Value, Label: o.Label.Text})
			}
			out.Fields = append(out.Fields, df)
		}
	}
	if p := s.CookiesParams; p != nil {
		out.Cookies = &model.LoginCookies{URL: p.URL, UserAgent: p.UserAgent, WaitForURLPattern: p.WaitForURLPattern, ExtractJS: p.ExtractJS}
		for _, f := range p.Fields {
			cf := model.LoginCookieField{ID: f.ID, Required: f.Required}
			for _, src := range f.Sources {
				cf.Sources = append(cf.Sources, model.LoginCookieSource{
					Type: string(src.Type), Name: src.Name, CookieDomain: src.CookieDomain, RequestURLRegex: src.RequestURLRegex,
				})
			}
			out.Cookies.Fields = append(out.Cookies.Fields, cf)
		}
	}
	if p := s.WebAuthnParams; p != nil {
		out.WebAuthn = &model.LoginWebAuthn{URL: p.URL, PublicKey: json.RawMessage(p.PublicKey)}
	}
	if p := s.CompleteParams; p != nil {
		out.Complete = &model.LoginComplete{AccountID: AccountID(ls.nb.network, p.UserLoginID)}
	}
	return out
}
