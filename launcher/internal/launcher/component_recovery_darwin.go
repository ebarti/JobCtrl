//go:build darwin

package launcher

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"

	"github.com/ebarti/jobctrl/launcher/internal/release"
)

const (
	componentRecoveryBackoff          = time.Second
	componentRecoveryReadinessTimeout = 45 * time.Second
	componentRecoveryPending          = "automatic replacement is verifying workspace and readiness"
)

type componentRecovery struct {
	selection      postgresSelection
	databaseID     string
	controllerHash string
	attempted      map[string]bool
}

func newComponentRecovery(ctx launchContext, selection postgresSelection, health apiWorkerHealth, apiPID int) componentRecovery {
	recovery := componentRecovery{selection: selection, attempted: map[string]bool{}}
	// Older payloads can still start. Recovery needs the response identity
	// supplied by the current application and a verified installed selector.
	if health.APIPID == apiPID && sha256Pattern.MatchString(health.DatabaseInstanceID) {
		if digest, err := sha256Path(ctx.Executable); err == nil {
			recovery.databaseID = health.DatabaseInstanceID
			recovery.controllerHash = digest
		}
	}
	return recovery
}

func (r componentRecovery) afterExit(ctx launchContext, state *instanceState, children map[string]*exec.Cmd, exit componentExit, exits chan componentExit, signals <-chan os.Signal) error {
	if r.databaseID == "" || exit.Err == nil || (exit.Name != "api" && exit.Name != "worker") {
		return nil
	}
	if r.attempted[exit.Name] {
		_ = recordRecovery(ctx, exit.Name, "manual Stop/Start required; automatic attempt already used", exit.Err)
		return nil
	}
	r.attempted[exit.Name] = true
	if err := recordRecovery(ctx, exit.Name, "unexpected exit; checking whether recovery is safe", exit.Err); err != nil {
		return nil
	}
	timer := time.NewTimer(componentRecoveryBackoff)
	defer timer.Stop()
	select {
	case <-signals:
		return errStartupInterrupted
	case <-timer.C:
	}
	var replacement *exec.Cmd
	var err error
	controlDeadline := time.Now().Add(3 * time.Second)
	for {
		replacement, err = r.start(ctx, state, exit.Name, signals)
		if !errors.Is(err, ErrLockHeld) || time.Now().After(controlDeadline) {
			break
		}
		timer.Reset(100 * time.Millisecond)
		select {
		case <-signals:
			return errStartupInterrupted
		case <-timer.C:
		}
	}
	if errors.Is(err, errStartupInterrupted) {
		return err
	}
	if err != nil {
		_ = recordRecovery(ctx, exit.Name, "manual Stop/Start required", err)
		return nil
	}
	children[exit.Name] = replacement
	go waitComponent(exit.Name, replacement, exits)
	_, err = waitForAPIWorker(ctx, children["api"], children["worker"], exits, signals, r.databaseID)
	if errors.Is(err, errStartupInterrupted) {
		return err
	}
	if err == nil {
		for _, record := range state.Components {
			if !recordMatchesLiveProcess(record) {
				err = errors.New("a component changed process identity during recovery readiness")
				break
			}
		}
	}
	if err == nil {
		record := state.Components[exit.Name]
		record.ExitError = ""
		state.Components[exit.Name] = record
		if err = writeState(ctx.Instance.StatePath, *state); err == nil {
			_ = recordRecovery(ctx, exit.Name, "replacement ready on the original database", nil)
			return nil
		}
	}
	markStartupComponentExit(state, err)
	record := state.Components[exit.Name]
	cleanup := stopFailedReplacement(exit.Name, record)
	record.ExitError = fmt.Sprintf("automatic recovery did not become ready; run jobctrl stop then jobctrl start: %v", err)
	if cleanup == nil {
		now := time.Now().UTC()
		record.ExitedAt = &now
	} else {
		record.ExitError += "; cleanup could not confirm exit: " + cleanup.Error()
	}
	state.Components[exit.Name] = record
	_ = writeState(ctx.Instance.StatePath, *state)
	_ = recordRecovery(ctx, exit.Name, "manual Stop/Start required", errors.Join(err, cleanup))
	return nil
}

