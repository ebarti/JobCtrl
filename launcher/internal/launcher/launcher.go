// Package launcher owns the installed JobCtrl process boundary. It deliberately
// has no domain logic: it validates payload metadata, manages bundled processes,
// and transparently dispatches the embedded Python CLI.
package launcher

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	pathpkg "path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/ebarti/jobctrl/launcher/internal/release"
)

var (
	sha256Pattern        = regexp.MustCompile(`^[a-f0-9]{64}$`)
	componentIDPattern   = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,63}$`)
	buildIDPattern       = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z._-]{7,127}$`)
	semverPattern        = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$`)
	minimumOSPattern     = regexp.MustCompile(`^[0-9]+(?:\.[0-9]+){1,2}$`)
	requiredComponentIDs = []string{"jobctrl-launcher", "jobctrl-web", "jobctrl-worker", "node-runtime", "python-runtime"}
)

const (
	launcherProtocol         = 2
	stateSchemaVersion       = 1
	logLineLimit             = 200
	startupTimeout           = 30 * time.Second
	postgresProbeTimeout     = 3 * time.Second
	postgresProbeOutputLimit = 16 << 10
	// Detached start spans database bootstrap, optional import,
	// then API/worker. The parent must not kill a supervisor that is still
	// within those valid phase deadlines.
	detachedStartupTimeout = 2 * time.Hour // Initial verified imports can exceed ordinary service startup deadlines.
	shutdownTimeout        = 5 * time.Second
	// API shutdown may spend up to 30 seconds closing requests and another 30
	// seconds draining RPC children. Allow that sequence to complete before
	// falling back to the recorded-group termination policy.
	cooperativeShutdownTimeout = 65 * time.Second
	// The supervisor drains API and worker sequentially, then PostgreSQL. Do not
	// race that cleanup by signaling the components from another controller.
	supervisorShutdownTimeout = 3 * time.Minute
)

// Overridden only by an explicitly compiled local qualification binary.
var manifestAPIPort = "8766"

var (
	errUntrackedOwnership  = errors.New("this legacy runtime has no durable child-ownership record; recorded processes were checked, but cleanup cannot certify already-detached children. Automatic recovery is unavailable; keep the runtime registry and workspace intact and seek support")
	ErrAlreadyRunning      = errors.New("an active JobCtrl instance already owns this state directory")
	ErrPortInUse           = errors.New("a required fixed loopback port is already in use")
	ErrLockHeld            = errors.New("the JobCtrl instance lock is held")
	errStartupInterrupted  = errors.New("supervisor startup interrupted")
	errOwnershipInspection = errors.New("cannot verify JobCtrl process ownership")
)

type commandSpec struct {
	Name       string   `json:"name"`
	Executable string   `json:"executable"`
	Arguments  []string `json:"arguments"`
}

type runtimeManifest struct {
	SchemaVersion    int `json:"schemaVersion"`
	LauncherProtocol int `json:"launcherProtocol"`
	Ports            struct {
		TemporalGRPC int `json:"temporalGrpc,omitempty"`
		TemporalUI   int `json:"temporalUi,omitempty"`
		API          int `json:"api"`
	} `json:"ports"`
	Components []commandSpec `json:"components"`
	Health     struct {
		PostgreSQL commandSpec `json:"postgres"`
		Temporal   struct {
			Component string   `json:"component"`
			Arguments []string `json:"arguments"`
		} `json:"temporal"`
		API struct {
			Path                 string `json:"path"`
			RequireWorkerHealthy bool   `json:"requireWorkerHealthy"`
			RequireWorkerPID     bool   `json:"requireWorkerPid"`
		} `json:"api"`
	} `json:"health"`
}

// This is the full v1 public envelope shape. Strict decoding means a launcher
// never makes a permissive map-shaped assumption about a signed artifact.
type distributionManifest struct {
	SchemaVersion   int    `json:"schemaVersion"`
	AppVersion      string `json:"appVersion"`
	BuildID         string `json:"buildId"`
	ReleaseChannel  string `json:"releaseChannel"`
	SourceDateEpoch int64  `json:"sourceDateEpoch"`
	Platform        struct {
		ID               string `json:"id"`
		OS               string `json:"os"`
		Arch             string `json:"arch"`
		MinimumOSVersion string `json:"minimumOsVersion"`
	} `json:"platform"`
	LauncherCompatibility struct {
		Minimum int `json:"minimum"`
		Maximum int `json:"maximum"`
	} `json:"launcherCompatibility"`
	Components []struct {
		ID             string `json:"id"`
		Classification string `json:"classification"`
		Version        string `json:"version"`
		Owner          string `json:"owner"`
		Source         string `json:"source"`
		License        string `json:"license"`
		Redistribution string `json:"redistribution"`
		Path           string `json:"path"`
		SHA256         string `json:"sha256"`
		SizeBytes      int64  `json:"sizeBytes"`
		Required       bool   `json:"required"`
	} `json:"components"`
	Capabilities []struct {
		ID             string   `json:"id"`
		DefaultEnabled bool     `json:"defaultEnabled"`
		ComponentIDs   []string `json:"componentIds"`
	} `json:"capabilities"`
	Files []struct {
		Type      string `json:"type"`
		Path      string `json:"path"`
		SHA256    string `json:"sha256,omitempty"`
		Target    string `json:"target,omitempty"`
		SizeBytes int64  `json:"sizeBytes"`
		Mode      string `json:"mode,omitempty"`
	} `json:"files"`
	Signing struct {
		ManifestAlgorithm string `json:"manifestAlgorithm"`
		ManifestKeyID     string `json:"manifestKeyId"`
		CodeSigning       string `json:"codeSigning"`
		Notarized         bool   `json:"notarized"`
	} `json:"signing"`
}

type manifestSignature struct {
	SchemaVersion     int     `json:"schemaVersion"`
	Status            string  `json:"status"`
	ManifestAlgorithm string  `json:"manifestAlgorithm"`
	ManifestKeyID     string  `json:"manifestKeyId"`
	Signature         *string `json:"signature"`
	Promotable        bool    `json:"promotable"`
}

type selectorReceipt struct {
	SchemaVersion    int    `json:"schemaVersion"`
	BuildID          string `json:"buildId"`
	Channel          string `json:"channel"`
	Sequence         int64  `json:"sequence"`
	ArtifactSHA256   string `json:"artifactSha256"`
	ManifestSHA256   string `json:"manifestSha256"`
	DescriptorSHA256 string `json:"descriptorSha256"`
	PolicySHA256     string `json:"policySha256,omitempty"`
	DescriptorURL    string `json:"descriptorUrl"`
	InstalledAt      string `json:"installedAt"`
	Source           string `json:"source,omitempty"`
}

// DistributionManifest is the native release-payload contract shared by the
// installed launcher and the acquisition installer.  It intentionally remains
// here instead of a JS/Python implementation: a downloaded payload is never
// trusted until this Go verifier has authenticated and walked it.
type DistributionManifest = distributionManifest

// DistributionTrust controls the one narrow local-development escape hatch.
// Network and stable callers must leave AllowUnsignedLocal false and provide
// the public keys authorized for their descriptor's manifestKeyId.
type DistributionTrust struct {
	PublicKeys         map[string]ed25519.PublicKey
	AllowUnsignedLocal bool
	ExpectedChannel    string
}

// AcquisitionPolicy is derived only from immutable build-time inputs. The
// installer receives it from the launcher package so a signed release binary
// cannot opt itself into the contributor-only unsigned-local route.
type AcquisitionPolicy struct {
	ExpectedChannel    string
	AllowUnsignedLocal bool
	AllowNetwork       bool
}

// releaseTrustKeyBase64 is deliberately empty in source. P6 injects the
// protected release public key with -ldflags; a missing or malformed value is
// a fail-closed condition for signed releases. Tests inject a fixed public key
// through DistributionTrust instead of changing this package variable.
var releaseTrustKeyBase64 string

// releaseChannel is injected alongside releaseTrustKeyBase64 for a signed
// launcher build. Leaving it at local keeps contributor fixtures usable, but a
// non-empty release key with any other value is a fail-closed configuration.
var releaseChannel = "local"

// AcquisitionBuildPolicy returns the sole acquisition policy permitted by the
// compiled launcher. P6 injects both releaseChannel and the release key; a
// partial or contradictory injection fails closed.
func AcquisitionBuildPolicy() (AcquisitionPolicy, error) {
	keys := embeddedReleaseTrust()
	if releaseChannel == "local" && len(keys) == 0 {
		return AcquisitionPolicy{ExpectedChannel: "local", AllowUnsignedLocal: true}, nil
	}
	if (releaseChannel == "stable" || releaseChannel == "prerelease") && len(keys) > 0 {
		return AcquisitionPolicy{ExpectedChannel: releaseChannel, AllowNetwork: true}, nil
	}
	return AcquisitionPolicy{}, errors.New("invalid compiled release acquisition policy")
}

type componentRecord struct {
	PID           int        `json:"pid"`
	PGID          int        `json:"pgid"`
	StartIdentity string     `json:"startIdentity"`
	Executable    string     `json:"executable"`
	StartedAt     time.Time  `json:"startedAt"`
	LogPath       string     `json:"logPath"`
	ExitedAt      *time.Time `json:"exitedAt,omitempty"`
	ExitError     string     `json:"exitError,omitempty"`
}

type instanceState struct {
	SchemaVersion     int                        `json:"schemaVersion"`
	InstanceID        string                     `json:"instanceId"`
	CanonicalStateDir string                     `json:"canonicalStateDir"`
	PayloadRoot       string                     `json:"payloadRoot"`
	BuildID           string                     `json:"buildId"`
	ManifestSHA256    string                     `json:"manifestSha256"`
	Ports             runtimePorts               `json:"ports"`
	StartedAt         time.Time                  `json:"startedAt"`
	StoppedAt         *time.Time                 `json:"stoppedAt,omitempty"`
	ExecutionScopeID  string                     `json:"executionScopeId,omitempty"`
	OwnershipVerified bool                       `json:"ownershipVerified,omitempty"`
	Supervisor        componentRecord            `json:"supervisor"`
	Components        map[string]componentRecord `json:"components"`
}

type runtimePorts struct {
	TemporalGRPC int `json:"temporalGrpc,omitempty"`
	TemporalUI   int `json:"temporalUi,omitempty"`
	API          int `json:"api"`
}

type instance struct {
	RuntimeHome string
	StateDir    string
	ID          string
	Dir         string
	LockPath    string
	ControlPath string
	StatePath   string
	LogDir      string
}
type launchContext struct {
	Executable   string
	PayloadRoot  string
	Manifest     runtimeManifest
	Distribution distributionManifest
	Instance     instance
	Environment  []string
	selection    *release.Lock
	SourcePython string
	PostgresData string
}
type readyMessage struct {
	Error string `json:"error,omitempty"`
}
type processIdentityReader func(int) (string, error)
type groupSignaler func(int, syscall.Signal) error

var readProcessIdentity processIdentityReader = processStartIdentity
var readProcessExecutable processIdentityReader = processExecutable
var signalProcessGroup groupSignaler = func(pgid int, signal syscall.Signal) error { return syscall.Kill(-pgid, signal) }
var openBrowser = func(url string) error { return exec.Command("/usr/bin/open", url).Run() }
var postgresHealthProbe = probePostgres
var startCommand = executeStart
var ownedExecutionRunner = runInOwnedExecution
var stopCompletionCheckpoint func(string) error

// Run is the only public CLI entrypoint. __supervise is reachable only through
// the re-exec made by `jobctrl start`.
func Run(executable string, args, inheritedEnv []string, stdout, stderr io.Writer) error {
	if handled, err := ownedExecutionHelper(args); handled {
		return err
	}
	runtimeHome, err := runtimeHomeFromEnv(inheritedEnv)
	if err != nil {
		return err
	}
	if err := refusePendingBridgeHandoff(runtimeHome); err != nil {
		return err
	}
	if len(args) == 1 && args[0] == "update" && environmentMap(inheritedEnv)["JOBCTRL_TRANSITION_TARGET"] == "" {
		if handled, err := resumeForwardUpdate(inheritedEnv, stdout); handled {
			return err
		}
	}
	if len(args) == 1 && args[0] == "stop" {
		if handled, err := stopForwardUpdate(inheritedEnv, stdout); handled {
			return err
		}
		// Verifying a full signed payload can outlast the recovery backoff.
		// Announce Stop now, without taking control or authorizing any signal.
		inst, err := resolveInstance(inheritedEnv)
		if err != nil {
			return err
		}
		intent, err := lockStopIntent(inst, syscall.LOCK_SH)
		if err != nil {
			return fmt.Errorf("announce Stop: %w", err)
		}
		defer releaseLock(intent)
	}
	if err := refuseUnfinishedForwardUpdate(runtimeHome, args, inheritedEnv); err != nil {
		return err
	}
	if handled, stopErr := stopUnsafeActiveBeforePrepare(executable, args, inheritedEnv); handled {
		return stopErr
	}
	if handled, uninstallErr := uninstallUnsafeActiveBeforePrepare(args, inheritedEnv, stdout); handled {
		return uninstallErr
	}
	if bootstrapped, bootstrapErr := maybeHomebrewBootstrap(executable, args, inheritedEnv, stdout, stderr); bootstrapped {
		return bootstrapErr
	}
	ctx, err := prepare(executable, inheritedEnv)
	if err != nil {
		return err
	}
	defer func() { _ = ctx.selection.Close() }()
	if !usesPythonApplication(ctx.Manifest) && !historicalInspectionCommand(args) {
		return errors.New("this launcher executes only the Python application; preserve the previous workspace and use explicit Profile-only transfer into a fresh target")
	}
	// A source migration is resumed by its source controller. Product commands
	// must not start another writer while that recovery record is present.
	if len(args) == 0 || (args[0] != "stop" && args[0] != "status" && args[0] != "logs" && args[0] != "version" && args[0] != "help" && args[0] != "--help") {
		if err := refusePendingSourceMigration(ctx); err != nil {
			return err
		}
	}
	if err := refusePendingBridgeHandoff(ctx.Instance.RuntimeHome); err != nil {
		return err
	}
	if store, storeErr := release.Open(ctx.Instance.RuntimeHome); storeErr == nil {
		if journal, journalErr := store.ReadJournal(); journalErr == nil && journal.Resumable() && !transitionRecoveryCommand(args) && !authenticatedTransitionStartup(ctx, args) {
			if transitionRecoveryUnavailable(journal) {
				return fmt.Errorf("unfinished %s transition at %s; automatic recovery is unavailable and commands remain blocked; preserve the live databases and transition journal", journal.Operation, journal.State)
			}
			return fmt.Errorf("unfinished %s transition at %s; run `jobctrl rollback` to recover before starting or dispatching commands", journal.Operation, journal.State)
		} else if journalErr != nil && !errors.Is(journalErr, os.ErrNotExist) {
			return fmt.Errorf("read release transition journal: %w", journalErr)
		}
	}
	if len(args) > 0 && (args[0] == applyExecutionArgument || args[0] == applyWorkerArgument) && usesPythonApplication(ctx.Manifest) {
		return errors.New("the retired Apply worker entrypoint is unavailable; use the reviewed Python application action")
	}
	if len(args) > 0 && args[0] == applyExecutionArgument {
		if len(args) != 1 {
			return errors.New("invalid private Apply execution arguments")
		}
		// Each activity receives its own existing OS execution boundary, even
		// when invoked by a worker in the long-lived supervisor's scope.
		return ownedExecutionRunner(ctx, []string{applyWorkerArgument}, stdout, stderr)
	}
	if len(args) > 0 && args[0] == applyWorkerArgument {
		if len(args) != 1 {
			return errors.New("invalid private Apply worker arguments")
		}
		values := environmentMap(ctx.Environment)
		if values[applyExecutionVariable] == "" || values[applyExecutionVariable] != values[executionScopeVariable] {
			return errors.New("Apply worker requires its dedicated native execution")
		}
		owned, err := authenticatedApplyExecution(ctx)
		if err != nil || !owned {
			return errors.Join(errors.New("Apply worker requires an authenticated native execution"), err)
		}
		return dispatchApplyWorker(ctx)
	}
	if commandRequiresOwnedExecution(args) {
		owned, err := authenticatedOwnedExecution(ctx)
		if err != nil {
			return err
		}
		if !owned {
			return ownedExecutionRunner(ctx, args, stdout, stderr)
		}
	}
	if len(args) > 0 && args[0] == "__supervise" {
		return supervise(ctx, readyWriterFromEnv(inheritedEnv))
	}
	return dispatchCommand(ctx, args, stdout, stderr)
}

// Later protected milestones cannot use the early bridge cancellation path.
// Legacy journals have the same ambiguity once a paired backup or activation
// may have occurred, even though they lack the preservation flag.
func transitionRecoveryUnavailable(journal release.Journal) bool {
	switch journal.State {
	case release.MetadataVerified, release.ReleaseCommitted, release.SelectorHandoffPending, release.SelectorReplaced:
		return false
	case release.PairBackedUp, release.PolicyPending, release.MigrationCandidateReady,
		release.MigrationActivated, release.CandidateStarting, release.CandidateHealthy, release.PolicyFinalized:
		return true
	case release.RollbackRestoring:
		return journal.PreserveLiveOnFailure || journal.BackupID != "" || journal.TargetBackupID != ""
	default:
		return journal.PreserveLiveOnFailure
	}
}

// Control/read-only commands run outside the runtime's execution boundary.
// PostgreSQL status probes acquire their own short-lived durable OS scope.
// Every public entry that can leave runtime children gets a durable OS scope.
func commandRequiresOwnedExecution(args []string) bool {
	if len(args) == 0 {
		return false
	}
	switch args[0] {
	case "start", "dev", "__supervise":
		return true
	case "status":
		return len(args) == 2 && args[1] == "--pipeline"
	case "help", "--help", "-h", "stop", "logs", "open", "version", "update", "rollback", "backup", "uninstall":
		return false
	default:
		return true
	}
}

func transitionRecoveryCommand(args []string) bool {
	return len(args) > 0 && (args[0] == "rollback" || args[0] == "uninstall")
}

func authenticatedTransitionStartup(ctx launchContext, args []string) bool {
	starting := len(args) == 2 && args[0] == "start" && args[1] == "--no-open"
	supervising := len(args) == 1 && args[0] == "__supervise"
	if !starting && !supervising {
		return false
	}
	if environmentMap(ctx.Environment)["JOBCTRL_TRANSITION_TARGET"] != "" {
		// prepare already authenticated the controller bytes and complete target
		// tree. Revalidate the live journal/receipt here without hashing the full
		// distribution again at every dispatch and migration boundary.
		if !sameExecutable(ctx.Executable, filepath.Join(ctx.Instance.RuntimeHome, "bin", "jobctrl")) || environmentMap(ctx.Environment)["JOBCTRL_TRANSITION_TARGET"] != ctx.Distribution.BuildID {
			return false
		}
		return verifyDirectTransitionExecution(ctx.PayloadRoot, ctx.Distribution, ctx.Environment) == nil
	}
	executable, err := filepath.EvalSymlinks(ctx.Executable)
	root, rootErr := filepath.EvalSymlinks(ctx.PayloadRoot)
	if err != nil || rootErr != nil || executable != filepath.Join(root, "launcher", "jobctrl") {
		return false
	}
	// Internal readiness starts are the work that completes the journal. Bind
	// the exception to its current state, release and immutable manifest again;
	// neither a public selector nor an environment flag alone grants access.
	return verifyDirectTransitionExecution(ctx.PayloadRoot, ctx.Distribution, ctx.Environment) == nil
}

// dispatchCommand keeps the one-release dev compatibility alias on the exact
// same native start path. It exists separately from Run so that its routing
// contract can be regression-tested without starting a runtime.
func dispatchCommand(ctx launchContext, args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" || args[0] == "help" {
		printHelp(stdout)
		return nil
	}
	switch args[0] {
	case "credentials":
		if len(args) >= 2 && args[1] == "migrate" && !(len(args) == 3 && args[2] == "--help") {
			return migrateStoppedCredentials(ctx, args[2:], stdout, stderr)
		}
		return dispatchPython(ctx, args)
	case "start":
		return startCommand(ctx, args[1:], stdout)
	case "dev":
		if _, err := fmt.Fprintln(stderr, "jobctrl: 'dev' is deprecated; use 'jobctrl start'"); err != nil {
			return err
		}
		return startCommand(ctx, args[1:], stdout)
	case "stop":
		if len(args) != 1 {
			return errors.New("usage: jobctrl stop")
		}
		return stop(ctx)
	case "status":
		if len(args) == 2 && args[1] == "--pipeline" {
			return dispatchPython(ctx, []string{"pipeline-status"})
		}
		jsonOutput, err := parseStatusArgs(args[1:])
		if err != nil {
			return err
		}
		return status(ctx, stdout, jsonOutput)
	case "logs":
		return logs(ctx, args[1:], stdout)
	case "open":
		if len(args) != 1 {
			return errors.New("usage: jobctrl open")
		}
		return openURL(ctx)
	case "version":
		jsonOutput, err := parseVersionArgs(args[1:])
		if err != nil {
			return err
		}
		return version(ctx, stdout, jsonOutput)
	case "update":
		return update(ctx, args[1:], stdout)
	case "rollback":
		return rollback(ctx, args[1:], stdout)
	case "backup":
		return backup(ctx, args[1:], stdout)
	case "uninstall":
		return uninstall(ctx, args[1:], stdout)
	default:
		return dispatchPython(ctx, args)
	}
}

func executeStart(ctx launchContext, args []string, stdout io.Writer) error {
	if !usesPythonApplication(ctx.Manifest) || ctx.Manifest.SchemaVersion != 2 {
		return errors.New("the retired application runtime cannot be started by this launcher")
	}
	foreground, noOpen, err := parseStartArgs(args)
	if err != nil {
		return err
	}
	if err := refusePendingSourceMigration(ctx); err != nil {
		return err
	}
	if err := checkDatabasePublication(filepath.Join(ctx.Instance.StateDir, "jobctrl.db")); err != nil {
		return err
	}
	if err := requireLegacySourceOwnership(ctx); err != nil {
		return err
	}
	if err := checkStartSchemaVersion(ctx); err != nil {
		return err
	}
	if foreground {
		return supervise(ctx, nil)
	}
	if err := startDetached(ctx); err != nil {
		return err
	}
	if !noOpen {
		return openURL(ctx)
	}
	_, err = fmt.Fprintf(stdout, "JobCtrl is ready at http://127.0.0.1:%d\n", ctx.Manifest.Ports.API)
	return err
}

// An installed build must explain a version mismatch before a worker exit can
// hide its cause. Normal release updates perform the migration before start.
func checkStartSchemaVersion(ctx launchContext) error {
	if !usesPythonApplication(ctx.Manifest) || ctx.Manifest.SchemaVersion != 2 {
		return errors.New("the selected payload does not implement the Python application")
	}
	return checkPythonApplicationWorkspace(ctx)
}

func ExitCode(err error) int {
	if err == nil {
		return 0
	}
	var status interface{ ExitCode() int }
	if errors.As(err, &status) {
		return status.ExitCode()
	}
	if errors.Is(err, ErrAlreadyRunning) || errors.Is(err, ErrLockHeld) {
		return 75
	}
	if errors.Is(err, ErrPortInUse) {
		return 69
	}
	return 1
}

// The internal Apply controller reserves one status for an authenticated
// helper's bounded inspection failure. Ordinary child and startup failures
// all use a different status, so they cannot impersonate that category.
func ExitCodeForCommand(err error, args []string) int {
	if err == nil {
		return 0
	}
	if len(args) == 1 && args[0] == "__apply-execution" {
		var reason interface{ ApplyCleanupCategory() string }
		if errors.As(err, &reason) && reason.ApplyCleanupCategory() == "inspection_denied" {
			return 211
		}
		return 1
	}
	return ExitCode(err)
}
func printHelp(out io.Writer) {
	fmt.Fprint(out, "JobCtrl bundled launcher\n\nUsage:\n  jobctrl start [--no-open] [--foreground]\n  jobctrl dev [--no-open] [--foreground]  (deprecated alias for start)\n  jobctrl stop\n  jobctrl status [--pipeline] [--json]\n  jobctrl logs [postgres|worker|api|supervisor]\n  jobctrl open\n  jobctrl version [--json]\n  jobctrl update\n  jobctrl rollback [--to BUILD_ID]\n  jobctrl backup [--output DIRECTORY]\n  jobctrl uninstall [--remove-data]\n  jobctrl pipeline-status\n  jobctrl <Python domain command>\n")
}
func parseStartArgs(args []string) (foreground, noOpen bool, err error) {
	for _, arg := range args {
		switch arg {
		case "--foreground":
			foreground = true
		case "--no-open":
			noOpen = true
		default:
			return false, false, fmt.Errorf("unknown start option %q", arg)
		}
	}
	return
}
func parseStatusArgs(args []string) (bool, error) {
	if len(args) == 0 {
		return false, nil
	}
	if len(args) == 1 && args[0] == "--json" {
		return true, nil
	}
	return false, errors.New("usage: jobctrl status [--pipeline] [--json]")
}
func parseVersionArgs(args []string) (bool, error) {
	if len(args) == 0 {
		return false, nil
	}
	if len(args) == 1 && args[0] == "--json" {
		return true, nil
	}
	return false, errors.New("usage: jobctrl version [--json]")
}

func prepare(executable string, inheritedEnv []string) (launchContext, error) {
	payloadRoot, receipt, selection, err := locatePayloadRootLocked(executable, inheritedEnv)
	if err != nil {
		return launchContext{}, err
	}
	keepSelection := false
	defer func() {
		if !keepSelection && selection != nil {
			_ = selection.Close()
		}
	}()
	distribution, err := loadAndVerifyDistributionManifest(payloadRoot)
	if err != nil {
		return launchContext{}, err
	}
	if receipt == nil && distribution.ReleaseChannel != "local" {
		if err := verifyDirectTransitionExecution(payloadRoot, distribution, inheritedEnv); err != nil {
			return launchContext{}, err
		}
	}
	if receipt != nil {
		if err := verifySelectorReceipt(payloadRoot, distribution, *receipt); err != nil {
			return launchContext{}, err
		}
	}
	manifest, err := loadRuntimeManifest(filepath.Join(payloadRoot, "launcher", "runtime-manifest.json"))
	if err != nil {
		return launchContext{}, err
	}
	if distribution.LauncherCompatibility.Minimum > launcherProtocol || distribution.LauncherCompatibility.Maximum < launcherProtocol {
		return launchContext{}, fmt.Errorf("payload supports launcher protocol %d-%d, this launcher is protocol %d", distribution.LauncherCompatibility.Minimum, distribution.LauncherCompatibility.Maximum, launcherProtocol)
	}
	inst, err := resolveInstance(inheritedEnv)
	if err != nil {
		return launchContext{}, err
	}
	keepSelection = true
	return launchContext{Executable: executable, PayloadRoot: payloadRoot, Manifest: manifest, Distribution: distribution, Instance: inst, Environment: childEnvironment(inheritedEnv, payloadRoot, inst.StateDir, manifest), selection: selection}, nil
}

// Stable and prerelease payload launchers are never a second public command
// surface. They may execute only from a durable, authenticated transition
// journal; local standalone fixtures retain their contributor-only direct
// invocation path.
func verifyDirectTransitionExecution(payloadRoot string, distribution distributionManifest, env []string) error {
	values := environmentMap(env)
	journalID := values["JOBCTRL_TRANSITION_JOURNAL"]
	if journalID == "" {
		return errors.New("signed payload launchers may execute only through the authenticated public selector")
	}
	home, err := runtimeHomeFromEnv(env)
	if err != nil {
		return err
	}
	store, err := release.Open(home)
	if err != nil {
		return err
	}
	journal, err := store.ReadJournal()
	if err != nil || journal.ID != journalID {
		return errors.New("payload transition authorization does not match a durable journal")
	}
	var expected *release.Receipt
	switch journal.State {
	case release.CandidateStarting:
		expected = journal.Candidate
	case release.RollbackRestoring:
		expected = journal.Old
	default:
		return errors.New("payload transition authorization is not in an executable state")
	}
	if expected == nil || expected.BuildID != distribution.BuildID || expected.Channel != distribution.ReleaseChannel {
		return errors.New("payload does not match authorized transition release")
	}
	if err := store.Permit(*expected); err != nil {
		return fmt.Errorf("authorized transition release is no longer permitted: %w", err)
	}
	digest, err := sha256Path(filepath.Join(payloadRoot, "manifest.json"))
	if err != nil || digest != expected.ManifestSHA256 {
		return errors.New("authorized transition manifest differs from immutable receipt")
	}
	return nil
}

// locatePayloadRoot is retained as an inspection-compatible seam. The actual
// launcher holds the selection lock through its start/readiness boundary.
func locatePayloadRoot(executable string, inheritedEnv []string) (string, *selectorReceipt, error) {
	payload, receipt, lock, err := locatePayloadRootLocked(executable, inheritedEnv)
	if lock != nil {
		_ = lock.Close()
	}
	return payload, receipt, err
}

func locatePayloadRootLocked(executable string, inheritedEnv []string) (string, *selectorReceipt, *release.Lock, error) {
	path, err := filepath.EvalSymlinks(executable)
	if err != nil {
		return "", nil, nil, fmt.Errorf("resolve launcher executable: %w", err)
	}
	path, err = filepath.Abs(path)
	if err != nil {
		return "", nil, nil, err
	}
	if environmentMap(inheritedEnv)["JOBCTRL_TRANSITION_TARGET"] != "" {
		root, receipt, err := transitionSelectorPayload(path, inheritedEnv)
		return root, receipt, nil, err
	}
	if filepath.Base(path) == "jobctrl" && filepath.Base(filepath.Dir(path)) == "launcher" {
		return filepath.Dir(filepath.Dir(path)), nil, nil, nil
	}
	values := environmentMap(inheritedEnv)
	home := values["JOBCTRL_RUNTIME_HOME"]
	if home == "" {
		if values["HOME"] == "" {
			return "", nil, nil, errors.New("HOME is required to resolve the installed JobCtrl selector")
		}
		home = filepath.Join(values["HOME"], "Library", "Application Support", "JobCtrl")
	}
	home, err = filepath.Abs(home)
	if err != nil {
		return "", nil, nil, err
	}
	store, err := release.Open(home)
	if err != nil {
		return "", nil, nil, fmt.Errorf("open JobCtrl release store: %w", err)
	}
	// Open has already rejected a symlinked management root. Canonicalizing now
	// also normalizes macOS's system /var -> /private/var alias before comparing
	// the kernel executable path with the stable selector path.
	home, err = filepath.EvalSymlinks(store.Home)
	if err != nil {
		return "", nil, nil, fmt.Errorf("canonicalize JobCtrl runtime home: %w", err)
	}
	store.Home = home
	lock, err := store.SelectionLock(false)
	if err != nil {
		return "", nil, nil, fmt.Errorf("acquire release selection lock: %w", err)
	}
	fail := func(cause error) (string, *selectorReceipt, *release.Lock, error) {
		_ = lock.Close()
		return "", nil, nil, cause
	}
	if err := refusePendingBridgeHandoff(home); err != nil {
		return fail(err)
	}
	selector := filepath.Join(home, "bin", "jobctrl")
	if path != selector {
		return fail(fmt.Errorf("launcher must be installed as <payload>/launcher/jobctrl or the JobCtrl runtime selector, got %q", path))
	}
	active, err := store.ReadActive()
	hasActiveRecord := err == nil
	if err != nil {
		// A P4 store has no active record. Read its legacy receipt only as a
		// one-time migration source; P5 never uses it as a selector pointer.
		var legacy selectorReceipt
		if legacyErr := decodeStrictRegular(filepath.Join(home, "current.json"), &legacy); legacyErr != nil {
			return fail(fmt.Errorf("read installed JobCtrl selector: %w", err))
		}
		active = release.Active{SchemaVersion: 1, Generation: 1, Receipt: release.Receipt{SchemaVersion: legacy.SchemaVersion, BuildID: legacy.BuildID, Channel: legacy.Channel, Sequence: uint64(legacy.Sequence), ArtifactSHA256: legacy.ArtifactSHA256, ManifestSHA256: legacy.ManifestSHA256, DescriptorSHA256: legacy.DescriptorSHA256, PolicySHA256: legacy.PolicySHA256, DescriptorURL: legacy.DescriptorURL, InstalledAt: legacy.InstalledAt}, SelectorBuildID: legacy.BuildID, Acquisition: legacy.Source}
	}
	current := selectorReceipt{SchemaVersion: active.Receipt.SchemaVersion, BuildID: active.Receipt.BuildID, Channel: active.Receipt.Channel, Sequence: int64(active.Receipt.Sequence), ArtifactSHA256: active.Receipt.ArtifactSHA256, ManifestSHA256: active.Receipt.ManifestSHA256, DescriptorSHA256: active.Receipt.DescriptorSHA256, PolicySHA256: active.Receipt.PolicySHA256, DescriptorURL: active.Receipt.DescriptorURL, InstalledAt: active.Receipt.InstalledAt}
	if err := store.Permit(active.Receipt); err != nil {
		return fail(fmt.Errorf("active release is no longer safe to launch: %w", err))
	}
	if hasActiveRecord {
		if _, verifyErr := verifyInstalledReleaseForExecution(store, active.Receipt); verifyErr != nil {
			return fail(fmt.Errorf("active release immutable evidence is not executable: %w", verifyErr))
		}
	}
	versionValid := (current.SchemaVersion == 1 && current.PolicySHA256 == "") || (current.SchemaVersion == 2 && sha256Pattern.MatchString(current.PolicySHA256))
	if !versionValid || !buildIDPattern.MatchString(current.BuildID) || (current.Channel != "local" && current.Channel != "stable" && current.Channel != "prerelease") || current.Sequence < 1 || !sha256Pattern.MatchString(current.ArtifactSHA256) || !sha256Pattern.MatchString(current.ManifestSHA256) || !sha256Pattern.MatchString(current.DescriptorSHA256) {
		return fail(errors.New("installed JobCtrl selector receipt is invalid"))
	}
	if hasActiveRecord {
		if err := verifyPublicSelector(home, selector, active); err != nil {
			return fail(err)
		}
	}
	return filepath.Join(home, "releases", current.BuildID, "payload"), &current, lock, nil
}

// verifyPublicSelector proves the stable executable is byte-for-byte the
// launcher committed by its own immutable signed payload. active.json names
// this selector separately from the selected payload because a compatible
// newer selector may intentionally continue supervising an older payload
// after a failed promotion.
func verifyPublicSelector(home, selector string, active release.Active) error {
	builds := []string{active.SelectorBuildID}
	store, err := release.Open(home)
	if err == nil {
		if journal, journalErr := store.ReadJournal(); journalErr == nil && journal.Resumable() && journal.Candidate != nil && (journal.State == release.SelectorHandoffPending || journal.State == release.SelectorReplaced) {
			// Between durable selector replacement and active-record handoff the
			// journal is the recovery authority. Both candidate and old selector
			// must be accepted only if their exact signed executable matches.
			builds = append(builds, journal.Candidate.BuildID)
		}
	}
	for _, build := range builds {
		if selectorMatchesRelease(store, selector, build) {
			return nil
		}
	}
	return errors.New("public selector executable does not match an authenticated compatible selector release")
}

func selectorMatchesRelease(store *release.Store, selector, build string) bool {
	if build == "" {
		return false
	}
	receipt, err := readInstalledReceipt(store.Home, build)
	if err != nil {
		return false
	}
	verified, err := verifyInstalledReleaseForExecution(store, receipt)
	if err != nil || !protocolSupports(verified.distribution, launcherProtocol) {
		return false
	}
	expected, err := manifestExecutableDigest(verified.distribution, "launcher/jobctrl")
	if err != nil {
		return false
	}
	info, err := os.Lstat(selector)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || info.Mode()&0o111 == 0 {
		return false
	}
	actual, err := sha256Path(selector)
	return err == nil && actual == expected
}

// VerifyPublicSelectorForExecution is the narrow acquisition boundary used by
// curl/Homebrew bootstrap code immediately before it execs the user-store
// selector. It rejects a symlink, tampered regular file, unsafe active receipt,
// or selector/active protocol mismatch before any untrusted bytes execute.
func VerifyPublicSelectorForExecution(home string) error {
	store, err := release.Open(home)
	if err != nil {
		return err
	}
	lock, err := store.SelectionLock(false)
	if err != nil {
		return err
	}
	defer lock.Close()
	active, err := store.ReadActive()
	if err != nil {
		return err
	}
	if err := store.Permit(active.Receipt); err != nil {
		return err
	}
	return verifyPublicSelector(store.Home, filepath.Join(store.Home, "bin", "jobctrl"), active)
}

func manifestExecutableDigest(manifest distributionManifest, path string) (string, error) {
	for _, file := range manifest.Files {
		if file.Path == path && file.Type == "file" && file.Mode == "0755" {
			return file.SHA256, nil
		}
	}
	return "", fmt.Errorf("manifest does not declare executable %q", path)
}

func verifySelectorReceipt(payloadRoot string, manifest distributionManifest, current selectorReceipt) error {
	manifestDigest, err := sha256Path(filepath.Join(payloadRoot, "manifest.json"))
	if err != nil {
		return err
	}
	if current.BuildID != manifest.BuildID || current.Channel != manifest.ReleaseChannel || current.ManifestSHA256 != manifestDigest {
		return errors.New("current selector receipt does not bind the verified payload")
	}
	releaseReceiptPath := filepath.Join(filepath.Dir(filepath.Dir(filepath.Dir(payloadRoot))), "releases", current.BuildID, "receipt.json")
	var immutable selectorReceipt
	if err := decodeStrictRegular(releaseReceiptPath, &immutable); err != nil {
		return fmt.Errorf("read immutable release receipt: %w", err)
	}
	if current != immutable {
		return errors.New("current selector receipt differs from immutable release receipt")
	}
	return nil
}
func decodeStrict(path string, destination any) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	decoder := json.NewDecoder(file)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(destination); err != nil {
		return fmt.Errorf("decode %s: %w", filepath.Base(path), err)
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		return fmt.Errorf("decode %s: trailing JSON value", filepath.Base(path))
	}
	return nil
}

func decodeStrictRegular(path string, destination any) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("%s is not a regular file", filepath.Base(path))
	}
	return decodeStrict(path, destination)
}
func safeRelativePath(path string) bool {
	if !isPrintableASCII(path) || strings.Contains(path, "\\") || strings.HasPrefix(path, "/") {
		return false
	}
	clean := pathpkg.Clean(path)
	return clean == path && clean != "." && clean != ".." && !strings.HasPrefix(clean, "../")
}

func safeSymlinkTarget(target string) bool {
	return isPrintableASCII(target) && !strings.Contains(target, "\\") && !strings.HasPrefix(target, "/") && pathpkg.Clean(target) == target
}

func isPrintableASCII(value string) bool {
	if value == "" {
		return false
	}
	for index := 0; index < len(value); index++ {
		if value[index] < 0x20 || value[index] > 0x7e {
			return false
		}
	}
	return true
}

func loadRuntimeManifest(path string) (runtimeManifest, error) {
	return loadRuntimeManifestShape(path)
}

// loadRuntimeManifestForProtocol keeps the structural contract independent of
// the running launcher binary. The lifecycle reads a staged launcher's own
// protocol before replacing bin/jobctrl, so it can prove the replacement can
// supervise both the old and candidate payloads.
func loadRuntimeManifestForProtocol(path string, protocol int) (runtimeManifest, error) {
	manifest, err := loadRuntimeManifestShape(path)
	if err != nil {
		return manifest, err
	}
	if manifest.LauncherProtocol != protocol {
		return manifest, errors.New("unsupported runtime manifest protocol")
	}
	return manifest, nil
}

func loadRuntimeManifestShape(path string) (runtimeManifest, error) {
	var manifest runtimeManifest
	if err := decodeStrict(path, &manifest); err != nil {
		return manifest, err
	}
	if manifest.LauncherProtocol < 1 || (manifest.SchemaVersion != 1 && manifest.SchemaVersion != 2) || strconv.Itoa(manifest.Ports.API) != manifestAPIPort || len(manifest.Components) != 3 {
		return manifest, errors.New("invalid runtime manifest version, API port or component count")
	}
	databaseService := "postgres"
	if manifest.SchemaVersion == 1 {
		databaseService = "temporal"
		if manifest.Ports.TemporalGRPC != 7233 || manifest.Ports.TemporalUI != 8233 || manifest.Health.Temporal.Component != databaseService {
			return manifest, errors.New("invalid predecessor manifest")
		}
	} else if manifest.Components[0].Executable != "postgres/bin/postgres" || manifest.Health.PostgreSQL.Executable != "postgres/bin/psql" || manifest.Ports.TemporalGRPC != 0 || manifest.Ports.TemporalUI != 0 {
		return manifest, errors.New("invalid PostgreSQL runtime manifest")
	}
	for i, expected := range []string{databaseService, "worker", "api"} {
		component := manifest.Components[i]
		if component.Name != expected || !safeRelativePath(component.Executable) {
			return manifest, fmt.Errorf("invalid runtime component %q", component.Name)
		}
	}
	if manifest.Health.API.Path != "/v1/health" || !manifest.Health.API.RequireWorkerHealthy || !manifest.Health.API.RequireWorkerPID {
		return manifest, errors.New("runtime manifest health contract is invalid")
	}
	return manifest, nil
}

func decodeRawJSONObject(raw json.RawMessage, label string, keys ...string) (map[string]json.RawMessage, error) {
	var object map[string]json.RawMessage
	if err := json.Unmarshal(raw, &object); err != nil {
		return nil, fmt.Errorf("%s must be an object: %w", label, err)
	}
	if len(object) != len(keys) {
		return nil, fmt.Errorf("%s has missing or unknown fields", label)
	}
	for _, key := range keys {
		if _, exists := object[key]; !exists {
			return nil, fmt.Errorf("%s is missing required field %q", label, key)
		}
	}
	return object, nil
}

func decodeRawJSONArray(raw json.RawMessage, label string) ([]json.RawMessage, error) {
	var values []json.RawMessage
	if err := json.Unmarshal(raw, &values); err != nil {
		return nil, fmt.Errorf("%s must be an array: %w", label, err)
	}
	if len(values) == 0 {
		return nil, fmt.Errorf("%s must not be empty", label)
	}
	return values, nil
}

func rawBoolean(raw json.RawMessage) bool {
	return string(raw) == "true" || string(raw) == "false"
}

func rawNonNegativeInteger(raw json.RawMessage) bool {
	var value int64
	return string(raw) != "null" && json.Unmarshal(raw, &value) == nil && value >= 0
}

func pathOwnedBy(filePath, componentPath string) bool {
	return filePath == componentPath || strings.HasPrefix(filePath, componentPath+"/")
}

func validateDistributionManifestShape(raw []byte, manifest distributionManifest) error {
	var root json.RawMessage = raw
	object, err := decodeRawJSONObject(root, "distribution manifest", "schemaVersion", "appVersion", "buildId", "releaseChannel", "sourceDateEpoch", "platform", "launcherCompatibility", "components", "capabilities", "files", "signing")
	if err != nil {
		return err
	}
	if !rawNonNegativeInteger(object["sourceDateEpoch"]) || manifest.SchemaVersion != 1 || !semverPattern.MatchString(manifest.AppVersion) || !buildIDPattern.MatchString(manifest.BuildID) || manifest.SourceDateEpoch < 0 {
		return errors.New("invalid distribution manifest format")
	}
	if manifest.ReleaseChannel != "local" && manifest.ReleaseChannel != "prerelease" && manifest.ReleaseChannel != "stable" {
		return errors.New("invalid distribution release channel")
	}
	platform, err := decodeRawJSONObject(object["platform"], "distribution manifest platform", "id", "os", "arch", "minimumOsVersion")
	if err != nil {
		return err
	}
	if !isPrintableASCII(manifest.Platform.ID) || !isPrintableASCII(manifest.Platform.OS) || !isPrintableASCII(manifest.Platform.Arch) || !minimumOSPattern.MatchString(manifest.Platform.MinimumOSVersion) || manifest.Platform.ID != "darwin-arm64" || manifest.Platform.OS != "darwin" || manifest.Platform.Arch != "arm64" || string(platform["id"]) == "null" {
		return errors.New("distribution manifest platform must be the supported darwin-arm64 format")
	}
	compatibility, err := decodeRawJSONObject(object["launcherCompatibility"], "distribution manifest launcherCompatibility", "minimum", "maximum")
	if err != nil {
		return err
	}
	if !rawNonNegativeInteger(compatibility["minimum"]) || !rawNonNegativeInteger(compatibility["maximum"]) || manifest.LauncherCompatibility.Minimum < 1 || manifest.LauncherCompatibility.Maximum < manifest.LauncherCompatibility.Minimum {
		return errors.New("invalid distribution manifest launcher compatibility")
	}

	componentRaw, err := decodeRawJSONArray(object["components"], "distribution manifest components")
	if err != nil {
		return err
	}
	if len(componentRaw) != len(manifest.Components) {
		return errors.New("distribution manifest components do not decode consistently")
	}
	componentByID := make(map[string]int, len(manifest.Components))
	for index, component := range manifest.Components {
		fields, err := decodeRawJSONObject(componentRaw[index], "distribution manifest component", "id", "classification", "version", "owner", "source", "license", "redistribution", "path", "sha256", "sizeBytes", "required")
		if err != nil {
			return err
		}
		if !rawBoolean(fields["required"]) || !rawNonNegativeInteger(fields["sizeBytes"]) || !componentIDPattern.MatchString(component.ID) || !isPrintableASCII(component.Classification) || !isPrintableASCII(component.Version) || !isPrintableASCII(component.Owner) || !isPrintableASCII(component.Source) || !isPrintableASCII(component.License) || component.Source == "" || !strings.HasPrefix(component.Source, "https://") || component.Redistribution != "bundle" || !safeRelativePath(component.Path) || !sha256Pattern.MatchString(component.SHA256) || component.SizeBytes < 0 {
			return fmt.Errorf("invalid distribution component %q", component.ID)
		}
		if component.Classification != "core-runtime" && component.Classification != "optional-capability" && component.Classification != "provider-pack" {
			return fmt.Errorf("invalid distribution component classification for %q", component.ID)
		}
		if _, exists := componentByID[component.ID]; exists {
			return fmt.Errorf("distribution manifest repeats component %q", component.ID)
		}
		componentByID[component.ID] = index
		if index > 0 && manifest.Components[index-1].ID >= component.ID {
			return errors.New("distribution manifest components must be bytewise sorted")
		}
	}
	for _, required := range requiredComponentIDs {
		if _, exists := componentByID[required]; !exists {
			return fmt.Errorf("distribution manifest is missing runtime component %q", required)
		}
	}
	_, postgres := componentByID["postgres-runtime"]
	_, legacy := componentByID["temporal-runtime"]
	if postgres == legacy {
		return errors.New("exactly one database runtime component is required")
	}
	for left := range manifest.Components {
		for right := left + 1; right < len(manifest.Components); right++ {
			if pathOwnedBy(manifest.Components[left].Path, manifest.Components[right].Path) || pathOwnedBy(manifest.Components[right].Path, manifest.Components[left].Path) {
				return fmt.Errorf("distribution component roots overlap: %q and %q", manifest.Components[left].Path, manifest.Components[right].Path)
			}
		}
	}

	capabilityRaw, err := decodeRawJSONArray(object["capabilities"], "distribution manifest capabilities")
	if err != nil {
		return err
	}
	if len(capabilityRaw) != len(manifest.Capabilities) {
		return errors.New("distribution manifest capabilities do not decode consistently")
	}
	capabilities := make(map[string]bool, len(manifest.Capabilities))
	for index, capability := range manifest.Capabilities {
		fields, err := decodeRawJSONObject(capabilityRaw[index], "distribution manifest capability", "id", "defaultEnabled", "componentIds")
		if err != nil {
			return err
		}
		if !componentIDPattern.MatchString(capability.ID) || !rawBoolean(fields["defaultEnabled"]) || len(capability.ComponentIDs) == 0 {
			return fmt.Errorf("invalid distribution capability %q", capability.ID)
		}
		if capabilities[capability.ID] {
			return fmt.Errorf("distribution manifest repeats capability %q", capability.ID)
		}
		capabilities[capability.ID] = true
		if index > 0 && manifest.Capabilities[index-1].ID >= capability.ID {
			return errors.New("distribution manifest capabilities must be bytewise sorted")
		}
		seen := map[string]bool{}
		for componentIndex, componentID := range capability.ComponentIDs {
			if !componentIDPattern.MatchString(componentID) || seen[componentID] {
				return fmt.Errorf("invalid capability component reference %q", componentID)
			}
			if _, exists := componentByID[componentID]; !exists {
				return fmt.Errorf("capability %q references unknown component %q", capability.ID, componentID)
			}
			if componentIndex > 0 && capability.ComponentIDs[componentIndex-1] >= componentID {
				return fmt.Errorf("capability %q component ids must be bytewise sorted", capability.ID)
			}
			seen[componentID] = true
		}
	}

	fileRaw, err := decodeRawJSONArray(object["files"], "distribution manifest files")
	if err != nil {
		return err
	}
	if len(fileRaw) != len(manifest.Files) {
		return errors.New("distribution manifest files do not decode consistently")
	}
	filesByComponent := make([][]int, len(manifest.Components))
	seenFiles := make(map[string]bool, len(manifest.Files))
	for index, file := range manifest.Files {
		keys := []string{"type", "path", "target", "sizeBytes"}
		if file.Type == "file" {
			keys = []string{"type", "path", "sha256", "sizeBytes", "mode"}
		}
		fields, err := decodeRawJSONObject(fileRaw[index], "distribution manifest file", keys...)
		if err != nil {
			return err
		}
		if !rawNonNegativeInteger(fields["sizeBytes"]) || !safeRelativePath(file.Path) || seenFiles[file.Path] || file.SizeBytes < 0 {
			return fmt.Errorf("invalid distribution manifest file %q", file.Path)
		}
		if index > 0 && manifest.Files[index-1].Path >= file.Path {
			return errors.New("distribution manifest files must be bytewise sorted")
		}
		seenFiles[file.Path] = true
		if file.Type == "file" {
			if !sha256Pattern.MatchString(file.SHA256) || (file.Mode != "0644" && file.Mode != "0755") {
				return fmt.Errorf("invalid regular distribution file %q", file.Path)
			}
		} else if file.Type == "symlink" {
			if !safeSymlinkTarget(file.Target) || file.SizeBytes != int64(len(file.Target)) {
				return fmt.Errorf("invalid distribution symlink %q", file.Path)
			}
		} else {
			return fmt.Errorf("invalid distribution file type for %q", file.Path)
		}
		owner := -1
		for componentIndex, component := range manifest.Components {
			if pathOwnedBy(file.Path, component.Path) {
				if owner != -1 {
					return fmt.Errorf("distribution file %q has more than one component owner", file.Path)
				}
				owner = componentIndex
			}
		}
		if owner == -1 {
			return fmt.Errorf("distribution file %q has no component owner", file.Path)
		}
		filesByComponent[owner] = append(filesByComponent[owner], index)
	}
	for componentIndex, component := range manifest.Components {
		if len(filesByComponent[componentIndex]) == 0 {
			return fmt.Errorf("distribution component %q owns no files", component.ID)
		}
		canonical := strings.Builder{}
		var size int64
		for _, fileIndex := range filesByComponent[componentIndex] {
			file := manifest.Files[fileIndex]
			if file.Type == "symlink" {
				fmt.Fprintf(&canonical, "%s\x00symlink\x00%s\x00%d\n", file.Path, file.Target, file.SizeBytes)
			} else {
				fmt.Fprintf(&canonical, "%s\x00file\x00%s\x00%d\x00%s\n", file.Path, file.SHA256, file.SizeBytes, file.Mode)
			}
			size += file.SizeBytes
		}
		digest := sha256.Sum256([]byte(canonical.String()))
		if component.SizeBytes != size || component.SHA256 != hex.EncodeToString(digest[:]) {
			return fmt.Errorf("distribution component %q summary does not match its owned files", component.ID)
		}
	}

	fields, err := decodeRawJSONObject(object["signing"], "distribution manifest signing", "manifestAlgorithm", "manifestKeyId", "codeSigning", "notarized")
	if err != nil {
		return err
	}
	if !rawBoolean(fields["notarized"]) || manifest.Signing.ManifestAlgorithm != "ed25519" || !isPrintableASCII(manifest.Signing.ManifestKeyID) {
		return errors.New("invalid distribution signing envelope")
	}
	if manifest.ReleaseChannel == "local" {
		if manifest.Signing.ManifestKeyID != "local-development" || manifest.Signing.CodeSigning != "unsigned-local" || manifest.Signing.Notarized {
			return errors.New("invalid local distribution signing envelope")
		}
	} else if manifest.Signing.ManifestKeyID == "local-development" || manifest.Signing.CodeSigning != "developer-id" || !manifest.Signing.Notarized {
		return errors.New("signed distribution requires Developer ID signing and notarization")
	}
	return nil
}

func validateManifestSignatureShape(raw []byte, signature manifestSignature, manifest distributionManifest) error {
	fields, err := decodeRawJSONObject(raw, "distribution manifest signature", "schemaVersion", "status", "manifestAlgorithm", "manifestKeyId", "signature", "promotable")
	if err != nil {
		return err
	}
	if !rawNonNegativeInteger(fields["schemaVersion"]) || !rawBoolean(fields["promotable"]) || signature.SchemaVersion != 1 || signature.ManifestAlgorithm != manifest.Signing.ManifestAlgorithm || signature.ManifestKeyID != manifest.Signing.ManifestKeyID {
		return errors.New("invalid distribution manifest signature binding")
	}
	if manifest.ReleaseChannel == "local" {
		if string(fields["signature"]) != "null" || signature.Status != "unsigned-local" || signature.Signature != nil || signature.Promotable {
			return errors.New("invalid local distribution manifest signature binding")
		}
		return nil
	}
	if signature.Status != "signed" || signature.Signature == nil || !signature.Promotable {
		return errors.New("signed distribution manifest signature is invalid")
	}
	encoded, err := base64.StdEncoding.DecodeString(*signature.Signature)
	if err != nil || len(encoded) != ed25519.SignatureSize {
		return errors.New("signed distribution manifest signature is not Ed25519")
	}
	return nil
}

func loadAndVerifyDistributionManifest(payloadRoot string) (distributionManifest, error) {
	keys := embeddedReleaseTrust()
	if len(keys) == 0 {
		return VerifyDistributionPayload(payloadRoot, DistributionTrust{AllowUnsignedLocal: true, ExpectedChannel: "local"})
	}
	if releaseChannel != "stable" && releaseChannel != "prerelease" {
		return distributionManifest{}, errors.New("signed launcher build has no valid release channel binding")
	}
	return VerifyDistributionPayload(payloadRoot, DistributionTrust{PublicKeys: keys, ExpectedChannel: releaseChannel})
}

// VerifyDistributionPayload authenticates the exact manifest bytes, then
// proves that every payload file is the tree committed by that manifest. It is
// deliberately exported for cmd/jobctrl-installer so launch and acquisition
// have one native trust implementation.
func VerifyDistributionPayload(payloadRoot string, trust DistributionTrust) (distributionManifest, error) {
	var manifest distributionManifest
	manifestPath := filepath.Join(payloadRoot, "manifest.json")
	manifestBytes, err := os.ReadFile(manifestPath)
	if err != nil {
		return manifest, err
	}
	if err := decodeStrict(manifestPath, &manifest); err != nil {
		return manifest, err
	}
	if err := validateDistributionManifestShape(manifestBytes, manifest); err != nil {
		return manifest, err
	}
	if trust.ExpectedChannel != "" && manifest.ReleaseChannel != trust.ExpectedChannel {
		return manifest, fmt.Errorf("distribution channel %q does not match expected %q", manifest.ReleaseChannel, trust.ExpectedChannel)
	}
	var signature manifestSignature
	signaturePath := filepath.Join(payloadRoot, "manifest.sig")
	signatureBytes, err := os.ReadFile(signaturePath)
	if err != nil {
		return manifest, err
	}
	if err := decodeStrict(signaturePath, &signature); err != nil {
		return manifest, err
	}
	if err := validateManifestSignatureShape(signatureBytes, signature, manifest); err != nil {
		return manifest, err
	}
	if manifest.ReleaseChannel == "local" {
		if !trust.AllowUnsignedLocal {
			return manifest, errors.New("unsigned-local payloads are allowed only by explicit local fixture mode")
		}
	} else {
		key, exists := trust.PublicKeys[signature.ManifestKeyID]
		if !exists || len(key) != ed25519.PublicKeySize {
			return manifest, fmt.Errorf("no trusted Ed25519 key is provisioned for manifest key id %q", signature.ManifestKeyID)
		}
		encoded, _ := base64.StdEncoding.DecodeString(*signature.Signature)
		if !ed25519.Verify(key, signedMessage("jobctrl:manifest:v1\x00", manifestBytes), encoded) {
			return manifest, errors.New("distribution manifest Ed25519 signature verification failed")
		}
	}
	if err := verifyPayloadTree(payloadRoot, manifest); err != nil {
		return manifest, err
	}
	return manifest, nil
}

func signedMessage(domain string, raw []byte) []byte {
	message := make([]byte, len(domain)+len(raw))
	copy(message, domain)
	copy(message[len(domain):], raw)
	return message
}

func embeddedReleaseTrust() map[string]ed25519.PublicKey {
	if releaseTrustKeyBase64 == "" {
		return map[string]ed25519.PublicKey{}
	}
	decoded, err := base64.StdEncoding.DecodeString(releaseTrustKeyBase64)
	if err != nil || len(decoded) != ed25519.PublicKeySize {
		return map[string]ed25519.PublicKey{}
	}
	return map[string]ed25519.PublicKey{"jobctrl-release-v1": ed25519.PublicKey(decoded)}
}

// EmbeddedReleaseTrust returns a defensive copy of the release keys injected
// into this native build. An empty map is intentional before P6 provisions the
// protected public key.
func EmbeddedReleaseTrust() map[string]ed25519.PublicKey {
	result := make(map[string]ed25519.PublicKey)
	for id, key := range embeddedReleaseTrust() {
		result[id] = append(ed25519.PublicKey(nil), key...)
	}
	return result
}

// verifyPayloadTree is deliberately performed before any lifecycle action or
// Python dispatch. manifest.json and manifest.sig are the two documented
// envelope exclusions; every other regular file or symlink must match exactly.
func verifyPayloadTree(payloadRoot string, manifest distributionManifest) error {
	expected := make(map[string]struct {
		typeName string
		sha256   string
		target   string
		size     int64
		mode     string
	}, len(manifest.Files))
	for _, file := range manifest.Files {
		if _, exists := expected[file.Path]; exists {
			return fmt.Errorf("distribution manifest repeats file %q", file.Path)
		}
		expected[file.Path] = struct {
			typeName string
			sha256   string
			target   string
			size     int64
			mode     string
		}{file.Type, file.SHA256, file.Target, file.SizeBytes, file.Mode}
	}
	actual := make(map[string]bool, len(expected))
	err := filepath.WalkDir(payloadRoot, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if path == payloadRoot || entry.IsDir() {
			return nil
		}
		relative, err := filepath.Rel(payloadRoot, path)
		if err != nil {
			return err
		}
		relative = filepath.ToSlash(relative)
		if relative == "manifest.json" || relative == "manifest.sig" {
			return nil
		}
		expectedFile, recorded := expected[relative]
		if !recorded {
			return fmt.Errorf("payload contains unrecorded file %q", relative)
		}
		if actual[relative] {
			return fmt.Errorf("payload contains duplicate file %q", relative)
		}
		actual[relative] = true
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if entry.Type()&os.ModeSymlink != 0 {
			if expectedFile.typeName != "symlink" {
				return fmt.Errorf("payload file type mismatch for %q", relative)
			}
			target, err := os.Readlink(path)
			if err != nil {
				return err
			}
			if target != expectedFile.target || int64(len(target)) != expectedFile.size {
				return fmt.Errorf("payload symlink does not match manifest for %q", relative)
			}
			return verifySafeSymlink(payloadRoot, relative, target)
		}
		if !info.Mode().IsRegular() || expectedFile.typeName != "file" {
			return fmt.Errorf("payload file type mismatch for %q", relative)
		}
		if info.Size() != expectedFile.size {
			return fmt.Errorf("payload size does not match manifest for %q", relative)
		}
		mode, err := strconv.ParseUint(expectedFile.mode, 8, 32)
		if err != nil || info.Mode().Perm() != os.FileMode(mode) {
			return fmt.Errorf("payload mode does not match manifest for %q", relative)
		}
		digest, err := sha256Path(path)
		if err != nil {
			return err
		}
		if digest != expectedFile.sha256 {
			return fmt.Errorf("payload sha256 does not match manifest for %q", relative)
		}
		return nil
	})
	if err != nil {
		return err
	}
	for relative := range expected {
		if !actual[relative] {
			return fmt.Errorf("payload is missing manifest file %q", relative)
		}
	}
	return nil
}

func sha256Path(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	digest := sha256.New()
	if _, err := io.Copy(digest, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(digest.Sum(nil)), nil
}

func verifySafeSymlink(payloadRoot, relative, target string) error {
	if filepath.IsAbs(target) {
		return fmt.Errorf("payload symlink %q has absolute target", relative)
	}
	// A relative target may legitimately start with ../. The confinement test is
	// made after resolving it from its link parent, not by treating that spelling
	// as an escape in isolation.
	resolvedRelative := filepath.Clean(filepath.Join(filepath.Dir(relative), target))
	if resolvedRelative == "." || resolvedRelative == ".." || strings.HasPrefix(resolvedRelative, ".."+string(filepath.Separator)) {
		return fmt.Errorf("payload symlink %q escapes payload root", relative)
	}
	resolved, err := filepath.EvalSymlinks(filepath.Join(payloadRoot, relative))
	if err != nil {
		return fmt.Errorf("resolve payload symlink %q: %w", relative, err)
	}
	payloadCanonical, err := filepath.EvalSymlinks(payloadRoot)
	if err != nil {
		return err
	}
	if resolved != payloadCanonical && !strings.HasPrefix(resolved, payloadCanonical+string(filepath.Separator)) {
		return fmt.Errorf("payload symlink %q resolves outside payload root", relative)
	}
	return nil
}

func resolveInstance(env []string) (instance, error) {
	values := environmentMap(env)
	home := values["HOME"]
	if home == "" {
		return instance{}, errors.New("HOME is required")
	}
	stateDir := values["JOBCTRL_DIR"]
	if stateDir == "" {
		stateDir = filepath.Join(home, ".jobctrl")
	}
	var err error
	stateDir, err = filepath.Abs(stateDir)
	if err != nil {
		return instance{}, err
	}
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return instance{}, fmt.Errorf("create JobCtrl state directory: %w", err)
	}
	canonical, err := filepath.EvalSymlinks(stateDir)
	if err != nil {
		return instance{}, fmt.Errorf("canonicalize JobCtrl state directory: %w", err)
	}
	runtimeHome := values["JOBCTRL_RUNTIME_HOME"]
	if runtimeHome == "" {
		runtimeHome = filepath.Join(home, "Library", "Application Support", "JobCtrl")
	}
	runtimeHome, err = filepath.Abs(runtimeHome)
	if err != nil {
		return instance{}, err
	}
	if err := os.MkdirAll(runtimeHome, 0o700); err != nil {
		return instance{}, fmt.Errorf("create JobCtrl runtime home: %w", err)
	}
	hash := sha256.Sum256([]byte(canonical))
	id := hex.EncodeToString(hash[:])
	dir := filepath.Join(runtimeHome, "instances", id)
	if err := os.MkdirAll(filepath.Join(dir, "logs"), 0o700); err != nil {
		return instance{}, fmt.Errorf("create JobCtrl runtime instance: %w", err)
	}
	return instance{runtimeHome, canonical, id, dir, filepath.Join(dir, "instance.lock"), filepath.Join(dir, "control.lock"), filepath.Join(dir, "state.json"), filepath.Join(dir, "logs")}, nil
}
func environmentMap(env []string) map[string]string {
	values := make(map[string]string, len(env))
	for _, pair := range env {
		key, value, found := strings.Cut(pair, "=")
		if found {
			values[key] = value
		}
	}
	return values
}
func childEnvironment(inherited []string, payloadRoot, stateDir string, manifest runtimeManifest) []string {
	blocked := map[string]bool{"BASH_ENV": true, "VIRTUAL_ENV": true, "NODE_PATH": true, "NODE_OPTIONS": true, "PORT": true, "JOBCTRL_API_ALLOW_REMOTE_BIND": true, "JOBCTRL_API_HOST": true, "JOBCTRL_API_PORT": true, "JOBCTRL_WEB_PORT": true, "TEMPORAL_ADDRESS": true, "TEMPORAL_NAMESPACE": true, "JOBCTRL_TEMPORAL_DB": true, "JOBCTRL_TEMPORAL_ADDRESS": true, "JOBCTRL_TEMPORAL_NAMESPACE": true, "JOBCTRL_TEMPORAL_UI_URL": true, "JOBCTRL_TEMPORAL_TASK_QUEUE": true, "JOBCTRL_WEB_DIR": true, "PATH": true, "JOBCTRL_PAYLOAD_DIR": true, "JOBCTRL_RUNTIME_MODE": true, "JOBCTRL_WEB_ASSETS_DIR": true, "PLAYWRIGHT_BROWSERS_PATH": true, "JOBCTRL_PYTHON_EXECUTABLE": true}
	values := make(map[string]string, len(inherited))
	for _, pair := range inherited {
		key, value, ok := strings.Cut(pair, "=")
		if !ok || blocked[key] || strings.HasPrefix(key, "PYTHON") || strings.HasPrefix(key, "PG") || strings.HasPrefix(key, "DBOS_") || key == "JOBCTRL_DATABASE_URL" || key == "JOBCTRL_POSTGRES_BIN_DIR" {
			continue
		}
		values[key] = value
	}
	values["JOBCTRL_DIR"] = stateDir
	values["JOBCTRL_PAYLOAD_DIR"] = payloadRoot
	values["JOBCTRL_RUNTIME_MODE"] = "bundled"
	values["JOBCTRL_WEB_ASSETS_DIR"] = filepath.Join(payloadRoot, "web")
	values["JOBCTRL_WEB_DIR"] = filepath.Join(payloadRoot, "web")
	values["PLAYWRIGHT_BROWSERS_PATH"] = filepath.Join(payloadRoot, "chromium")
	values["JOBCTRL_PYTHON_EXECUTABLE"] = filepath.Join(payloadRoot, "python", "bin", "python3")
	values["JOBCTRL_DATABASE_URL"] = postgresURL(stateDir)
	values["JOBCTRL_POSTGRES_BIN_DIR"] = filepath.Join(payloadRoot, "postgres", "bin")
	values["JOBCTRL_API_HOST"] = "127.0.0.1"
	values["JOBCTRL_API_PORT"] = strconv.Itoa(manifest.Ports.API)
	values["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
	values["PYTHONNOUSERSITE"] = "1"
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	result := make([]string, 0, len(keys))
	for _, key := range keys {
		result = append(result, key+"="+values[key])
	}
	return result
}
func substitute(argument string, ctx launchContext) (string, error) {
	return strings.NewReplacer("${PAYLOAD_ROOT}", ctx.PayloadRoot, "${STATE_DIR}", ctx.Instance.StateDir, "${API_PORT}", strconv.Itoa(ctx.Manifest.Ports.API), "${PGDATA}", ctx.PostgresData, "${PGSOCKET}", postgresSocket(ctx.Instance.StateDir)).Replace(argument), nil
}
func componentByName(manifest runtimeManifest, name string) (commandSpec, error) {
	for _, component := range manifest.Components {
		if component.Name == name {
			return component, nil
		}
	}
	return commandSpec{}, fmt.Errorf("runtime manifest has no %s component", name)
}

// Multiple Stop callers may announce intent together. Recovery only tries the
// exclusive lock at the last possible moment and never waits under control.
// Kernel locks disappear on process exit, including an interrupted Stop.
func lockStopIntent(inst instance, flags int) (*os.File, error) {
	file, err := os.OpenFile(filepath.Join(inst.Dir, "stop-intent.lock"),
		os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0o600)
	if err != nil {
		return nil, err
	}
	if info, err := file.Stat(); err != nil || !info.Mode().IsRegular() {
		file.Close()
		return nil, errors.New("stop intent lock is not a regular file")
	}
	if err := syscall.Flock(int(file.Fd()), flags); err != nil {
		file.Close()
		return nil, err
	}
	return file, nil
}

func acquireLock(path string, nonBlocking bool) (*os.File, error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	flags := syscall.LOCK_EX
	if nonBlocking {
		flags |= syscall.LOCK_NB
	}
	if err := syscall.Flock(int(file.Fd()), flags); err != nil {
		file.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, ErrLockHeld
		}
		return nil, err
	}
	return file, nil
}
func releaseLock(file *os.File) {
	if file != nil {
		_ = syscall.Flock(int(file.Fd()), syscall.LOCK_UN)
		_ = file.Close()
	}
}
func writeState(path string, state instanceState) error {
	encoded, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".runtime-state-*")
	if err != nil {
		return err
	}
	temporary := file.Name()
	defer os.Remove(temporary)
	if err := file.Chmod(0o600); err != nil {
		_ = file.Close()
		return err
	}
	if _, err := file.Write(append(encoded, '\n')); err != nil {
		_ = file.Close()
		return err
	}
	if err := file.Sync(); err != nil {
		_ = file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if err := os.Rename(temporary, path); err != nil {
		return err
	}
	return syncDirectory(filepath.Dir(path))
}
func readState(path string) (instanceState, error) {
	var state instanceState
	if err := decodeStrict(path, &state); err != nil {
		return state, err
	}
	return state, validateRuntimeState(state)
}

func validateRuntimeState(state instanceState) error {
	if (state.OwnershipVerified && state.StoppedAt == nil) || (state.ExecutionScopeID != "" && !executionIDValid(state.ExecutionScopeID)) {
		return errors.New("invalid runtime ownership state")
	}
	if state.SchemaVersion != stateSchemaVersion || state.InstanceID == "" || state.CanonicalStateDir == "" || state.PayloadRoot == "" || state.BuildID == "" || state.ManifestSHA256 == "" || state.Components == nil {
		return errors.New("invalid runtime registry state")
	}
	return nil
}

func manifestDigest(payloadRoot string) (string, error) {
	digest, err := sha256Path(filepath.Join(payloadRoot, "manifest.json"))
	if err != nil {
		return "", err
	}
	return digest, nil
}

func validateStateIdentity(ctx launchContext, state instanceState) error {
	if state.InstanceID != ctx.Instance.ID || state.CanonicalStateDir != ctx.Instance.StateDir {
		return errors.New("runtime registry does not belong to this canonical state directory")
	}
	return nil
}
func validateStateBinding(ctx launchContext, state instanceState) error {
	if err := validateStateIdentity(ctx, state); err != nil {
		return err
	}
	digest, err := manifestDigest(ctx.PayloadRoot)
	if err != nil {
		return err
	}
	if filepath.Clean(state.PayloadRoot) != filepath.Clean(ctx.PayloadRoot) || state.BuildID != ctx.Distribution.BuildID || state.ManifestSHA256 != digest || state.Ports != (runtimePorts{ctx.Manifest.Ports.TemporalGRPC, ctx.Manifest.Ports.TemporalUI, ctx.Manifest.Ports.API}) {
		return errors.New("runtime registry belongs to a different release")
	}
	return nil
}
func stateHasLiveProcesses(state instanceState) bool {
	// A reused or unreadable PID cannot prove that the registered supervisor
	// exited. Never signal it without an identity match, but do not use that
	// mismatch as evidence that the runtime is quiescent either.
	if supervisorMayBeLive(state.Supervisor) {
		return true
	}
	for _, record := range state.Components {
		if componentMayBeLive(record) {
			return true
		}
	}
	return false
}

func validateStartState(ctx launchContext, state instanceState) error {
	if err := validateStateIdentity(ctx, state); err != nil {
		return err
	}
	if err := requireExecutionReceipt(ctx, state); err != nil {
		return err
	}
	if state.OwnershipVerified && state.StoppedAt != nil {
		return nil
	}
	if err := validateStateBinding(ctx, state); err != nil && stateHasLiveProcesses(state) {
		return fmt.Errorf("different JobCtrl release is still running for this state directory; run jobctrl status then jobctrl stop before starting this release")
	}
	if supervisorMayBeLive(state.Supervisor) {
		return ErrAlreadyRunning
	}
	for name, record := range state.Components {
		if componentMayBeLive(record) {
			return fmt.Errorf("%w: recorded %s component may still have live processes or unverifiable ownership; inspect jobctrl status and safely stop it before starting", ErrAlreadyRunning, name)
		}
	}
	if state.ExecutionScopeID == "" && !state.OwnershipVerified && len(state.Components) > 0 {
		return errUntrackedOwnership
	}
	return nil
}
func recordForProcess(pid int, logPath, executable string) (componentRecord, error) {
	identity, err := readProcessIdentity(pid)
	if err != nil {
		return componentRecord{}, err
	}
	pgid, err := syscall.Getpgid(pid)
	if err != nil {
		return componentRecord{}, err
	}
	return componentRecord{PID: pid, PGID: pgid, StartIdentity: identity, Executable: executable, StartedAt: time.Now().UTC(), LogPath: logPath}, nil
}
func recordMatchesLiveProcess(record componentRecord) bool {
	if record.PID <= 0 || record.PGID <= 0 || record.StartIdentity == "" || record.Executable == "" {
		return false
	}
	identity, err := readProcessIdentity(record.PID)
	if err != nil || identity != record.StartIdentity {
		return false
	}
	executable, err := readProcessExecutable(record.PID)
	if err != nil || !sameExecutable(executable, record.Executable) {
		return false
	}
	pgid, err := syscall.Getpgid(record.PID)
	return err == nil && pgid == record.PGID
}

func sameExecutable(actual, expected string) bool {
	if actual == expected {
		return true
	}
	actualResolved, actualErr := filepath.EvalSymlinks(actual)
	expectedResolved, expectedErr := filepath.EvalSymlinks(expected)
	return actualErr == nil && expectedErr == nil && actualResolved == expectedResolved
}
func ensureFixedPortsAvailable(manifest runtimeManifest) error {
	for _, port := range []int{manifest.Ports.API} {
		listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
		if err != nil {
			return fmt.Errorf("%w: 127.0.0.1:%d (%v)", ErrPortInUse, port, err)
		}
		_ = listener.Close()
	}
	return nil
}

func processPIDAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	// Only ESRCH proves absence. Permission or unexpected kernel errors leave
	// ownership unresolved and must not permit a destructive transition.
	return !errors.Is(err, syscall.ESRCH)
}

// componentMayBeLive is deliberately more conservative than identity
// matching: a missing leader does not prove that its process group is empty.
// Group existence is not authority to signal it, since a PGID can be reused.
func componentMayBeLive(record componentRecord) bool {
	if record.PID <= 0 || record.PGID <= 0 || record.StartIdentity == "" || record.Executable == "" {
		return true
	}
	return processPIDAlive(record.PID) || processGroupAlive(record.PGID)
}

// A missing supervisor record is valid before one has been registered. A
// partially populated record is not evidence that the supervisor has exited.
// Do not probe its process group: a foreground supervisor can share the
// caller's group and is not the group leader of the managed components.
func supervisorMayBeLive(record componentRecord) bool {
	if record == (componentRecord{}) {
		return false
	}
	if record.PID <= 0 || record.PGID <= 0 || record.StartIdentity == "" || record.Executable == "" {
		return true
	}
	return processPIDAlive(record.PID)
}

func startDetached(ctx launchContext) error {
	existing, err := readState(ctx.Instance.StatePath)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if processes, err := inspectOwnedProcesses(ctx, existing); err != nil {
		return err
	} else if len(processes) > 0 {
		return fmt.Errorf("%w; run jobctrl stop to clean up the remaining instance processes", ErrAlreadyRunning)
	}
	if state, err := readState(ctx.Instance.StatePath); err == nil {
		if err := validateStartState(ctx, state); err != nil {
			return err
		}
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("read existing runtime registry: %w", err)
	}
	read, write, err := os.Pipe()
	if err != nil {
		return err
	}
	defer read.Close()
	command := exec.Command(ctx.Executable, "__supervise")
	command.Env = append(ownedProcessEnvironment(ctx), "JOBCTRL_READY_FD=3")
	command.ExtraFiles = []*os.File{write}
	devNull, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil {
		write.Close()
		return err
	}
	defer devNull.Close()
	command.Stdout, command.Stderr = devNull, devNull
	command.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := command.Start(); err != nil {
		write.Close()
		return err
	}
	_ = write.Close()
	messages := make(chan readyMessage, 1)
	go func() {
		var message readyMessage
		if err := json.NewDecoder(read).Decode(&message); err != nil {
			message.Error = fmt.Sprintf("supervisor did not report readiness: %v", err)
		}
		messages <- message
	}()
	select {
	case message := <-messages:
		if message.Error != "" {
			_ = command.Wait()
			return errors.New(message.Error)
		}
		// The detached supervisor is intentionally not a child that this short
		// command waits on. Release its handle after the readiness handshake so
		// a successful `start` cannot leave a waitable child behind.
		_ = command.Process.Release()
		return nil
	case <-time.After(detachedStartupTimeout):
		_ = syscall.Kill(command.Process.Pid, syscall.SIGTERM)
		_ = command.Wait()
		return errors.New("timed out waiting for detached JobCtrl supervisor")
	}
}
func readyWriterFromEnv(env []string) io.Writer {
	fd, err := strconv.Atoi(environmentMap(env)["JOBCTRL_READY_FD"])
	if err != nil || fd < 3 {
		return nil
	}
	return os.NewFile(uintptr(fd), "jobctrl-ready")
}
func sendReady(writer io.Writer, err error) {
	if writer == nil {
		return
	}
	message := readyMessage{}
	if err != nil {
		message.Error = err.Error()
	}
	_ = json.NewEncoder(writer).Encode(message)
	if closer, ok := writer.(io.Closer); ok {
		_ = closer.Close()
	}
}

func supervise(ctx launchContext, ready io.Writer) (result error) {
	if !usesPythonApplication(ctx.Manifest) || ctx.Manifest.SchemaVersion != 2 {
		err := errors.New("the retired application runtime cannot be supervised")
		sendReady(ready, err)
		return err
	}
	if err := checkDatabasePublication(filepath.Join(ctx.Instance.StateDir, "jobctrl.db")); err != nil {
		sendReady(ready, err)
		return err
	}
	lock, err := acquireLock(ctx.Instance.LockPath, true)
	if err != nil {
		sendReady(ready, err)
		return err
	}
	defer releaseLock(lock)
	if usesPythonApplication(ctx.Manifest) {
		if err := checkPythonApplicationWorkspace(ctx); err != nil {
			sendReady(ready, err)
			return err
		}
	}
	// startDetached validates before it forks. Repeat under the instance lock so
	// a supervisor killed between that check and this re-exec cannot have its
	// still-live component registry overwritten.
	if previous, readErr := readState(ctx.Instance.StatePath); readErr == nil {
		if validationErr := validateStartState(ctx, previous); validationErr != nil {
			sendReady(ready, validationErr)
			return validationErr
		}
	} else if !errors.Is(readErr, os.ErrNotExist) {
		err = fmt.Errorf("read existing runtime registry: %w", readErr)
		sendReady(ready, err)
		return err
	}
	supervisor, err := recordForProcess(os.Getpid(), "", ctx.Executable)
	if err != nil {
		sendReady(ready, err)
		return err
	}
	digest, err := manifestDigest(ctx.PayloadRoot)
	if err != nil {
		sendReady(ready, err)
		return err
	}
	state := instanceState{SchemaVersion: stateSchemaVersion, InstanceID: ctx.Instance.ID, CanonicalStateDir: ctx.Instance.StateDir, PayloadRoot: ctx.PayloadRoot, BuildID: ctx.Distribution.BuildID, ManifestSHA256: digest, Ports: runtimePorts{TemporalGRPC: ctx.Manifest.Ports.TemporalGRPC, TemporalUI: ctx.Manifest.Ports.TemporalUI, API: ctx.Manifest.Ports.API}, StartedAt: time.Now().UTC(), Supervisor: supervisor, Components: map[string]componentRecord{}, ExecutionScopeID: environmentMap(ctx.Environment)[executionScopeVariable]}
	if err := writeState(ctx.Instance.StatePath, state); err != nil {
		sendReady(ready, err)
		return err
	}
	signals := make(chan os.Signal, 2)
	signalNotify(signals)
	defer signalStop(signals)
	exits := make(chan componentExit, 3)
	children := map[string]*exec.Cmd{}
	defer func() {
		shutdownComponents(&state, children, ctx.Instance.StatePath)
		cleanupErr := terminateOwnedProcesses(ctx, state)
		if cleanupErr != nil {
			result = errors.Join(result, fmt.Errorf("clean up remaining instance processes: %w", cleanupErr))
		}
		if cleanupErr == nil && state.ExecutionScopeID != "" {
			state.OwnershipVerified = true
			now := time.Now().UTC()
			state.StoppedAt = &now
		} else {
			// Never convert a cleanup failure into a misleading stopped registry:
			// the remaining records must stay inspectable and `stop` must be able
			// to retry their identity-verified groups.
			state.StoppedAt = nil
		}
		_ = writeState(ctx.Instance.StatePath, state)
		if result != nil {
			sendReady(ready, result)
		}
	}()
	if err := ensureFixedPortsAvailable(ctx.Manifest); err != nil {
		return err
	}
	selection, err := preparePostgres(ctx)
	if err != nil {
		return err
	}
	ctx.PostgresData = selection.path(ctx)
	if children["postgres"], err = startComponent(ctx, &state, "postgres", ""); err != nil {
		return err
	}
	go waitComponent("postgres", children["postgres"], exits)
	if err := writeState(ctx.Instance.StatePath, state); err != nil {
		return err
	}
	if err := waitForPostgres(ctx, ctx, children["postgres"], exits, signals); err != nil {
		if errors.Is(err, errStartupInterrupted) {
			return nil
		}
		markStartupComponentExit(&state, err)
		return err
	}
	if err := admitPostgres(ctx, selection, children["postgres"].Process.Pid); err != nil {
		return err
	}
	if children["worker"], err = startComponent(ctx, &state, "worker", ""); err != nil {
		return err
	}
	go waitComponent("worker", children["worker"], exits)
	if err := writeState(ctx.Instance.StatePath, state); err != nil {
		return err
	}
	if children["api"], err = startComponent(ctx, &state, "api", ""); err != nil {
		return err
	}
	go waitComponent("api", children["api"], exits)
	if err := writeState(ctx.Instance.StatePath, state); err != nil {
		return err
	}
	health, err := waitForAPIWorker(ctx, children["api"], children["worker"], exits, signals, "")
	if err != nil {
		if errors.Is(err, errStartupInterrupted) {
			return nil
		}
		markStartupComponentExit(&state, err)
		return err
	}
	recovery := newComponentRecovery(ctx, selection, health, children["api"].Process.Pid)
	sendReady(ready, nil)
	// The shared selection lock protects resolution through the point at which
	// this supervisor has claimed the instance and proved readiness. Keeping it
	// for the full daemon lifetime would deadlock an updater: update needs the
	// exclusive selection lock before it can issue the PID-safe stop request.
	if ctx.selection != nil {
		_ = ctx.selection.Close()
		ctx.selection = nil
	}
	for {
		select {
		case <-signals:
			return nil
		case exit := <-exits:
			record := state.Components[exit.Name]
			now := time.Now().UTC()
			record.ExitedAt = &now
			if exit.Err != nil {
				record.ExitError = exit.Err.Error()
			}
			state.Components[exit.Name] = record
			// Retain the crashed identity until a replacement is authorized.
			if err := writeState(ctx.Instance.StatePath, state); err != nil {
				continue
			}
			if err := recovery.afterExit(ctx, &state, children, exit, exits, signals); errors.Is(err, errStartupInterrupted) {
				return nil
			}
		}
	}
}

var signalNotify = func(channel chan<- os.Signal) { signal.Notify(channel, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP) }
var signalStop = func(channel chan<- os.Signal) { signal.Stop(channel) }

type componentExit struct {
	Name string
	Err  error
}

type startupComponentExitError struct{ componentExit }

func (err startupComponentExitError) Error() string {
	return fmt.Sprintf("%s exited before startup completed: %v", err.Name, err.Err)
}

func (err startupComponentExitError) Unwrap() error { return err.Err }

func markStartupComponentExit(state *instanceState, cause error) {
	var exited startupComponentExitError
	if !errors.As(cause, &exited) {
		return
	}
	record, found := state.Components[exited.Name]
	if !found {
		return
	}
	now := time.Now().UTC()
	record.ExitedAt = &now
	if exited.Err != nil {
		record.ExitError = exited.Err.Error()
	}
	state.Components[exited.Name] = record
}

func waitComponent(name string, command *exec.Cmd, exits chan<- componentExit) {
	exits <- componentExit{name, command.Wait()}
}

// A gated child cannot execute its component until the supervisor has durably
// published its identity. EOF on the gate (including supervisor death) causes
// the shell to exit without executing the component.
const gatedComponentScript = `IFS= builtin read -r gate <&3 || exit 75
[ "$gate" = "start" ] || exit 75
builtin exec 3<&-
builtin exec "$@"`

func startComponent(ctx launchContext, state *instanceState, name, pendingDiagnostic string) (*exec.Cmd, error) {
	spec, err := componentByName(ctx.Manifest, name)
	if err != nil {
		return nil, err
	}
	executable := filepath.Join(ctx.PayloadRoot, spec.Executable)
	if !safeRelativePath(spec.Executable) || !strings.HasPrefix(filepath.Clean(executable), filepath.Clean(ctx.PayloadRoot)+string(filepath.Separator)) {
		return nil, errors.New("unsafe component executable")
	}
	arguments := make([]string, len(spec.Arguments))
	for index, argument := range spec.Arguments {
		arguments[index], err = substitute(argument, ctx)
		if err != nil {
			return nil, err
		}
	}
	logPath := filepath.Join(ctx.Instance.LogDir, name+".log")
	if info, err := os.Stat(logPath); err == nil && info.Size() > 0 {
		_ = os.Remove(logPath + ".1")
		if err := os.Rename(logPath, logPath+".1"); err != nil {
			return nil, fmt.Errorf("rotate %s log: %w", name, err)
		}
	}
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	gateRead, gateWrite, err := os.Pipe()
	if err != nil {
		_ = logFile.Close()
		return nil, err
	}
	argv := append([]string{"-p", "-c", gatedComponentScript, "jobctrl-component", executable}, arguments...)
	command := payloadCommand(ctx.Environment, "/bin/bash", argv...)
	command.Env, command.Dir, command.Stdout, command.Stderr = ownedProcessEnvironment(ctx), ctx.Instance.StateDir, logFile, logFile
	command.ExtraFiles = []*os.File{gateRead}
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := command.Start(); err != nil {
		_ = gateRead.Close()
		_ = gateWrite.Close()
		logFile.Close()
		return nil, fmt.Errorf("start %s: %w", name, err)
	}
	_ = gateRead.Close()
	_ = logFile.Close()
	record, err := recordForProcess(command.Process.Pid, logPath, executable)
	if err != nil {
		_ = gateWrite.Close()
		_ = command.Wait()
		return nil, err
	}
	record.ExitError = pendingDiagnostic
	state.Components[name] = record
	if err := writeState(ctx.Instance.StatePath, *state); err != nil {
		_ = gateWrite.Close()
		_ = command.Wait()
		return nil, fmt.Errorf("publish %s before launch: %w", name, err)
	}
	written, writeErr := io.WriteString(gateWrite, "start\n")
	_ = gateWrite.Close()
	// A complete gate message authorizes execution even if a writer reports
	// a simultaneous error. Only wait on failure when execution was not
	// authorized; otherwise waiting here could hang on the live component.
	if written != len("start\n") {
		_ = command.Wait()
		if writeErr == nil {
			writeErr = io.ErrShortWrite
		}
		return nil, fmt.Errorf("release %s launch gate: wrote %d bytes: %w", name, written, writeErr)
	}
	return command, nil
}
func waitForPostgres(ctx, controller launchContext, postgres *exec.Cmd, exits <-chan componentExit, signals <-chan os.Signal) error {
	startup, cancelStartup := context.WithTimeout(context.Background(), startupTimeout)
	defer cancelStartup()
	var last error
	for {
		select {
		case <-signals:
			return errStartupInterrupted
		case exit := <-exits:
			return startupComponentExitError{exit}
		case <-startup.Done():
			return postgresStartupTimeout(last)
		default:
		}
		if !processPIDAlive(postgres.Process.Pid) {
			return errors.New("PostgreSQL exited before becoming healthy")
		}
		probeCtx, cancelProbe := context.WithCancel(startup)
		result := make(chan error, 1)
		go func() { result <- postgresHealthProbe(probeCtx, ctx, controller) }()
		var cause error
		select {
		case last = <-result:
		case <-signals:
			cause = errStartupInterrupted
		case exit := <-exits:
			cause = startupComponentExitError{exit}
		case <-startup.Done():
			cause = startup.Err()
		}
		if cause != nil {
			cancelProbe()
			last = <-result
			var cleanupErr *postgresProbeCleanupError
			if errors.As(last, &cleanupErr) {
				return fmt.Errorf("PostgreSQL probe cleanup failed: %w", last)
			}
			if errors.Is(cause, context.DeadlineExceeded) {
				return postgresStartupTimeout(last)
			}
			return cause
		}
		cancelProbe()
		if last == nil {
			select {
			case <-signals:
				return errStartupInterrupted
			case exit := <-exits:
				return startupComponentExitError{exit}
			case <-startup.Done():
				return postgresStartupTimeout(nil)
			default:
			}
			return nil
		}
		var cleanupErr *postgresProbeCleanupError
		if errors.As(last, &cleanupErr) {
			return fmt.Errorf("PostgreSQL probe cleanup failed: %w", last)
		}
		timer := time.NewTimer(150 * time.Millisecond)
		select {
		case <-signals:
			timer.Stop()
			return errStartupInterrupted
		case exit := <-exits:
			timer.Stop()
			return startupComponentExitError{exit}
		case <-startup.Done():
			timer.Stop()
			return postgresStartupTimeout(last)
		case <-timer.C:
		}
	}
}

func postgresStartupTimeout(last error) error {
	if last == nil {
		last = context.DeadlineExceeded
	}
	return fmt.Errorf("embedded PostgreSQL did not become healthy before startup deadline: %w", last)
}

type postgresProbeCleanupError struct{ err error }

func (e *postgresProbeCleanupError) Error() string { return e.err.Error() }
func (e *postgresProbeCleanupError) Unwrap() error { return e.err }

type boundedProbeOutput struct {
	mu        sync.Mutex
	data      []byte
	truncated bool
}

func (b *boundedProbeOutput) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	n := len(p)
	remaining := postgresProbeOutputLimit - len(b.data)
	if remaining < len(p) {
		b.truncated = true
		p = p[:remaining]
	}
	b.data = append(b.data, p...)
	return n, nil
}

func (b *boundedProbeOutput) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	value := strings.TrimSpace(string(b.data))
	if b.truncated {
		value += " [output truncated]"
	}
	return value
}

func probePostgres(parent context.Context, ctx, controller launchContext) error {
	probeCtx, cancel := context.WithTimeout(parent, postgresProbeTimeout)
	defer cancel()
	if controller.Instance != ctx.Instance {
		return errors.New("PostgreSQL probe controller belongs to a different instance")
	}
	if ctx.PostgresData == "" {
		selection, err := readPostgresSelection(ctx, "active.json")
		if err != nil {
			return err
		}
		ctx.PostgresData = selection.path(ctx)
	}
	spec := ctx.Manifest.Health.PostgreSQL
	executable := filepath.Join(ctx.PayloadRoot, spec.Executable)
	arguments := make([]string, len(spec.Arguments))
	for i, arg := range spec.Arguments {
		value, err := substitute(arg, ctx)
		if err != nil {
			return err
		}
		arguments[i] = value
	}
	output := &boundedProbeOutput{}
	// The executable and arguments belong to the service's verified payload.
	// The helper belongs to the independently authenticated current controller.
	controller.PayloadRoot = ctx.PayloadRoot
	controller.Environment = ctx.Environment
	if err := runPostgresProbeInOwnedExecution(probeCtx, controller, executable, arguments, output); err != nil {
		if diagnostic := output.String(); diagnostic != "" {
			return fmt.Errorf("PostgreSQL health probe: %w: %s", err, diagnostic)
		}
		return fmt.Errorf("PostgreSQL health probe: %w", err)
	}
	if strings.TrimSpace(output.String()) != ctx.PostgresData {
		return errors.New("PostgreSQL service reports another data directory")
	}
	return nil
}
func waitForAPIWorker(ctx launchContext, api, worker *exec.Cmd, exits <-chan componentExit, signals <-chan os.Signal, databaseID string) (apiWorkerHealth, error) {
	// Cold Python imports, schema admission and DBOS registration precede HTTP readiness.
	deadline := time.Now().Add(2 * time.Minute)
	if databaseID != "" {
		deadline = time.Now().Add(componentRecoveryReadinessTimeout)
	}
	var last error
	for time.Now().Before(deadline) {
		select {
		case <-signals:
			return apiWorkerHealth{}, errStartupInterrupted
		case exit := <-exits:
			return apiWorkerHealth{}, startupComponentExitError{exit}
		default:
		}
		if !processPIDAlive(api.Process.Pid) {
			return apiWorkerHealth{}, errors.New("API exited before becoming healthy")
		}
		if !processPIDAlive(worker.Process.Pid) {
			return apiWorkerHealth{}, errors.New("worker exited before becoming healthy")
		}
		health, err := readAPIWorkerHealth(ctx, worker.Process.Pid)
		if err == nil && databaseID != "" && (health.APIPID != api.Process.Pid || health.DatabaseInstanceID != databaseID) {
			err = errors.New("API health does not identify this API process and database generation")
		}
		if err == nil {
			return health, nil
		}
		last = err
		time.Sleep(150 * time.Millisecond)
	}
	return apiWorkerHealth{}, fmt.Errorf("API and worker did not become healthy: %w", last)
}

type apiWorkerHealth struct {
	SchemaVersion int `json:"schemaVersion"`
	APIPID        int `json:"apiPid"`
	Storage       struct {
		Engine string `json:"engine"`
		Status string `json:"status"`
	} `json:"storage"`
	DBOS struct {
		Available bool   `json:"available"`
		Engine    string `json:"engine"`
	} `json:"dbos"`
	Application        string `json:"application"`
	WorkspaceID        string `json:"workspaceId"`
	DatabaseInstanceID string `json:"databaseInstanceId"`
	Worker             struct {
		PID       int    `json:"pid"`
		Status    string `json:"status"`
		Heartbeat *struct {
			PID int `json:"pid"`
		} `json:"heartbeat"`
	} `json:"worker"`
}

func probeAPIWorker(ctx launchContext, api, worker componentRecord) error {
	if api.ExitError != "" || worker.ExitError != "" {
		return errors.New("API or worker has unresolved recovery")
	}
	health, err := readAPIWorkerHealth(ctx, worker.PID)
	if err == nil && health.APIPID != 0 && health.APIPID != api.PID {
		return errors.New("API health does not identify this API process")
	}
	return err
}

func readAPIWorkerHealth(ctx launchContext, expectedWorkerPID int) (apiWorkerHealth, error) {
	var health apiWorkerHealth
	client := &http.Client{
		Timeout:       750 * time.Millisecond,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	url := fmt.Sprintf("http://127.0.0.1:%d%s", ctx.Manifest.Ports.API, ctx.Manifest.Health.API.Path)
	response, err := client.Get(url)
	if err != nil {
		return health, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return health, fmt.Errorf("API health returned HTTP %d", response.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&health); err != nil {
		return health, err
	}
	if health.Worker.Status != "healthy" {
		return health, fmt.Errorf("worker health is %q", health.Worker.Status)
	}
	if usesPythonApplication(ctx.Manifest) {
		if health.SchemaVersion != 2 || health.Storage.Engine != "postgresql" || health.Storage.Status != "ready" || !health.DBOS.Available || health.DBOS.Engine != "dbos" || health.Application != "jobctrl-python" || health.WorkspaceID != ctx.Instance.ID || health.Worker.PID != expectedWorkerPID {
			return health, errors.New("Python application health does not identify this workspace and owned worker")
		}
	} else if health.Worker.Heartbeat == nil || health.Worker.Heartbeat.PID != expectedWorkerPID {
		return health, fmt.Errorf("worker heartbeat pid is not owned worker pid %d", expectedWorkerPID)
	}
	return health, nil
}
func waitForPIDExit(pid int, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if !processPIDAlive(pid) {
			return true
		}
		time.Sleep(100 * time.Millisecond)
	}
	return !processPIDAlive(pid)
}

func processGroupAlive(pgid int) bool {
	if pgid <= 0 {
		return false
	}
	err := syscall.Kill(-pgid, 0)
	return !errors.Is(err, syscall.ESRCH)
}

func waitForProcessGroupExit(pgid int, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if !processGroupAlive(pgid) {
			return true
		}
		time.Sleep(100 * time.Millisecond)
	}
	return !processGroupAlive(pgid)
}

func signalOwnedRecord(record componentRecord, signal syscall.Signal) error {
	// Managed components and migration helpers are started as their own
	// process-group leaders. A record naming a shared group is never enough
	// authority to signal its other members, even if its PID still matches.
	if record.PID <= 0 || record.PGID != record.PID {
		return errors.New("record does not identify a dedicated owned process group")
	}
	if !recordMatchesLiveProcess(record) {
		return errors.New("record does not match a live owned process")
	}
	if err := signalProcessGroup(record.PGID, signal); err == nil {
		return nil
	} else {
		groupErr := err
		// sandbox-exec can reject a negative-PGID signal even when it permits a
		// signal to the exact child. Re-verify all ownership fields immediately
		// before that narrower fallback; never send it to a reused PID.
		if !recordMatchesLiveProcess(record) {
			return fmt.Errorf("signal process group: %w; direct PID fallback refused because ownership changed", groupErr)
		}
		if directErr := syscall.Kill(record.PID, signal); directErr != nil {
			return fmt.Errorf("signal process group: %w; direct PID fallback: %w", groupErr, directErr)
		}
		return nil
	}
}

func terminateRecord(record componentRecord) error {
	if err := signalOwnedRecord(record, syscall.SIGTERM); err != nil {
		return err
	}
	if waitForPIDExit(record.PID, shutdownTimeout) && waitForProcessGroupExit(record.PGID, shutdownTimeout) {
		return nil
	}
	// The leading process may have exited while a child still occupies its
	// original process group. Only a still-verified leader authorizes another
	// group signal; otherwise report the surviving group rather than risking a
	// reused PGID.
	if !recordMatchesLiveProcess(record) {
		return errors.New("component leader exited but its owned process group remains live")
	}
	if err := signalOwnedRecord(record, syscall.SIGKILL); err != nil {
		return err
	}
	if waitForPIDExit(record.PID, shutdownTimeout) && waitForProcessGroupExit(record.PGID, shutdownTimeout) {
		return nil
	}
	return errors.New("component process tree remained live after SIGTERM and SIGKILL")
}

// terminateCooperativeRecord gives the verified component leader the first
// opportunity to drain its own children. A surviving group after its leader
// exits is unresolved: its numeric PGID alone is never authority to signal it.
func terminateCooperativeRecord(record componentRecord, grace time.Duration) error {
	if record.PID <= 0 || record.PGID != record.PID {
		return errors.New("record does not identify a dedicated owned process group")
	}
	if !recordMatchesLiveProcess(record) {
		return errors.New("record does not match a live owned process")
	}
	if err := syscall.Kill(record.PID, syscall.SIGTERM); err != nil {
		return fmt.Errorf("signal owned component leader: %w", err)
	}
	if waitForPIDExit(record.PID, grace) {
		if waitForProcessGroupExit(record.PGID, shutdownTimeout) {
			return nil
		}
		return errors.New("component leader exited but its process group remains live; group ownership is unresolved")
	}
	// A still-live leader must be revalidated by terminateRecord before it may
	// authorize the existing bounded process-group escalation.
	return terminateRecord(record)
}

// Modern scope cleanup never expands kill authority to a numeric process
// group. The leader gets its clean-shutdown grace; the later coalition drain
// handles independently verified leftovers.
func terminateScopedLeader(name string, record componentRecord) error {
	if !recordMatchesLiveProcess(record) {
		return errors.New("component leader identity is unresolved")
	}
	signal := syscall.SIGTERM
	if name == "postgres" {
		signal = syscall.SIGINT
	}
	if err := syscall.Kill(record.PID, signal); err != nil && !errors.Is(err, syscall.ESRCH) {
		return err
	}
	grace := shutdownTimeout
	if name == "api" || name == "worker" {
		grace = cooperativeShutdownTimeout
	}
	if waitForOwnedRecordExit(record, grace) {
		return nil
	}
	return errors.New("component clean-shutdown deadline exceeded")
}

func waitForOwnedRecordExit(record componentRecord, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		info, err := processBSDInfoIncludingZombies(record.PID)
		if errors.Is(err, syscall.ESRCH) || (err == nil && (binary.LittleEndian.Uint32(info[4:]) == 5 || processIdentityFromBSD(info) != record.StartIdentity)) {
			return true
		}
		if err != nil || time.Now().After(deadline) {
			return false
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func terminateComponentRecord(name string, record componentRecord) error {
	if name == "api" || name == "worker" {
		return terminateCooperativeRecord(record, cooperativeShutdownTimeout)
	}
	return terminateRecord(record)
}

func shutdownComponents(state *instanceState, children map[string]*exec.Cmd, statePath string) {
	for _, name := range []string{"api", "worker", "postgres", "temporal"} {
		record, exists := state.Components[name]
		if !exists || !componentMayBeLive(record) {
			continue
		}
		var cleanupErr error
		if state.ExecutionScopeID != "" {
			own, ownErr := processCoalitionIDs(os.Getpid())
			target, targetErr := processCoalitionIDs(record.PID)
			if ownErr != nil {
				cleanupErr = ownErr
			} else if targetErr != nil {
				cleanupErr = targetErr
			} else if own != target {
				cleanupErr = errors.New("component left its execution scope; signal refused")
			} else {
				cleanupErr = terminateScopedLeader(name, record)
			}
		} else {
			cleanupErr = terminateComponentRecord(name, record)
		}
		if err := cleanupErr; err == nil {
			now := time.Now().UTC()
			record.ExitedAt = &now
		} else {
			record.ExitError = "cleanup could not confirm this component exited: " + err.Error()
		}
		state.Components[name] = record
		_ = writeState(statePath, *state)
	}
}

func allRecordedComponentsStopped(state instanceState) bool {
	for _, record := range state.Components {
		// A reused PID, a surviving group, or incomplete ownership metadata
		// cannot certify quiescence, even when the recorded leader has exited.
		if componentMayBeLive(record) {
			return false
		}
	}
	return true
}

func sameRuntimeGeneration(first, second instanceState) bool {
	return first.StartedAt.Equal(second.StartedAt) &&
		first.Supervisor.PID == second.Supervisor.PID &&
		first.Supervisor.PGID == second.Supervisor.PGID &&
		first.Supervisor.StartIdentity == second.Supervisor.StartIdentity &&
		first.Supervisor.Executable == second.Supervisor.Executable
}

func stop(ctx launchContext) error {
	err := stopInstance(ctx)
	if errors.Is(err, errOwnershipInspection) {
		return fmt.Errorf("%w; resolve the inspection issue and retry the stop operation", err)
	}
	return err
}

func stopInstance(ctx launchContext) error {
	control, err := acquireLock(ctx.Instance.ControlPath, false)
	if err != nil {
		return fmt.Errorf("acquire stop control lock: %w", err)
	}
	defer releaseLock(control)
	state, err := readState(ctx.Instance.StatePath)
	if errors.Is(err, os.ErrNotExist) {
		if err := terminateOwnedProcesses(ctx, instanceState{}); err != nil {
			return err
		}
		instanceLock, err := acquireLock(ctx.Instance.LockPath, true)
		if err != nil {
			return err
		}
		defer releaseLock(instanceLock)
		if latest, err := readState(ctx.Instance.StatePath); err == nil {
			if err := validateStateIdentity(ctx, latest); err != nil {
				return err
			}
			if err := requireExecutionReceipt(ctx, latest); err != nil {
				return err
			}
			return completeStoppedState(ctx, latest)
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return retireOwnedExecutionScopes(ctx)
	}
	if err != nil {
		return err
	}
	if err := validateStateIdentity(ctx, state); err != nil {
		return err
	}
	initialState := state
	if err := requireExecutionReceipt(ctx, state); err != nil {
		return err
	}
	witnesses := make(executionWitnesses)
	ownedBeforeShutdown, err := inspectOwnedProcesses(ctx, state, witnesses)
	if err != nil {
		return err
	}
	// The supervisor is the owner of component shutdown. Ask it to drain first
	// while holding the stop control lock, then reload its final state before
	// handling any remaining groups. Signaling components concurrently with its
	// cleanup could deliver a second TERM while a worker is draining.
	durableOwnership := state.ExecutionScopeID != "" || state.OwnershipVerified
	supervisorOwned := !durableOwnership
	for _, member := range ownedBeforeShutdown {
		if member.PID == state.Supervisor.PID && member.Identity == state.Supervisor.StartIdentity {
			supervisorOwned = true
		}
	}
	if supervisorOwned && recordMatchesLiveProcess(state.Supervisor) {
		if err := syscall.Kill(state.Supervisor.PID, syscall.SIGTERM); err != nil && !errors.Is(err, syscall.ESRCH) {
			return fmt.Errorf("signal verified supervisor: %w", err)
		}
		if !waitForOwnedRecordExit(state.Supervisor, supervisorShutdownTimeout) {
			if err := drainOwnedProcesses(ctx, state, ownedBeforeShutdown, witnesses); err != nil {
				return fmt.Errorf("supervisor cleanup exceeded its deadline: %w", err)
			}
		}
	} else if supervisorMayBeLive(state.Supervisor) && state.ExecutionScopeID == "" {
		return errors.New("supervisor ownership is unresolved; refusing concurrent component termination")
	}
	// A new supervisor could start after the old one exits. Reserve its same
	// instance lock before re-reading state; a live or concurrently starting
	// successor owns that lock and must never be signaled by this stop request.
	instanceLock, err := acquireLock(ctx.Instance.LockPath, true)
	if err != nil {
		return fmt.Errorf("reserve stopped instance before registry readback: %w", err)
	}
	defer releaseLock(instanceLock)
	state, err = readState(ctx.Instance.StatePath)
	if err != nil {
		return fmt.Errorf("read runtime registry after supervisor shutdown: %w", err)
	}
	if err := validateStateIdentity(ctx, state); err != nil {
		return err
	}
	if !sameRuntimeGeneration(initialState, state) {
		return errors.New("runtime generation changed during stop; refusing to signal or overwrite its registry")
	}
	failed := make([]string, 0)
	for _, name := range []string{"api", "worker", "postgres", "temporal"} {
		if record, exists := state.Components[name]; exists && componentMayBeLive(record) {
			var cleanupErr error
			if durableOwnership {
				for _, member := range ownedBeforeShutdown {
					if member.PID == record.PID && member.Identity == record.StartIdentity {
						cleanupErr = terminateScopedLeader(name, record)
						break
					}
				}
			} else {
				cleanupErr = terminateComponentRecord(name, record)
			}
			if cleanupErr != nil && componentMayBeLive(record) {
				failed = append(failed, name+": "+cleanupErr.Error())
			}
		}
	}
	if err := drainOwnedProcesses(ctx, state, ownedBeforeShutdown, witnesses); err != nil {
		return fmt.Errorf("verify instance-wide shutdown: %w", err)
	}
	// A verified child cleanup can resolve an earlier group-drain failure.
	durableScope := state.ExecutionScopeID != "" || state.OwnershipVerified
	if durableScope || (allRecordedComponentsStopped(state) && !supervisorMayBeLive(state.Supervisor)) {
		failed = nil
	}
	if !durableScope && (len(failed) > 0 || !allRecordedComponentsStopped(state) || supervisorMayBeLive(state.Supervisor)) {
		if len(failed) > 0 {
			return fmt.Errorf("could not safely stop live component groups: %s", strings.Join(failed, ", "))
		}
		return errors.New("JobCtrl may still have live recorded processes or unverifiable component ownership after stop")
	}
	return completeStoppedState(ctx, state)
}

func requireExecutionReceipt(ctx launchContext, state instanceState) error {
	if state.ExecutionScopeID == "" || (state.OwnershipVerified && state.StoppedAt != nil) {
		return nil
	}
	scopes, err := readOwnedExecutionScopes(ctx)
	if err != nil {
		return err
	}
	for _, scope := range scopes {
		if scope.ID == state.ExecutionScopeID {
			return nil
		}
	}
	return errors.New("the runtime execution receipt is missing; preserve the registry and workspace for recovery")
}

func completeStoppedState(ctx launchContext, state instanceState) error {
	if state.ExecutionScopeID == "" && !state.OwnershipVerified && (len(state.Components) > 0 || state.Supervisor != (componentRecord{})) {
		return errUntrackedOwnership
	}
	// Preserve an exact proof for every verified scope before recording the
	// stopped registry, so an interrupted Stop can recover after kernel reap.
	if err := attestStoppedExecutionScopes(ctx); err != nil {
		return fmt.Errorf("persist stopped execution proofs: %w", err)
	}
	// Publish the verified stopped proof before retiring its receipt. A
	// process interruption must never leave an active-looking registry with
	// the only durable ownership record already deleted.
	now := time.Now().UTC()
	state.StoppedAt = &now
	state.OwnershipVerified = true
	if err := writeState(ctx.Instance.StatePath, state); err != nil {
		return err
	}
	if stopCompletionCheckpoint != nil {
		if err := stopCompletionCheckpoint("stopped-proof-durable"); err != nil {
			return err
		}
	}
	if err := retireOwnedExecutionScopes(ctx); err != nil {
		return fmt.Errorf("processes are stopped; retire execution records: %w", err)
	}
	if stopCompletionCheckpoint != nil {
		if err := stopCompletionCheckpoint("execution-receipts-retired"); err != nil {
			return err
		}
	}
	return nil
}

func status(ctx launchContext, output io.Writer, jsonOutput bool) error {
	state, err := readState(ctx.Instance.StatePath)
	if err == nil {
		if err := requireExecutionReceipt(ctx, state); err != nil {
			return err
		}
	}
	processes, ownershipErr := inspectOwnedProcesses(ctx, state)
	if ownershipErr != nil {
		return ownershipErr
	}
	if errors.Is(err, os.ErrNotExist) && len(processes) > 0 {
		if jsonOutput {
			return json.NewEncoder(output).Encode(map[string]any{"status": "orphaned", "components": map[string]any{}})
		}
		_, err := io.WriteString(output, "JobCtrl has remaining owned processes; run jobctrl stop to clean them up.\n")
		return err
	}
	if errors.Is(err, os.ErrNotExist) {
		if jsonOutput {
			_, _ = io.WriteString(output, "{\"status\":\"stopped\",\"components\":{}}\n")
		} else {
			_, _ = io.WriteString(output, "JobCtrl is stopped.\n")
		}
		return nil
	}
	if err != nil {
		return err
	}
	if err := validateStateIdentity(ctx, state); err != nil {
		return err
	}
	differentRelease := validateStateBinding(ctx, state) != nil
	type componentStatus struct {
		State       string     `json:"state"`
		PID         int        `json:"pid"`
		Log         string     `json:"log"`
		ExitedAt    *time.Time `json:"exitedAt,omitempty"`
		ExitError   string     `json:"exitError,omitempty"`
		HealthError string     `json:"healthError,omitempty"`
	}
	components := map[string]componentStatus{}
	allReady := true
	var probeCleanupErr error
	workerRecord := state.Components["worker"]
	apiRecord := state.Components["api"]
	apiWorkerHealth := errors.New("API is not running")
	if !differentRelease && recordMatchesLiveProcess(apiRecord) && recordMatchesLiveProcess(workerRecord) {
		apiWorkerHealth = probeAPIWorker(ctx, apiRecord, workerRecord)
	}
	for _, name := range []string{"postgres", "worker", "api"} {
		record, found := state.Components[name]
		live := found && recordMatchesLiveProcess(record)
		stateName := "stopped"
		var healthError string
		if live {
			stateName = "running"
			if record.ExitError != "" {
				stateName, healthError, allReady = "unhealthy", record.ExitError, false
			}
			if !differentRelease && name == "postgres" {
				if probeErr := postgresHealthProbe(context.Background(), ctx, ctx); probeErr != nil {
					stateName = "unhealthy"
					allReady = false
					healthError = probeErr.Error()
					var cleanupErr *postgresProbeCleanupError
					if errors.As(probeErr, &cleanupErr) {
						probeCleanupErr = fmt.Errorf("PostgreSQL health probe cleanup incomplete; preserve its receipt and run jobctrl stop: %w", probeErr)
						healthError = probeCleanupErr.Error()
					}
				}
			}
			if !differentRelease && (name == "worker" || name == "api") && apiWorkerHealth != nil {
				stateName = "unhealthy"
				allReady = false
			}
		} else {
			allReady = false
			if found && componentMayBeLive(record) {
				stateName = "orphaned"
			} else if found && record.ExitedAt == nil {
				stateName = "stale"
			}
		}
		components[name] = componentStatus{stateName, record.PID, record.LogPath, record.ExitedAt, record.ExitError, healthError}
	}
	supervisorLive := recordMatchesLiveProcess(state.Supervisor)
	overall := "stopped"
	if allReady && supervisorLive {
		overall = "running"
	} else if !allReady && supervisorLive {
		overall = "degraded"
	} else if allReady {
		overall = "orphaned"
	} else if stateHasLiveProcesses(state) {
		// A dead leader can leave an occupied group, and a reused PID cannot
		// establish quiescence. Neither is a verified stopped runtime.
		overall = "orphaned"
	}
	if differentRelease {
		overall = "different-release"
	}
	if state.BuildID == "source" && supervisorLive {
		overall = "source-running"
		// The source supervisor owns its own component records; reporting the
		// empty native component map as stopped would be misleading.
		components = map[string]componentStatus{}
	}
	if state.StoppedAt != nil && !stateHasLiveProcesses(state) {
		overall = "stopped"
	}
	if overall == "stopped" && len(processes) > 0 {
		overall = "orphaned"
	}
	if state.OwnershipVerified && state.StoppedAt != nil && len(processes) == 0 {
		overall = "stopped"
	}
	if state.ExecutionScopeID == "" && !state.OwnershipVerified && (len(state.Components) > 0 || state.Supervisor != (componentRecord{})) && overall == "stopped" {
		overall = "ownership-unverified"
	}

	if jsonOutput {
		err := json.NewEncoder(output).Encode(struct {
			Status        string                     `json:"status"`
			InstanceID    string                     `json:"instanceId"`
			StateDir      string                     `json:"stateDir"`
			SupervisorPID int                        `json:"supervisorPid"`
			Components    map[string]componentStatus `json:"components"`
		}{overall, state.InstanceID, state.CanonicalStateDir, state.Supervisor.PID, components})
		return errors.Join(err, probeCleanupErr)
	}
	if overall == "source-running" {
		_, err := fmt.Fprintf(output, "JobCtrl: source supervisor running (pid=%d). Use corepack pnpm dev:status in its checkout for component health.\n", state.Supervisor.PID)
		return errors.Join(err, probeCleanupErr)
	}
	if _, err := fmt.Fprintf(output, "JobCtrl: %s\n", overall); err != nil {
		return errors.Join(err, probeCleanupErr)
	}
	for _, name := range []string{"postgres", "worker", "api"} {
		item := components[name]
		if _, err := fmt.Fprintf(output, "%-9s %-8s pid=%d\n", name, item.State, item.PID); err != nil {
			return errors.Join(err, probeCleanupErr)
		}
		if item.HealthError != "" {
			if _, err := fmt.Fprintf(output, "  health: %s\n", item.HealthError); err != nil {
				return errors.Join(err, probeCleanupErr)
			}
		}
		if item.ExitedAt != nil && item.ExitError != "" {
			if _, err := fmt.Fprintf(output, "  exit: %s\n", item.ExitError); err != nil {
				return errors.Join(err, probeCleanupErr)
			}
		}
	}
	return probeCleanupErr
}
func logs(ctx launchContext, args []string, output io.Writer) error {
	if len(args) > 1 || (len(args) == 1 && args[0] == "--follow") {
		return errors.New("usage: jobctrl logs [postgres|worker|api|supervisor]; logs are bounded to the last 200 lines")
	}
	if len(args) == 0 {
		for _, name := range []string{"postgres", "worker", "api", "supervisor"} {
			fmt.Fprintf(output, "== %s ==\n", name)
			if err := tailFile(filepath.Join(ctx.Instance.LogDir, name+".log"), logLineLimit, output); err != nil {
				return err
			}
		}
		return nil
	}
	name := args[0]
	if name != "postgres" && name != "worker" && name != "api" && name != "supervisor" {
		return fmt.Errorf("unknown component %q", name)
	}
	return tailFile(filepath.Join(ctx.Instance.LogDir, name+".log"), logLineLimit, output)
}
func tailFile(path string, limit int, output io.Writer) error {
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer file.Close()
	lines := make([]string, 0, limit)
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		if len(lines) == limit {
			copy(lines, lines[1:])
			lines[len(lines)-1] = scanner.Text()
		} else {
			lines = append(lines, scanner.Text())
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	for _, line := range lines {
		fmt.Fprintln(output, line)
	}
	return nil
}
func openURL(ctx launchContext) error {
	state, err := readState(ctx.Instance.StatePath)
	if err != nil {
		return errors.New("JobCtrl is not running")
	}
	if err := validateStateBinding(ctx, state); err != nil {
		return err
	}
	api, apiFound := state.Components["api"]
	worker, workerFound := state.Components["worker"]
	if !apiFound || !workerFound || !recordMatchesLiveProcess(api) || !recordMatchesLiveProcess(worker) || probeAPIWorker(ctx, api, worker) != nil {
		return errors.New("JobCtrl API is not running")
	}
	return openBrowser(fmt.Sprintf("http://127.0.0.1:%d", ctx.Manifest.Ports.API))
}
func version(ctx launchContext, output io.Writer, jsonOutput bool) error {
	manifestBytes, err := os.ReadFile(filepath.Join(ctx.PayloadRoot, "manifest.json"))
	if err != nil {
		return err
	}
	digest := sha256.Sum256(manifestBytes)
	if jsonOutput {
		return json.NewEncoder(output).Encode(struct {
			Version          string `json:"version"`
			BuildID          string `json:"buildId"`
			ManifestSHA256   string `json:"manifestSha256"`
			LauncherProtocol int    `json:"launcherProtocol"`
		}{ctx.Distribution.AppVersion, ctx.Distribution.BuildID, hex.EncodeToString(digest[:]), launcherProtocol})
	}
	_, err = fmt.Fprintf(output, "JobCtrl %s (%s)\nmanifest sha256: %s\n", ctx.Distribution.AppVersion, ctx.Distribution.BuildID, hex.EncodeToString(digest[:]))
	return err
}
func dispatchPython(ctx launchContext, args []string) error {
	if !usesPythonApplication(ctx.Manifest) || ctx.Manifest.SchemaVersion != 2 {
		return errors.New("the selected payload does not implement the canonical Python application CLI")
	}
	if err := checkDatabasePublication(filepath.Join(ctx.Instance.StateDir, "jobctrl.db")); err != nil {
		return err
	}
	python := filepath.Join(ctx.PayloadRoot, "python", "bin", "python3")
	argv := append([]string{python, "-I", "-B", "-m", "jobctrl"}, args...)
	// An installed selector must retain its shared selection lock for the
	// lifetime of the Python command. Without this handoff, Go closes the lock
	// on exec and lifecycle operations can snapshot while that command writes.
	restore, err := ctx.selection.InheritOnExec()
	if err != nil {
		return fmt.Errorf("retain release selection lock for command: %w", err)
	}
	defer restore()
	return execPayload(ownedProcessEnvironment(ctx), python, argv[1:]...)
}

func dispatchApplyWorker(ctx launchContext) error {
	if err := checkDatabasePublication(filepath.Join(ctx.Instance.StateDir, "jobctrl.db")); err != nil {
		return err
	}
	python := filepath.Join(ctx.PayloadRoot, "python", "bin", "python3")
	restore, err := ctx.selection.InheritOnExec()
	if err != nil {
		return fmt.Errorf("retain release selection lock for Apply worker: %w", err)
	}
	defer restore()
	return execPayload(ownedProcessEnvironment(ctx), python, "-I", "-B", "-m", "jobctrl.apply.execution")
}
