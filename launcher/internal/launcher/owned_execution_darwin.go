//go:build darwin

package launcher

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"github.com/ebarti/jobctrl/launcher/internal/release"
)

const executionScopeVariable = "JOBCTRL_EXECUTION_SCOPE"
const executionHelperArgument = "__scope-executor"
const applyExecutionArgument = "__apply-execution"
const applyWorkerArgument = "__apply-worker"
const applyExecutionVariable = "JOBCTRL_APPLY_EXECUTION_SCOPE"
const executionQASandboxVariable = "JOBCTRL_EXECUTION_QA_SANDBOX"
const executionQASandboxSelector = "loopback-only-v1"

// This internal selector can only add this fixed restriction at each payload
// boundary. It never supplies a profile, executable, or authorization bypass.
const executionQASandboxProfile = `(version 1)
(allow default)
(deny network-outbound (remote ip))
(allow network-outbound (remote ip "localhost:*"))
(deny file-read* (regex #"/Library/Keychains(/|$)"))
(deny file-write* (regex #"/Library/Keychains(/|$)"))
(deny mach-lookup (global-name-regex #"^com[.]apple[.](security|Security).*"))
(deny process-exec (literal "/usr/bin/security"))`

type executionScope struct {
	SchemaVersion int       `json:"schemaVersion"`
	ID            string    `json:"id"`
	InstanceID    string    `json:"instanceId"`
	StateDir      string    `json:"stateDir"`
	RuntimeHome   string    `json:"runtimeHome"`
	BootSession   string    `json:"bootSession"`
	JobLabel      string    `json:"jobLabel"`
	Domain        string    `json:"domain"`
	RootPID       int       `json:"rootPid"`
	RootIdentity  string    `json:"rootIdentity"`
	CoalitionIDs  [2]uint64 `json:"coalitionIds"`
	Purpose       string    `json:"purpose,omitempty"`
}

type executionHello struct {
	PID       int    `json:"pid"`
	Challenge string `json:"challenge"`
}
type executionCommand struct {
	Executable             string
	Arguments, Environment []string
	Directory              string
	PostgresProbe          bool `json:",omitempty"`
}
type executionControl struct {
	Signal int `json:"signal"`
}

type executionResult struct {
	Code            int    `json:"code"`
	Failed          bool   `json:"failed"`
	CleanupError    string `json:"cleanupError,omitempty"`
	CleanupCategory string `json:"cleanupCategory,omitempty"`
}
type ownedExecutionExitError struct{ code int }

func (e ownedExecutionExitError) Error() string {
	return fmt.Sprintf("owned execution exited with status %d", e.code)
}
func (e ownedExecutionExitError) ExitCode() int { return e.code }

// This error never grants cleanup authority. Its closed category carries only
// an operator-facing reason from the authenticated helper to the controller.
type executionCensusError struct{ cause error }

func (e executionCensusError) Error() string { return e.cause.Error() }
func (e executionCensusError) Unwrap() error { return e.cause }

type ownedExecutionCleanupError struct{ detail, category string }

func (e ownedExecutionCleanupError) Error() string                { return e.detail }
func (e ownedExecutionCleanupError) ApplyCleanupCategory() string { return e.category }

func executionCleanupCategory(err error) string {
	var census executionCensusError
	if errors.As(err, &census) && (errors.Is(census, syscall.EPERM) || errors.Is(census, syscall.EACCES)) {
		return "inspection_denied"
	}
	return ""
}

// PROC_PIDCOALITIONINFO (Darwin sys/proc_info.h) is five uint64 slots;
// resource and jetsam are the first two. IDs survive reparenting and setsid.
func processCoalitionIDs(pid int) ([2]uint64, error) {
	var ids [2]uint64
	var raw [40]byte
	n, _, errno := syscall.Syscall6(syscall.SYS_PROC_INFO, 2, uintptr(pid), 20, 0, uintptr(unsafe.Pointer(&raw[0])), uintptr(len(raw)))
	if errno != 0 {
		return ids, errno
	}
	if n != uintptr(len(raw)) {
		return ids, errors.New("incomplete kernel coalition identity")
	}
	ids = [2]uint64{binary.LittleEndian.Uint64(raw[:8]), binary.LittleEndian.Uint64(raw[8:16])}
	if ids[0] == 0 || ids[1] == 0 {
		return ids, errors.New("missing kernel coalition identity")
	}
	return ids, nil
}
func executionBootSession() (string, error) {
	value, err := syscall.Sysctl("kern.bootsessionuuid")
	if err != nil {
		return "", err
	}
	value = strings.ToLower(strings.TrimSpace(value))
	if !validExecutionBootSession(value) {
		return "", errors.New("invalid boot session identity")
	}
	return value, nil
}

func validExecutionBootSession(value string) bool {
	if len(value) != 36 {
		return false
	}
	for i, c := range value {
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if c != '-' {
				return false
			}
		} else if !strings.ContainsRune("0123456789abcdef", c) {
			return false
		}
	}
	return true
}
func executionIDValid(id string) bool {
	if len(id) != 32 {
		return false
	}
	for _, c := range id {
		if !strings.ContainsRune("0123456789abcdef", c) {
			return false
		}
	}
	return true
}
func executionScopeDirectory(ctx launchContext, create bool) (string, error) {
	dir := filepath.Join(filepath.Dir(ctx.Instance.StatePath), "executions")
	if create {
		if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return "", err
		}
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm() != 0700 || !ok || int(stat.Uid) != os.Getuid() {
		return "", errors.New("unsafe execution receipt directory")
	}
	return dir, nil
}
func validateExecutionScope(ctx launchContext, s executionScope) error {
	if s.Purpose != "" && s.Purpose != "apply" && s.Purpose != "source" {
		return errors.New("invalid execution scope purpose")
	}
	if s.SchemaVersion != 1 || !executionIDValid(s.ID) || s.InstanceID != ctx.Instance.ID || s.StateDir != ctx.Instance.StateDir || s.RuntimeHome != ctx.Instance.RuntimeHome || s.RootPID <= 0 || s.RootIdentity == "" || len(s.RootIdentity) > 128 || s.CoalitionIDs[0] == 0 || s.CoalitionIDs[1] == 0 || s.JobLabel != "dev.jobctrl.exec."+ctx.Instance.ID+"."+s.ID {
		return errors.New("invalid execution scope receipt")
	}
	if s.Domain != "gui/"+strconv.Itoa(os.Getuid()) && s.Domain != "user/"+strconv.Itoa(os.Getuid()) {
		return errors.New("foreign execution domain")
	}
	parts := strings.Split(s.RootIdentity, ":")
	if len(parts) != 3 || parts[0] != strconv.Itoa(s.RootPID) {
		return errors.New("invalid execution root identity")
	}
	seconds, secErr := strconv.ParseUint(parts[1], 10, 64)
	micros, microErr := strconv.ParseUint(parts[2], 10, 64)
	if secErr != nil || microErr != nil || seconds == 0 || micros >= 1000000 {
		return errors.New("invalid execution root identity")
	}
	if !validExecutionBootSession(s.BootSession) {
		return errors.New("invalid execution boot receipt")
	}
	return nil
}
func executionReceiptTemporaryName(name string) bool {
	// writeJSONAtomic uses .<final basename>.<random 32hex nonce>.
	return len(name) == 71 && name[0] == '.' && name[33:39] == ".json." && executionIDValid(name[1:33]) && executionIDValid(name[39:])
}