func stopFailedReplacement(name string, record componentRecord) error {
	if !componentMayBeLive(record) {
		return nil
	}
	own, ownErr := processCoalitionIDs(os.Getpid())
	target, targetErr := processCoalitionIDs(record.PID)
	if ownErr != nil || targetErr != nil || own != target {
		return errors.New("replacement execution scope could not be verified; no signal sent")
	}
	return terminateScopedLeader(name, record)
}

func (r componentRecovery) start(ctx launchContext, state *instanceState, name string, signals <-chan os.Signal) (*exec.Cmd, error) {
	store, err := release.Open(ctx.Instance.RuntimeHome)
	if err != nil {
		return nil, fmt.Errorf("open release store: %w", err)
	}
	// A supervisor holds its instance lock for its lifetime. Never wait here
	// for either lock: an update or Stop can be waiting for this supervisor.
	selection, err := store.TrySelectionLock()
	if err != nil {
		return nil, fmt.Errorf("release selection is unavailable: %w", err)
	}
	defer selection.Close()
	control, err := acquireLock(ctx.Instance.ControlPath, true)
	if err != nil {
		return nil, fmt.Errorf("instance control is unavailable: %w", err)
	}
	defer releaseLock(control)
	if err := refusePendingBridgeHandoff(ctx.Instance.RuntimeHome); err != nil {
		return nil, err
	}
	if err := refusePendingSourceMigration(ctx); err != nil {
		return nil, err
	}
	journal, err := store.ReadJournal()
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("read release transition: %w", err)
	}
	if err == nil && journal.Resumable() {
		return nil, errors.New("release transition is unfinished")
	}
	active, err := store.ReadActive()
	if err != nil {
		return nil, fmt.Errorf("read selected release: %w", err)
	}
	if active.Receipt.BuildID != state.BuildID || active.Receipt.ManifestSHA256 != state.ManifestSHA256 {
		return nil, errors.New("active release changed")
	}
	verified, err := verifyInstalledReleaseForExecution(store, active.Receipt)
	if err != nil {
		return nil, fmt.Errorf("verify selected release: %w", err)
	}
	if verified.payloadRoot != ctx.PayloadRoot {
		return nil, errors.New("active payload directory changed")
	}
	selector := filepath.Join(store.Home, "bin", "jobctrl")
	if err := verifyPublicSelector(store.Home, selector, active); err != nil {
		return nil, err
	}
	digest, err := sha256Path(selector)
	if err != nil || digest != r.controllerHash {
		return nil, errors.New("installed selector no longer matches the running controller")
	}
	if componentMayBeLive(state.Components[name]) {
		return nil, errors.New("exited component PID or process group is still present")
	}
	activeDatabase, err := readPostgresSelection(ctx, "active.json")
	if err != nil || activeDatabase != r.selection {
		return nil, errors.New("selected PostgreSQL generation changed or is unavailable")
	}
	postmaster := state.Components["postgres"]
	pid, err := postgresPIDForData(ctx, r.selection.path(ctx))
	if err != nil || pid != postmaster.PID || !recordMatchesLiveProcess(postmaster) {
		return nil, errors.New("the originally owned PostgreSQL postmaster is unavailable")
	}
	if err := r.verifyDatabase(ctx); err != nil {
		return nil, err
	}
	if err := proveRecoveryScope(ctx, *state, name); err != nil {
		return nil, fmt.Errorf("verify native execution scope: %w", err)
	}
	if name == "api" {
		if err := ensureFixedPortsAvailable(ctx.Manifest); err != nil {
			return nil, err
		}
	}
	intent, err := lockStopIntent(ctx.Instance, syscall.LOCK_EX|syscall.LOCK_NB)
	if err != nil {
		return nil, fmt.Errorf("cannot exclude a pending Stop: %w", err)
	}
	defer releaseLock(intent)
	select {
	case <-signals:
		return nil, errStartupInterrupted
	default:
	}
	return startComponent(ctx, state, name, componentRecoveryPending)
}

const recoveryDatabaseProbe = `import sys
from jobctrl.app.database import Database
identity = Database.probe(sys.argv[1])
if identity is None or identity['state'] != 'active':
    raise SystemExit(1)
print(identity['databaseInstanceId'])
`

func (r componentRecovery) verifyDatabase(ctx launchContext) error {
	timeout, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out := &boundedProbeOutput{}
	probe := payloadCommandContext(timeout, ctx.Environment, migrationPython(ctx),
		"-I", "-B", "-c", recoveryDatabaseProbe, ctx.Instance.StateDir)
	probe.Dir, probe.Stdout = ctx.Instance.StateDir, out
	if err := probe.Run(); err != nil || out.String() != r.databaseID {
		return errors.New("read-only probe could not verify the original PostgreSQL database identity")
	}
	return nil
}

func proveRecoveryScope(ctx launchContext, state instanceState, failed string) error {
	owned, err := authenticatedOwnedExecution(ctx)
	if err != nil || !owned {
		return errors.New("the supervisor's native execution scope is unavailable")
	}
	scopes, err := readOwnedExecutionScopes(ctx)
	if err != nil {
		return err
	}
	for _, scope := range scopes {
		if scope.ID == state.ExecutionScopeID {
			return scopeHasOnlySurvivingTrees(ctx, state, failed, scope)
		}
	}
	return errors.New("the supervisor's native execution receipt is unavailable")
}

func scopeHasOnlySurvivingTrees(ctx launchContext, state instanceState, failed string, scope executionScope) error {
	for sample := 0; sample < 3; sample++ {
		before, err := coalitionTaskCounts(scope.CoalitionIDs[0])
		if err != nil {
			return fmt.Errorf("read native task counts: %w", err)
		}
		members, _, _, _ := executionProcessInventory(scopedProcessIDs, processCoalitionIDs)
		after, err := coalitionTaskCounts(scope.CoalitionIDs[0])
		if err != nil {
			return fmt.Errorf("recheck native task counts: %w", err)
		}
		live := make(map[int]ownedProcess)
		for _, member := range members {
			if member.CoalitionIDs == scope.CoalitionIDs {
				live[member.PID] = member
			}
		}
		// The native inventory omits the inspecting supervisor itself.
		if before == after && after[0]-after[1] == uint64(len(live)+1) {
			return checkRecoveryTrees(ctx, state, failed, scope, live)
		}
		if sample < 2 {
			time.Sleep(25 * time.Millisecond)
		}
	}
	return errors.New("the native runtime process census changed during recovery authorization")
}

func checkRecoveryTrees(ctx launchContext, state instanceState, failed string, scope executionScope, live map[int]ownedProcess) error {
	roots := map[int]bool{}
	for name, record := range state.Components {
		if name == failed {
			continue
		}
		member, exists := live[record.PID]
		if !exists || member.ParentPID != os.Getpid() || member.Identity != record.StartIdentity || !recordMatchesLiveProcess(record) || record.ExitError != "" {
			return fmt.Errorf("the original %s process is unavailable", name)
		}
		roots[record.PID] = true
	}
	// The helper and startup parent are excluded only on exact identity. Their
	// descendants are not automatically allowed into a surviving tree.
	if transport, present := live[scope.RootPID]; present && transport.Identity == scope.RootIdentity {
		delete(live, scope.RootPID)
	}
	parent, err := currentScopeWaitingParent(ctx, scope)
	if err != nil {
		return fmt.Errorf("inspect the startup transport: %w", err)
	}
	if live[parent.PID] == parent && parent.PID != 0 {
		delete(live, parent.PID)
	}
	for _, member := range live {
		pid := member.PID
		for steps := 0; !roots[pid] && steps < len(live); steps++ {
			if process, present := live[pid]; present {
				pid = process.ParentPID
			} else {
				break
			}
		}
		if !roots[pid] {
			return errors.New("an unassigned process remains in the native execution scope")
		}
	}
	return nil
}

func recordRecovery(ctx launchContext, name, message string, cause error) error {
	log, err := os.OpenFile(filepath.Join(ctx.Instance.LogDir, "supervisor.log"),
		os.O_CREATE|os.O_APPEND|os.O_WRONLY|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer log.Close()
	if cause == nil {
		_, err = fmt.Fprintf(log, "%s %s: %s\n", time.Now().UTC().Format(time.RFC3339), name, message)
	} else {
		_, err = fmt.Fprintf(log, "%s %s: %s: %v\n", time.Now().UTC().Format(time.RFC3339), name, message, cause)
	}
	return errors.Join(err, log.Sync())
}