func readOwnedExecutionScopes(ctx launchContext) ([]executionScope, error) {
	dir, err := executionScopeDirectory(ctx, false)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	if len(entries) > 10000 {
		return nil, errors.New("execution receipt bound exceeded")
	}
	scopes := make([]executionScope, 0, len(entries))
	for _, entry := range entries {
		if executionReceiptTemporaryName(entry.Name()) {
			// A producer can crash before atomic publication. These private
			// files never authorize work and are preserved for investigation.
			file, err := os.OpenFile(filepath.Join(dir, entry.Name()), os.O_RDONLY|syscall.O_NOFOLLOW, 0)
			if err != nil {
				return nil, err
			}
			info, err := file.Stat()
			file.Close()
			if err != nil {
				return nil, err
			}
			stat, ok := info.Sys().(*syscall.Stat_t)
			if !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() > 16384 || !ok || int(stat.Uid) != os.Getuid() {
				return nil, errors.New("unsafe temporary execution receipt")
			}
			continue
		}
		id := strings.TrimSuffix(entry.Name(), ".json")
		if entry.Name() != id+".json" || !executionIDValid(id) {
			return nil, errors.New("unfamiliar execution receipt")
		}
		file, err := os.OpenFile(filepath.Join(dir, entry.Name()), os.O_RDONLY|syscall.O_NOFOLLOW, 0)
		if err != nil {
			return nil, err
		}
		info, statErr := file.Stat()
		if statErr != nil {
			file.Close()
			return nil, statErr
		}
		stat, ok := info.Sys().(*syscall.Stat_t)
		if !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() > 16384 || !ok || int(stat.Uid) != os.Getuid() || stat.Nlink != 1 {
			file.Close()
			return nil, errors.New("unsafe execution receipt")
		}
		raw, readErr := io.ReadAll(io.LimitReader(file, 16385))
		file.Close()
		var scope executionScope
		err = readErr
		if err == nil {
			err = decodeExecutionReceipt(raw, &scope)
		}
		if err != nil {
			return nil, errors.New("malformed execution receipt")
		}
		if scope.ID != id {
			return nil, errors.New("execution receipt filename mismatch")
		}
		if err = validateExecutionScope(ctx, scope); err != nil {
			return nil, err
		}
		scopes = append(scopes, scope)
	}
	return scopes, nil
}

// Receipt keys have one exact spelling. encoding/json alone accepts duplicate
// fields and case-insensitive aliases, so check the object before struct decode.
func decodeExecutionReceipt(raw []byte, scope *executionScope) error {
	allowed := map[string]bool{"schemaVersion": true, "id": true, "instanceId": true, "stateDir": true, "runtimeHome": true, "bootSession": true, "jobLabel": true, "domain": true, "rootPid": true, "rootIdentity": true, "coalitionIds": true, "purpose": true}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') {
		return errors.New("invalid execution receipt object")
	}
	seen := map[string]bool{}
	for decoder.More() {
		token, err = decoder.Token()
		key, ok := token.(string)
		if err != nil || !ok || !allowed[key] || seen[key] {
			return errors.New("unfamiliar or repeated execution receipt key")
		}
		seen[key] = true
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			return err
		}
	}
	if token, err = decoder.Token(); err != nil || token != json.Delim('}') {
		return errors.New("invalid execution receipt end")
	}
	for key := range allowed {
		if key != "purpose" && !seen[key] {
			return errors.New("incomplete execution receipt")
		}
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		return errors.New("trailing execution receipt")
	}
	*scope = executionScope{}
	if err := json.Unmarshal(raw, scope); err != nil {
		return err
	}
	if seen["purpose"] && scope.Purpose != "apply" && scope.Purpose != "source" {
		return errors.New("invalid execution receipt purpose")
	}
	return nil
}

var executionProcessIDs = userProcessIDs
var executionProcessCoalitions = processCoalitionIDs

// The first two fields of XNU's coalition_resource_usage are monotonic task
// starts and exits, read together under the coalition lock. Unlike a system
// PID inventory, their difference is an atomic scope-local liveness count.
// The caller still needs an authenticated scope and, before signalling any
// member, the existing PID/start/coalition identity checks.
func coalitionTaskCounts(id uint64) ([2]uint64, error) {
	var counts [2]uint64
	if id == 0 {
		return counts, errors.New("missing resource coalition identity")
	}
	size := uintptr(unsafe.Sizeof(counts))
	_, _, errno := syscall.Syscall6(459, 1, uintptr(unsafe.Pointer(&id)), uintptr(unsafe.Pointer(&counts[0])), uintptr(unsafe.Pointer(&size)), 0, 0) // SYS_coalition_info, COALITION_INFO_RESOURCE_USAGE
	if errno != 0 {
		return counts, errno
	}
	if size < unsafe.Sizeof(counts) || counts[0] == 0 || counts[1] > counts[0] {
		return counts, errors.New("invalid resource coalition task counts")
	}
	return counts, nil
}

func coalitionActiveTaskCount(id uint64) (uint64, error) {
	counts, err := coalitionTaskCounts(id)
	return counts[0] - counts[1], err
}

var readCoalitionActiveTaskCount = coalitionActiveTaskCount

func executionMembers(ids [2]uint64) ([]ownedProcess, error) {
	// An enumerated parent can fork and disappear before inspection, and a
	// live exec can temporarily have no inspectable coalition. Neither case
	// certifies zero: require another complete pass before reporting cleanup.
	var previousEmpty map[int]executionProcessObservation
	var inspectionErr error
	for attempt := 0; attempt < 32; attempt++ {
		// The only scope member omitted by executionProcessInventory is this
		// very process. A zero count, or one counting only this authenticated
		// helper, is a direct kernel zero proof and cannot hide a fork handoff.
		count, countErr := readCoalitionActiveTaskCount(ids[0])
		self, selfErr := processCoalitionIDs(os.Getpid())
		known := countErr == nil && selfErr == nil
		if known {
			allowed := uint64(0)
			if self == ids {
				allowed = 1
			}
			if count < allowed {
				return nil, errors.New("resource coalition count omitted the current helper")
			}
			if count == allowed {
				return nil, nil
			}
		}
		observed, inventory, complete, err := executionProcessInventory(executionProcessIDs, executionProcessCoalitions)
		var members []ownedProcess
		for _, member := range observed {
			if member.CoalitionIDs == ids {
				members = append(members, member)
			}
		}
		if len(members) > 0 && (err == nil || known) {
			// A partial census can identify safe signal targets, but it can
			// never establish zero: the scope counter must still reach zero.
			return members, nil
		}
		if err != nil && !known {
			return nil, executionCensusError{err}
		}
		if known {
			// The scope still contains an unobserved task. Retry; neither an
			// empty sampled inventory nor unrelated PID changes retire it. A
			// just-signalled task may disappear from the PID list before its
			// kernel task count falls, even if another PID cannot be inspected.
			if err != nil {
				inspectionErr = err
			}
			previousEmpty = nil
			time.Sleep(25 * time.Millisecond)
		} else if complete {
			if previousEmpty != nil && maps.Equal(previousEmpty, inventory) {
				return members, nil
			}
			previousEmpty = inventory
		} else {
			previousEmpty = nil
		}
	}
	uncertain := errors.New("execution member census remained uncertain; cleanup could not verify zero")
	if inspectionErr != nil {
		return nil, executionCensusError{errors.Join(uncertain, inspectionErr)}
	}
	return nil, uncertain
}

func signalExecutionRoot(ids [2]uint64, pid int, identity string, requested syscall.Signal) error {
	info, err := procInfo(pid, procPIDTBSDInfo, procBSDInfoSize)
	if errors.Is(err, syscall.ESRCH) {
		return nil
	}
	if err != nil {
		return err
	}
	if binary.LittleEndian.Uint32(info[4:]) == 5 {
		return nil
	}
	if int(binary.LittleEndian.Uint32(info[20:])) != os.Getuid() {
		return errors.New("execution root uid changed")
	}
	before := processIdentityFromBSD(info)
	if identity == "" {
		return errors.New("execution root identity unavailable")
	}
	if before != identity {
		return nil
	} // The recorded root exited; never signal a reused PID.
	currentIDs, err := processCoalitionIDs(pid)
	if errors.Is(err, syscall.ESRCH) {
		return nil
	}
	if err != nil {
		return err
	}
	if currentIDs != ids {
		return errors.New("execution root coalition changed")
	}
	after, err := processStartIdentity(pid)
	if errors.Is(err, syscall.ESRCH) {
		return nil
	}
	if err != nil {
		return err
	}
	if after != identity {
		return nil
	}
	err = syscall.Kill(pid, requested)
	if errors.Is(err, syscall.ESRCH) {
		return nil
	}
	return err
}

func signalExecutionMembers(ids [2]uint64, requested syscall.Signal) error {
	members, err := executionMembers(ids)
	if err != nil {
		return err
	}
	for _, member := range members {
		if err := signalExecutionRoot(ids, member.PID, member.Identity, requested); err != nil {
			return err
		}
	}
	return nil
}

func waitExecutionRoot(pid int, identity string, timeout time.Duration) (bool, error) {
	deadline := time.Now().Add(timeout)
	for {
		info, err := procInfo(pid, procPIDTBSDInfo, procBSDInfoSize)
		if errors.Is(err, syscall.ESRCH) {
			return true, nil
		}
		if err != nil {
			return false, err
		}
		if binary.LittleEndian.Uint32(info[4:]) == 5 || processIdentityFromBSD(info) != identity {
			return true, nil
		}
		if time.Now().After(deadline) {
			return false, nil
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func waitExecutionMembers(ids [2]uint64, timeout time.Duration) (bool, error) {
	deadline := time.Now().Add(timeout)
	for {
		members, err := executionMembers(ids)
		if err != nil {
			return false, err
		}
		if len(members) == 0 {
			return true, nil
		}
		if time.Now().After(deadline) {
			return false, nil
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func executionShutdownGrace(args []string) time.Duration {
	if len(args) > 0 && (args[0] == "start" || args[0] == "dev" || args[0] == "__supervise") {
		return supervisorShutdownTimeout
	}
	return cooperativeShutdownTimeout
}

var executionCommandGrace = executionShutdownGrace

func cleanupExecutionMembers(ids [2]uint64, rootPID int, rootIdentity string, args []string) error {
	// The command root owns ordered shutdown. Its descendants receive no
	// external signal until that owner exits or its existing grace expires.
	if err := signalExecutionRoot(ids, rootPID, rootIdentity, syscall.SIGTERM); err != nil {
		return err
	}
	return cleanupExecutionAfterRootSignal(ids, rootPID, rootIdentity, executionCommandGrace(args))
}

func cleanupExecutionAfterRootSignal(ids [2]uint64, rootPID int, rootIdentity string, grace time.Duration) error {
	if _, err := waitExecutionRoot(rootPID, rootIdentity, grace); err != nil {
		return err
	}
	return cleanupExecutionLeftovers(ids)
}

func cleanupExecutionLeftovers(ids [2]uint64) error {
	if err := signalExecutionMembers(ids, syscall.SIGTERM); err != nil {
		return err
	}
	if zero, err := waitExecutionMembers(ids, shutdownTimeout); err != nil {
		return err
	} else if zero {
		return nil
	}
	if err := signalExecutionMembers(ids, syscall.SIGKILL); err != nil {
		return err
	}
	if zero, err := waitExecutionMembers(ids, shutdownTimeout); err != nil {
		return err
	} else if !zero {
		return errors.New("owned execution members survived cleanup")
	}
	return nil
}

// A health command has no cooperative shutdown work. Kill only members of
// its dedicated, verified coalition, including children that escaped a process
// group or outlived their parent. Repeated censuses cover a final concurrent fork.
func cleanupPostgresProbeMembers(ids [2]uint64) error {
	deadline := time.Now().Add(2 * time.Second)
	for {
		members, err := executionMembers(ids)
		if err != nil {
			return err
		}
		if len(members) == 0 {
			return nil
		}
		for _, member := range members {
			if err := signalExecutionRoot(ids, member.PID, member.Identity, syscall.SIGKILL); err != nil {
				return err
			}
		}
		if time.Now().After(deadline) {
			return errors.New("PostgreSQL probe members survived cleanup")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func authenticatedOwnedExecution(ctx launchContext) (bool, error) {
	id := environmentMap(ctx.Environment)[executionScopeVariable]
	if id == "" {
		return false, nil
	}
	if !executionIDValid(id) {
		return false, errors.New("invalid execution scope authorization")
	}
	scopes, err := readOwnedExecutionScopes(ctx)
	if err != nil {
		return false, err
	}
	boot, err := executionBootSession()
	if err != nil {
		return false, err
	}
	ids, err := processCoalitionIDs(os.Getpid())
	if err != nil {
		return false, err
	}
	for _, scope := range scopes {
		if scope.ID == id && scope.BootSession == boot && scope.CoalitionIDs == ids {
			return true, nil
		}
	}
	return false, errors.New("execution scope authorization does not match this process")
}

// The helper admits no work until it receives both stdio and the authorized
// command over its parent's private socket. EOF before that point is inert.
func ownedExecutionHelper(args []string) (handled bool, resultErr error) {
	if len(args) == 0 || args[0] != executionHelperArgument {
		return false, nil
	}
	if len(args) != 3 || !executionIDValid(args[2]) || !filepath.IsAbs(args[1]) {
		return true, errors.New("invalid private execution helper arguments")
	}
	connection, err := net.DialUnix("unix", nil, &net.UnixAddr{Name: args[1], Net: "unix"})
	if err != nil {
		return true, errors.New("connect execution authorization")
	}
	defer connection.Close()
	_ = connection.SetDeadline(time.Now().Add(20 * time.Second))
	if err = json.NewEncoder(connection).Encode(executionHello{os.Getpid(), args[2]}); err != nil {
		return true, err
	}
	var data [1]byte
	rights := make([]byte, syscall.CmsgSpace(3*4))
	n, oobn, _, _, err := connection.ReadMsgUnix(data[:], rights)
	if err != nil {
		return true, errors.New("execution authorization was not received")
	}
	messages, err := syscall.ParseSocketControlMessage(rights[:oobn])
	if err != nil || n != 1 || data[0] != 1 || len(messages) != 1 {
		return true, errors.New("invalid execution descriptors")
	}
	fds, err := syscall.ParseUnixRights(&messages[0])
	if err != nil {
		return true, err
	}
	defer func() {
		for _, fd := range fds {
			syscall.Close(fd)
		}
	}()
	if len(fds) != 3 {
		return true, errors.New("invalid execution descriptor count")
	}
	decoder := json.NewDecoder(io.LimitReader(connection, 8<<20))
	decoder.DisallowUnknownFields()
	var command executionCommand
	if err = decoder.Decode(&command); err != nil {
		return true, errors.New("execution authorization was interrupted")
	}
	if !filepath.IsAbs(command.Executable) || !filepath.IsAbs(command.Directory) {
		return true, errors.New("invalid authorized command")
	}
	_ = connection.SetDeadline(time.Time{})
	reported := false
	defer func() {
		// Once authorized, report the actual helper failure over the private
		// connection whenever the controller is still listening. EOF alone
		// cannot explain which part of cleanup failed.
		if resultErr != nil && !reported {
			_ = json.NewEncoder(connection).Encode(executionResult{Code: 1, CleanupError: resultErr.Error(), CleanupCategory: executionCleanupCategory(resultErr)})
		}
	}()
	child := exec.Command(command.Executable, command.Arguments...)
	if command.PostgresProbe {
		child = payloadCommand(command.Environment, command.Executable, command.Arguments...)
	}
	child.Env = command.Environment
	child.Dir = command.Directory
	// os.File owns each descriptor from this point.
	files := []*os.File{os.NewFile(uintptr(fds[0]), "stdin"), os.NewFile(uintptr(fds[1]), "stdout"), os.NewFile(uintptr(fds[2]), "stderr")}
	fds = nil
	defer func() {
		for _, f := range files {
			f.Close()
		}
	}()
	child.Stdin = files[0]
	child.Stdout = files[1]
	child.Stderr = files[2]
	ids, err := processCoalitionIDs(os.Getpid())
	if err != nil {
		return true, err
	}
	if err = child.Start(); err != nil {
		reported = json.NewEncoder(connection).Encode(executionResult{Code: 1, Failed: true}) == nil
		return true, errors.New("authorized command could not start")
	}
	rootIdentity, identityErr := processStartIdentity(child.Process.Pid)
	if identityErr != nil && !errors.Is(identityErr, syscall.ESRCH) {
		go child.Wait()
		return true, errors.New("could not inspect authorized command identity")
	}
	waited := make(chan error, 1)
	go func() { waited <- child.Wait() }()
	controls := make(chan executionControl)
	controlErrors := make(chan error, 1)
	finished := make(chan struct{})
	defer close(finished)
	go func() {
		for {
			var control executionControl
			if err := decoder.Decode(&control); err != nil {
				controlErrors <- err
				return
			}
			select {
			case controls <- control:
			case <-finished:
				return
			}
		}
	}()
	var waitErr error
	var cancellation *time.Timer
	var cancellationDeadline <-chan time.Time
	var cancelAt time.Time
	defer func() {
		if cancellation != nil {
			cancellation.Stop()
		}
	}()
	cleanup := func() error {
		if command.PostgresProbe {
			return cleanupPostgresProbeMembers(ids)
		}
		var cleanupErr error
		if cancellation == nil {
			cleanupErr = cleanupExecutionMembers(ids, child.Process.Pid, rootIdentity, command.Arguments)
		} else {
			// EOF or another control must not signal the root again or restart
			// the clean-shutdown grace already admitted by the first cancellation.
			remaining := time.Until(cancelAt)
			if remaining < 0 {
				remaining = 0
			}
			cleanupErr = cleanupExecutionAfterRootSignal(ids, child.Process.Pid, rootIdentity, remaining)
		}
		if cleanupErr == nil && isApplyExecution(command.Arguments) {
			return attestApplyHelperCompletion(command.Environment, ids)
		}
		return cleanupErr
	}
waiting:
	for {
		select {
		case waitErr = <-waited:
			if cancellation != nil || isApplyExecution(command.Arguments) || command.PostgresProbe {
				cleanupErr := error(nil)
				if command.PostgresProbe {
					cleanupErr = cleanupPostgresProbeMembers(ids)
				} else {
					cleanupErr = cleanupExecutionLeftovers(ids)
				}
				if cleanupErr != nil {
					return true, errors.Join(errors.New("could not clean execution"), cleanupErr)
				}
			}
			break waiting
		case control := <-controls:
			if control.Signal != int(syscall.SIGINT) && control.Signal != int(syscall.SIGTERM) {
				cleanupErr := cleanup()
				return true, errors.Join(errors.New("invalid execution control"), cleanupErr)
			}
			if cancellation != nil {
				continue
			}
			if command.PostgresProbe {
				if err := cleanupPostgresProbeMembers(ids); err != nil {
					return true, errors.Join(errors.New("could not clean PostgreSQL probe"), err)
				}
				waitErr = <-waited
				break waiting
			}
			// Only the verified command root receives interactive cancellation.
			// A native supervisor retains ownership of its ordered child drain.
			if err := signalExecutionRoot(ids, child.Process.Pid, rootIdentity, syscall.Signal(control.Signal)); err != nil {
				cleanupErr := cleanup()
				return true, errors.Join(errors.New("could not forward execution signal"), err, cleanupErr)
			}
			grace := executionCommandGrace(command.Arguments)
			cancelAt = time.Now().Add(grace)
			cancellation = time.NewTimer(grace)
			cancellationDeadline = cancellation.C
		case <-cancellationDeadline:
			cancellationDeadline = nil
			if err := cleanupExecutionAfterRootSignal(ids, child.Process.Pid, rootIdentity, 0); err != nil {
				return true, errors.Join(errors.New("cancelled execution exceeded its clean-shutdown deadline"), err)
			}
			// Cleanup established that the original command exited. Join its
			// actual Wait result so a clean or forced exit retains its real code.
			waitErr = <-waited
			break waiting
		case <-controlErrors:
			// Losing the authenticated controller is never success. Receipts
			// remain durable even if inspection or bounded cleanup fails.
			cleanupErr := cleanup()
			return true, errors.Join(errors.New("execution controller disconnected"), cleanupErr)
		}
	}
	if isApplyExecution(command.Arguments) {
		// Completion must survive controller death after this result is sent.
		// The drained native helper is the sole remaining trusted member and
		// returns without spawning further work after publishing its proof.
		if err := attestApplyHelperCompletion(command.Environment, ids); err != nil {
			return true, errors.Join(errors.New("could not attest completed Apply execution"), err)
		}
	}
	result := executionResult{}
	if waitErr != nil {
		var exited *exec.ExitError
		if errors.As(waitErr, &exited) {
			result.Code = exited.ExitCode()
			if result.Code < 0 {
				result.Code = 128 + int(exited.Sys().(syscall.WaitStatus).Signal())
			}
		} else {
			result.Code = 1
			result.Failed = true
		}
	}
	if err = json.NewEncoder(connection).Encode(result); err != nil {
		cleanupErr := cleanup()
		return true, errors.Join(err, cleanupErr)
	}
	reported = true
	if result.Code != 0 {
		return true, ownedExecutionExitError{result.Code}
	}
	return true, nil
}

func executionPlist(label, executable, socket, challenge string) []byte {
	// Keep authenticated native control outside Seatbelt. Payload dispatches
	// apply the fixed QA profile before any payload code executes.
	escape := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace
	arguments := []string{executable, executionHelperArgument, socket, challenge}
	var program bytes.Buffer
	for _, argument := range arguments {
		program.WriteString("<string>" + escape(argument) + "</string>")
	}
	return []byte(`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>` + escape(label) + `</string><key>ProgramArguments</key><array>` + program.String() + `</array><key>RunAtLoad</key><true/><key>KeepAlive</key><false/></dict></plist>`)
}

func executionOutput(writer io.Writer) (*os.File, func(), error) {
	if file, ok := writer.(*os.File); ok {
		return file, func() {}, nil
	}
	read, write, err := os.Pipe()
	if err != nil {
		return nil, nil, err
	}
	done := make(chan struct{})
	go func() { _, _ = io.Copy(writer, read); close(done) }()
	return write, func() {
		write.Close()
		select {
		case <-done:
		case <-time.After(time.Second):
			read.Close()
			<-done
		}
		read.Close()
	}, nil
}

// prepare authenticates the payload inventory. Public selectors can be a
// deliberately retained compatible bridge, whose own signed inventory is
// authorized by the existing selector/journal verifier instead of the active
// payload's launcher digest. Environment values grant no exception.
func verifyOwnedExecutionExecutable(ctx launchContext, executable string) error {
	if len(ctx.Distribution.Files) == 0 {
		return nil
	} // Raw backend test contexts only.
	expected, err := manifestRegularFile(ctx.Distribution, "launcher/jobctrl")
	if err != nil {
		return err
	}
	actual, err := sha256Path(executable)
	if err != nil {
		return err
	}
	if actual == expected {
		return nil
	}
	if !sameExecutable(executable, filepath.Join(ctx.Instance.RuntimeHome, "bin", "jobctrl")) {
		return errors.New("execution launcher differs from authenticated payload inventory")
	}
	store, err := release.Open(ctx.Instance.RuntimeHome)
	if err != nil {
		return errors.New("execution selector inventory could not be authenticated")
	}
	active, err := store.ReadActive()
	if err != nil {
		return errors.New("execution selector inventory could not be authenticated")
	}
	if err = verifyPublicSelector(store.Home, executable, active); err != nil {
		return errors.New("execution selector differs from authenticated selector inventory")
	}
	return nil
}

func runInOwnedExecution(ctx launchContext, args []string, stdout, stderr io.Writer) error {
	return runInOwnedExecutionWithAdmission(ctx, args, stdout, stderr, nil)
}

// afterAdmission releases a caller's selection lock only after the durable
// scope receipt has been published and its command has been authorized.
func runInOwnedExecutionWithAdmission(ctx launchContext, args []string, stdout, stderr io.Writer, afterAdmission func() error) error {
	return runOwnedExecution(context.Background(), ctx, args, stdout, stderr, nil, afterAdmission)
}

// The probe admits only the already-validated Temporal executable in a fresh scope.
func runPostgresProbeInOwnedExecution(parent context.Context, ctx launchContext, executable string, args []string, output io.Writer) error {
	command := &executionCommand{Executable: executable, Arguments: args, Directory: ctx.Instance.StateDir, PostgresProbe: true}
	err := runOwnedExecution(parent, ctx, nil, output, output, command, nil)
	var cleanupErr *postgresProbeCleanupError
	if parent.Err() != nil && !errors.As(err, &cleanupErr) {
		return parent.Err()
	}
	return err
}

func runOwnedExecution(parent context.Context, ctx launchContext, args []string, stdout, stderr io.Writer, probe *executionCommand, afterAdmission func() error) (resultErr error) {
	isProbe := probe != nil
	if err := validateExecutionQASandbox(ctx.Environment); err != nil {
		return err
	}
	controlPath := ctx.Instance.ControlPath
	if controlPath == "" {
		controlPath = filepath.Join(filepath.Dir(ctx.Instance.StatePath), "control.lock")
	}
	if err := parent.Err(); err != nil {
		return err
	}
	// Stop holds this lock while it asks the supervisor to drain. A probe
	// must never wait for that lock and keep the supervisor from noticing stop.
	admission, err := acquireLock(controlPath, isProbe)
	if err != nil {
		return fmt.Errorf("acquire execution admission lock: %w", err)
	}
	defer func() { releaseLock(admission) }()
	executable, err := CurrentProcessExecutable()
	if err != nil {
		return err
	}
	if !sameExecutable(executable, ctx.Executable) {
		return errors.New("execution launcher does not match authenticated executable")
	}
	if err = verifyOwnedExecutionExecutable(ctx, executable); err != nil {
		return err
	}
	id, err := releaseRandomID()
	if err != nil {
		return err
	}
	challenge, err := releaseRandomID()
	if err != nil {
		return err
	}
	dir, err := executionScopeDirectory(ctx, true)
	if err != nil {
		return err
	}
	boot, err := executionBootSession()
	if err != nil {
		return err
	}
	temporary, err := os.MkdirTemp("/tmp", "jc-exec-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(temporary)
	socket := filepath.Join(temporary, "control")
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		return err
	}
	defer listener.Close()
	_ = listener.SetDeadline(time.Now().Add(20 * time.Second))
	if isProbe {
		stopClosing := context.AfterFunc(parent, func() { _ = listener.Close() })
		defer stopClosing()
	}
	label := "dev.jobctrl.exec." + ctx.Instance.ID + "." + id
	plist := filepath.Join(temporary, "job.plist")
	if err = os.WriteFile(plist, executionPlist(label, executable, socket, challenge), 0600); err != nil {
		return err
	}
	domain := ""
	for _, candidate := range []string{"gui/" + strconv.Itoa(os.Getuid()), "user/" + strconv.Itoa(os.Getuid())} {
		command := exec.Command("/bin/launchctl", "bootstrap", candidate, plist)
		if isProbe {
			command = exec.CommandContext(parent, "/bin/launchctl", "bootstrap", candidate, plist)
		}
		if command.Run() == nil {
			domain = candidate
			break
		}
		if err := parent.Err(); err != nil {
			return err
		}
	}
	if domain == "" {
		return errors.New("could not establish a private per-user execution scope")
	}
	if isProbe {
		defer func() { _ = bootoutOwnedExecution(domain, label) }()
	} else {
		defer exec.Command("/bin/launchctl", "bootout", domain+"/"+label).Run()
	}
	connection, err := listener.AcceptUnix()
	if err != nil {
		return errors.New("execution helper did not connect")
	}
	defer connection.Close()
	_ = connection.SetDeadline(time.Now().Add(20 * time.Second))
	stopHandshake := func() bool { return false }
	handshakeDeadlineSet := make(chan struct{})
	if isProbe {
		stopHandshake = context.AfterFunc(parent, func() {
			_ = connection.SetDeadline(time.Now())
			close(handshakeDeadlineSet)
		})
		defer stopHandshake()
	}
	decoder := json.NewDecoder(connection)
	var hello executionHello
	if err = decoder.Decode(&hello); err != nil || hello.Challenge != challenge || hello.PID <= 0 {
		return errors.New("invalid execution helper identity")
	}
	identity, err := processStartIdentity(hello.PID)
	if err != nil {
		return err
	}
	path, err := processExecutable(hello.PID)
	if err != nil || !sameExecutable(path, executable) {
		return errors.New("execution helper executable mismatch")
	}
	ids, err := processCoalitionIDs(hello.PID)
	if err != nil {
		return err
	}
	callerIDs, err := processCoalitionIDs(os.Getpid())
	if err != nil {
		return err
	}
	if ids[0] == callerIDs[0] || ids[1] == callerIDs[1] {
		return errors.New("execution helper did not receive an isolated coalition")
	}
	after, err := processStartIdentity(hello.PID)
	if err != nil || after != identity {
		return errors.New("execution helper identity changed")
	}
	if err = verifyOwnedExecutionExecutable(ctx, executable); err != nil {
		return err
	}
	scope := executionScope{SchemaVersion: 1, ID: id, InstanceID: ctx.Instance.ID, StateDir: ctx.Instance.StateDir, RuntimeHome: ctx.Instance.RuntimeHome, BootSession: boot, JobLabel: label, Domain: domain, RootPID: hello.PID, RootIdentity: identity, CoalitionIDs: ids}
	if isApplyExecution(args) {
		scope.Purpose = "apply"
	} else if len(args) > 0 && args[0] == "__source-run" {
		scope.Purpose = "source"
	}
	if err = validateExecutionScope(ctx, scope); err != nil {
		return err
	}
	if err = writeJSONAtomic(filepath.Join(dir, id+".json"), scope); err != nil {
		return err
	}
	if err = syncDirectory(dir); err != nil {
		return err
	}
	if isProbe {
		defer func() {
			// On an interrupted handshake, EOF makes the helper abort or drain
			// its admitted command before the controller verifies its scope.
			_ = connection.Close()
			releaseLock(admission)
			admission = nil
			if err := finishPostgresProbeScope(ctx, scope); err != nil {
				resultErr = errors.Join(resultErr, &postgresProbeCleanupError{err})
			}
		}()
	}
	out, closeOut, err := executionOutput(stdout)
	if err != nil {
		return err
	}
	defer closeOut()
	errout, closeErr, err := executionOutput(stderr)
	if err != nil {
		return err
	}
	defer closeErr()
	environment := make([]string, 0, len(ctx.Environment)+1)
	for _, value := range ownedProcessEnvironment(ctx) {
		if !strings.HasPrefix(value, executionScopeVariable+"=") && !strings.HasPrefix(value, applyExecutionVariable+"=") {
			environment = append(environment, value)
		}
	}
	environment = append(environment, executionScopeVariable+"="+id)
	if isApplyExecution(args) {
		environment = append(environment, applyExecutionVariable+"="+id)
	}
	cwd, err := os.Getwd()
	if err != nil {
		return err
	}
	signals := make(chan os.Signal, 8)
	if !isProbe {
		signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
		defer signal.Stop(signals)
	}
	forwardingDone := make(chan struct{})
	defer close(forwardingDone)
	if isProbe {
		if err := parent.Err(); err != nil {
			return err
		}
	}
	if _, _, err = connection.WriteMsgUnix([]byte{1}, syscall.UnixRights(int(os.Stdin.Fd()), int(out.Fd()), int(errout.Fd())), nil); err != nil {
		return err
	}
	command := executionCommand{Executable: executable, Arguments: args, Environment: environment, Directory: cwd}
	if isProbe {
		command = *probe
		command.Environment = environment
	}
	if err = json.NewEncoder(connection).Encode(command); err != nil {
		return errors.New("could not authorize execution")
	}
	if isProbe {
		if !stopHandshake() {
			<-handshakeDeadlineSet
		}
		_ = connection.SetDeadline(time.Time{})
	}
	// Stop can now see the durable receipt before it obtains its exclusive
	// control lock. Waiting for the command result must never hold admission.
	releaseLock(admission)
	admission = nil
	if afterAdmission != nil {
		if err := afterAdmission(); err != nil {
			return err
		}
	}
	_ = connection.SetDeadline(time.Time{})
	go func() {
		encoder := json.NewEncoder(connection)
		for {
			select {
			case <-parent.Done():
				_ = connection.SetWriteDeadline(time.Now().Add(time.Second))
				if err := encoder.Encode(executionControl{Signal: int(syscall.SIGTERM)}); err != nil {
					_ = connection.Close()
					return
				}
				// A failed or stuck cleanup must not turn a deadline into an
				// unbounded wait. Its durable receipt remains for `stop`.
				_ = connection.SetReadDeadline(time.Now().Add(3 * time.Second))
				return
			case received := <-signals:
				if err := encoder.Encode(executionControl{Signal: int(received.(syscall.Signal))}); err != nil {
					connection.Close()
					return
				}
			case <-forwardingDone:
				return
			}
		}
	}()
	var result executionResult
	if err = decoder.Decode(&result); err != nil {
		if isProbe {
			// The deferred scope census decides whether cleanup was verified.
			// A missing command result alone does not prove that it failed.
			return errors.New("probe execution ended without a command result")
		}
		return errors.New("execution helper exited without a command result")
	}
	if result.Failed {
		return errors.New("authorized command could not start")
	}
	if result.CleanupError != "" {
		if isProbe {
			return fmt.Errorf("probe helper reported cleanup failure: %s", result.CleanupError)
		}
		detail := fmt.Sprintf("owned execution cleanup incomplete: %s", result.CleanupError)
		if isApplyExecution(args) && result.CleanupCategory == "inspection_denied" {
			return ownedExecutionCleanupError{detail, result.CleanupCategory}
		}
		return errors.New(detail)
	}
	if result.Code < 0 || result.Code > 255 {
		return errors.New("invalid execution result")
	}
	if isApplyExecution(args) {
		if err := completeApplyExecution(ctx, scope); err != nil {
			return fmt.Errorf("verify Apply execution completion: %w", err)
		}
	} else if !isProbe {
		// A refused or failed command can still finish with verified custody.
		// Preserve the controller's witness before deferred bootout reaps the
		// coalition, while keeping the command's original exit status.
		if err := attestFinishedOrdinaryExecution(ctx, scope); err != nil {
			attestationErr := fmt.Errorf("attest finished execution: %w", err)
			if result.Code != 0 {
				return errors.Join(ownedExecutionExitError{result.Code}, attestationErr)
			}
			return attestationErr
		}
	}
	if result.Code != 0 {
		return ownedExecutionExitError{result.Code}
	}
	return nil
}

// Only the controller that authenticated this scope at birth may use this
// witness. A reaped same-boot coalition cannot contain a live or detached task;
// a bare absent ID from a later receipt read is not this proof.
func attestFinishedOrdinaryExecution(ctx launchContext, scope executionScope) error {
	exited, err := waitExecutionRoot(scope.RootPID, scope.RootIdentity, shutdownTimeout)
	if err != nil {
		return err
	}
	if !exited {
		return errors.New("ordinary execution helper did not exit before its deadline")
	}
	boot, err := executionBootSession()
	if err != nil || boot != scope.BootSession {
		return errors.Join(errors.New("execution scope boot identity changed"), err)
	}
	zero := func() bool {
		count, err := readCoalitionActiveTaskCount(scope.CoalitionIDs[0])
		return errors.Is(err, syscall.ESRCH) || (err == nil && count == 0)
	}
	// The helper may become a zombie just before the coalition's task count
	// reflects its exit, or a count read may be temporarily unavailable. Keep
	// this controller's original witness briefly so a later verified zero can
	// be made durable before the coalition is reaped. Live or persistently
	// unavailable scopes still retain their active receipt for ordinary Stop.
	deadline := time.Now().Add(250 * time.Millisecond)
	for {
		if time.Until(deadline) <= 0 {
			return nil
		}
		if zero() {
			finished, err := func() (bool, error) {
				controlPath := ctx.Instance.ControlPath
				if controlPath == "" {
					controlPath = filepath.Join(filepath.Dir(ctx.Instance.StatePath), "control.lock")
				}
				if time.Until(deadline) <= 0 {
					return false, nil
				}
				lock, err := acquireLock(controlPath, true)
				if errors.Is(err, ErrLockHeld) {
					return false, nil
				}
				if err != nil {
					return false, err
				}
				defer releaseLock(lock)
				bootAfter, err := executionBootSession()
				if err != nil || bootAfter != boot {
					return false, errors.Join(errors.New("execution scope boot identity changed"), err)
				}
				scopes, err := readOwnedExecutionScopes(ctx)
				if err != nil {
					return false, err
				}
				for _, active := range scopes {
					if active.ID != scope.ID {
						continue
					}
					if active != scope {
						return false, errors.New("execution receipt changed before completion")
					}
					if !zero() {
						return false, nil
					}
					raw, err := json.Marshal(scope)
					if err != nil {
						return false, err
					}
					return true, publishExecutionCompletion(ctx, executionCompletionForReceipt(scope, append(raw, '\n'), boot))
				}
				return true, nil // A concurrent Stop already retired the scope.
			}()
			if finished || err != nil {
				return err
			}
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return nil
		}
		if remaining > 25*time.Millisecond {
			remaining = 25 * time.Millisecond
		}
		time.Sleep(remaining)
	}
}

func finishPostgresProbeScope(ctx launchContext, scope executionScope) error {
	exited, err := waitExecutionRoot(scope.RootPID, scope.RootIdentity, 2*time.Second)
	if err != nil {
		return err
	}
	if !exited {
		return errors.New("PostgreSQL probe helper did not exit; execution receipt preserved")
	}
	members, err := executionMembers(scope.CoalitionIDs)
	if err != nil {
		return err
	}
	if len(members) != 0 {
		return errors.New("PostgreSQL probe execution still has members; execution receipt preserved")
	}
	controlPath := ctx.Instance.ControlPath
	if controlPath == "" {
		controlPath = filepath.Join(filepath.Dir(ctx.Instance.StatePath), "control.lock")
	}
	lock, err := acquireLock(controlPath, true)
	if errors.Is(err, ErrLockHeld) {
		// The holder may be stopping this supervisor, so never wait for it.
		// Preserve the joined/zero proof before deferred bootout can reap the
		// coalition, even if the holder has not made its first census yet.
		return preservePostgresProbeCompletion(ctx, scope)
	}
	if err != nil {
		return err
	}
	defer releaseLock(lock)
	return retireExecutionScopesWithCompletion(ctx, []executionScope{scope}, false, false, false)
}

var readPostgresProbeScopes = readOwnedExecutionScopes

// Only the original probe controller calls this after joining its exact helper
// and verifying zero members. Stop may hold the control lock before its first
// census. Publishing this scope's same-boot proof cannot admit any new work and
// lets that later census resolve a reaped coalition without trusting absence.
func preservePostgresProbeCompletion(ctx launchContext, scope executionScope) error {
	boot, err := executionBootSession()
	if err != nil || boot != scope.BootSession {
		return errors.Join(errors.New("PostgreSQL probe boot identity changed"), err)
	}
	raw, err := json.Marshal(scope)
	if err != nil {
		return err
	}
	expected := executionCompletionForReceipt(scope, append(raw, '\n'), boot)
	matches := func(completion executionCompletion) bool {
		return completion.Scope == scope && completion.ReceiptSHA256 == expected.ReceiptSHA256 && completion.VerificationBootSession == boot
	}
	scopes, err := readPostgresProbeScopes(ctx)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			// Stop can durably complete and remove a receipt after ReadDir but
			// before its open. Absence is not proof; recheck only this exact
			// scope's durable completion without weakening the strict reader.
			completion, completionErr := readExecutionCompletion(ctx, scope.ID)
			if completionErr == nil && matches(completion) {
				return nil
			}
			return errors.Join(err, errors.New("PostgreSQL probe receipt disappeared without its exact completion"), completionErr)
		}
		return err
	}
	active := false
	for _, current := range scopes {
		if current.ID == scope.ID {
			if current != scope {
				return errors.New("PostgreSQL probe receipt changed before completion")
			}
			active = true
		}
	}
	completion, completionErr := readExecutionCompletion(ctx, scope.ID)
	if completionErr != nil && !errors.Is(completionErr, os.ErrNotExist) {
		return completionErr
	}
	if errors.Is(completionErr, os.ErrNotExist) {
		if !active {
			return errors.New("PostgreSQL probe receipt disappeared without its exact completion")
		}
		if err := publishExecutionCompletion(ctx, expected); err != nil {
			return err
		}
		completion, completionErr = readExecutionCompletion(ctx, scope.ID)
	}
	if completionErr != nil || !matches(completion) {
		return errors.Join(errors.New("PostgreSQL probe completion does not match its exact receipt and boot"), completionErr)
	}
	return nil
}

// Called only after an all-instance zero census, with the stop control lock
// held. A receipt is retained on a genuine bootout failure; no names outside
// the strict ledger are submitted to launchctl or removed from disk.
func retireOwnedExecutionScopes(ctx launchContext) error {
	scopes, err := readOwnedExecutionScopes(ctx)
	if err != nil || len(scopes) == 0 {
		return err
	}
	return retireExecutionScopes(ctx, scopes, true, false)
}

func attestStoppedExecutionScopes(ctx launchContext) error {
	scopes, err := readOwnedExecutionScopes(ctx)
	if err != nil || len(scopes) == 0 {
		return err
	}
	return retireExecutionScopes(ctx, scopes, true, true)
}

func retireExecutionScopes(ctx launchContext, scopes []executionScope, entireInstance, proofOnly bool) error {
	return retireExecutionScopesWithCompletion(ctx, scopes, entireInstance, proofOnly, true)
}

// Probe scopes have no durable completion reader. Their controller retires only
// its own scope after a zero census; ordinary and stopped proofs retain completion.
func retireExecutionScopesWithCompletion(ctx launchContext, scopes []executionScope, entireInstance, proofOnly, recordCompletion bool) error {
	dir, err := executionScopeDirectory(ctx, false)
	if err != nil {
		return err
	}
	type snapshot struct {
		scope executionScope
		raw   []byte
		info  os.FileInfo
	}
	snapshots := make([]snapshot, 0, len(scopes))
	for _, scope := range scopes {
		path := filepath.Join(dir, scope.ID+".json")
		file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
		if err != nil {
			return err
		}
		info, err := file.Stat()
		if err != nil {
			file.Close()
			return err
		}
		raw, err := io.ReadAll(io.LimitReader(file, 16385))
		file.Close()
		if err != nil {
			return err
		}
		var current executionScope
		if decodeExecutionReceipt(raw, &current) != nil || current != scope {
			return errors.New("execution receipt changed before retirement")
		}
		snapshots = append(snapshots, snapshot{scope, raw, info})
	}
	completions := make([]executionCompletion, 0, len(snapshots))
	// Callers hold the lifecycle control lock after a complete zero census
	// covering every selected scope. Unselected scopes may remain live for a
	// completed Apply activity. Preflight all proofs before publishing any.
	if recordCompletion {
		boot, err := executionBootSession()
		if err != nil {
			return err
		}
		for _, snapshot := range snapshots {
			completion := executionCompletionForReceipt(snapshot.scope, snapshot.raw, boot)
			previous, err := readExecutionCompletion(ctx, snapshot.scope.ID)
			if errors.Is(err, os.ErrNotExist) {
				completions = append(completions, completion)
				continue
			}
			if err != nil {
				return err
			}
			if previous.Scope != snapshot.scope || previous.ReceiptSHA256 != completion.ReceiptSHA256 {
				return errors.New("execution completion does not match its retired receipt")
			}
		}
	}
	for _, completion := range completions {
		if err := publishExecutionCompletion(ctx, completion); err != nil {
			return fmt.Errorf("persist verified execution completion: %w", err)
		}
	}
	if proofOnly {
		return nil
	}
	if recordCompletion && stopCompletionCheckpoint != nil {
		if err := stopCompletionCheckpoint("execution-completions-durable"); err != nil {
			return err
		}
	}
	// Complete every fallible launchd operation before deleting any receipt.
	for _, snapshot := range snapshots {
		if err := bootoutOwnedExecution(snapshot.scope.Domain, snapshot.scope.JobLabel); err != nil {
			return errors.New("could not retire owned execution job; receipts preserved")
		}
	}
	current, err := readOwnedExecutionScopes(ctx)
	if err != nil {
		return err
	}
	if entireInstance && len(current) != len(snapshots) {
		return errors.New("execution receipt set changed during retirement")
	}
	for _, snapshot := range snapshots {
		file, err := os.OpenFile(filepath.Join(dir, snapshot.scope.ID+".json"), os.O_RDONLY|syscall.O_NOFOLLOW, 0)
		if err != nil {
			return err
		}
		info, err := file.Stat()
		if err != nil {
			file.Close()
			return err
		}
		raw, err := io.ReadAll(io.LimitReader(file, 16385))
		file.Close()
		if err != nil {
			return err
		}
		if !os.SameFile(info, snapshot.info) || !bytes.Equal(raw, snapshot.raw) {
			return errors.New("execution receipt changed during retirement")
		}
	}
	// If a filesystem failure interrupts the removal set, restore only
	// absent paths with their original private bytes. Never overwrite a file
	// that appeared or changed while retirement was in progress.
	restore := func() error {
		var failures []error
		for _, snapshot := range snapshots {
			path := filepath.Join(dir, snapshot.scope.ID+".json")
			file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0600)
			if errors.Is(err, os.ErrExist) {
				continue
			}
			if err != nil {
				failures = append(failures, err)
				continue
			}
			_, writeErr := file.Write(snapshot.raw)
			syncErr := file.Sync()
			closeErr := file.Close()
			failures = append(failures, writeErr, syncErr, closeErr)
		}
		failures = append(failures, syncDirectory(dir))
		return errors.Join(failures...)
	}
	for _, snapshot := range snapshots {
		if err := os.Remove(filepath.Join(dir, snapshot.scope.ID+".json")); err != nil {
			return errors.Join(err, restore())
		}
	}
	if err := syncDirectory(dir); err != nil {
		return errors.Join(err, restore())
	}
	return nil
}

var bootoutOwnedExecution = func(domain, label string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err := exec.CommandContext(ctx, "/bin/launchctl", "bootout", domain+"/"+label).Run()
	var exited *exec.ExitError
	if errors.As(err, &exited) && (exited.ExitCode() == int(syscall.ENOENT) || exited.ExitCode() == int(syscall.ESRCH)) {
		return nil
	}
	return err
}
