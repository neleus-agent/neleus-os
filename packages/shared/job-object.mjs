/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * job-object.mjs — OS-level containment for the processes the agent runtime spawns.
 *
 * WHY THIS EXISTS. The broker is an IN-PROCESS application gate: it decides whether a tool call is allowed,
 * but once run_command is approved the shell it spawns acts with the FULL OS authority of the desktop user.
 * A runaway or hostile approved command can exhaust memory, fork-bomb, or outlive its parent. The broker
 * has no floor beneath it. A Windows Job Object is that floor: a kernel container that caps a process TREE
 * and — critically — kills every process in the job when the job handle closes, so a spawned tree can never
 * outlive the host that spawned it. This
 * holds even for a node-pty (ConPTY) child when the child is assigned to the job BY PID.
 *
 * WHAT IT IS. The single, isolated seam to the Win32 job-object API via koffi (MIT, prebuilt FFI, no
 * compiler). Nothing else in this codebase imports koffi; if the binding ever changes, it changes here only.
 *
 * NO OS CONTAINMENT OFF WINDOWS. Job Objects are a win32 primitive, so this module applies OS job containment
 * only on Windows. On Linux and any other non-win32 platform it applies none, so approved commands run without
 * it, and it does not crash: every function no-ops and logs ONCE that OS containment is unavailable — it returns a
 * job whose `.contained` is false so a caller can SEE it is uncontained, rather than silently believing it
 * is protected. That is the honest failure: uncontained-and-visible, never contained-in-name-only.
 *
 * USAGE (the exec host, pty-host.mjs):
 *   const job = createContainmentJob({ memoryBytes, activeProcessLimit });   // once, at startup
 *   assignProcess(job, pty.pid);                                             // after each pty.spawn
 *   ...
 *   closeJob(job);                                                           // on teardown → reaps the tree
 *
 * KILL-ON-CLOSE IS OPTIONAL (default on). The exec host wants it: an approved shell tree must never
 * outlive the host. The connector pool does NOT — some connectors deliberately launch a user-facing app
 * that must survive a brain restart, and those can be in-job. There, `killOnClose:false`
 * keeps the memory + process caps (the containment this module exists for) while leaving process
 * LIFETIME to the existing tree-kill teardown, so a brain death never terminates a launched user app.
 */
import { createRequire } from 'node:module';

// koffi is CommonJS; createRequire lets this ESM module pull it in lazily (only on win32, inside ensureFfi).
const require = createRequire(import.meta.url);

// ── Win32 constants ─────────────────────────────────────────────────────────────────────────────────────
const JobObjectExtendedLimitInformation = 9;
const JOB_OBJECT_LIMIT_ACTIVE_PROCESS    = 0x00000008;
const JOB_OBJECT_LIMIT_PROCESS_MEMORY    = 0x00000100;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;   // the containment guarantee: no child outlives the job
const PROCESS_TERMINATE = 0x0001;
const PROCESS_SET_QUOTA = 0x0100;                         // both are required for AssignProcessToJobObject

const isWin = process.platform === 'win32';
let warned = false;
function warnUnavailableOnce(log) {
  if (warned) return;
  warned = true;
  (log || console.warn)(`[job-object] OS containment unavailable on ${process.platform} — spawned processes are NOT contained by a Job Object (win32-only). Continuing uncontained.`);
}

// ── the koffi FFI, loaded and registered EXACTLY ONCE, only on win32 ────────────────────────────────────
let ffi = null;      // { CreateJobObjectW, SetInformationJobObject, AssignProcessToJobObject, OpenProcess, CloseHandle, GetLastError, sizeofExt }
let ffiError = null; // if koffi/kernel32 could not be loaded, we degrade to uncontained rather than throw

function ensureFfi() {
  if (ffi || ffiError) return ffi;
  try {
    // Lazy, guarded require so a non-win32 import never touches the native binding.
    const koffi = require('koffi');
    const k32 = koffi.load('kernel32.dll');

    koffi.struct('NELEUS_JOB_BASIC_LIMIT', {
      PerProcessUserTimeLimit: 'int64', PerJobUserTimeLimit: 'int64', LimitFlags: 'uint32',
      MinimumWorkingSetSize: 'size_t', MaximumWorkingSetSize: 'size_t', ActiveProcessLimit: 'uint32',
      Affinity: 'size_t', PriorityClass: 'uint32', SchedulingClass: 'uint32',
    });
    koffi.struct('NELEUS_JOB_IO_COUNTERS', {
      ReadOperationCount: 'uint64', WriteOperationCount: 'uint64', OtherOperationCount: 'uint64',
      ReadTransferCount: 'uint64', WriteTransferCount: 'uint64', OtherTransferCount: 'uint64',
    });
    koffi.struct('NELEUS_JOB_EXTENDED_LIMIT', {
      BasicLimitInformation: 'NELEUS_JOB_BASIC_LIMIT', IoInfo: 'NELEUS_JOB_IO_COUNTERS',
      ProcessMemoryLimit: 'size_t', JobMemoryLimit: 'size_t', PeakProcessMemoryUsed: 'size_t', PeakJobMemoryUsed: 'size_t',
    });

    ffi = {
      CreateJobObjectW:        k32.func('void* CreateJobObjectW(void* lpJobAttributes, void* lpName)'),
      SetInformationJobObject: k32.func('int SetInformationJobObject(void* hJob, int JobObjectInformationClass, NELEUS_JOB_EXTENDED_LIMIT* info, uint32 cb)'),
      AssignProcessToJobObject:k32.func('int AssignProcessToJobObject(void* hJob, void* hProcess)'),
      OpenProcess:             k32.func('void* OpenProcess(uint32 dwDesiredAccess, int bInheritHandle, uint32 dwProcessId)'),
      CloseHandle:             k32.func('int CloseHandle(void* hObject)'),
      GetLastError:            k32.func('uint32 GetLastError()'),
      sizeofExt:               koffi.sizeof('NELEUS_JOB_EXTENDED_LIMIT'),
    };
  } catch (e) {
    ffiError = e;
    ffi = null;
  }
  return ffi;
}

const zeroIo = { ReadOperationCount: 0, WriteOperationCount: 0, OtherOperationCount: 0, ReadTransferCount: 0, WriteTransferCount: 0, OtherTransferCount: 0 };

/**
 * Create an OS containment job. Always sets KILL_ON_JOB_CLOSE (no child outlives the job) plus, when given,
 * a per-process memory cap and an active-process cap. Returns a job wrapper:
 *   { contained: boolean, native: <handle|null>, memoryBytes, activeProcessLimit, reason? }
 * On non-win32, or if koffi/kernel32 cannot load, returns an UNCONTAINED wrapper (contained:false) and logs
 * once — it never throws, so a caller on the wrong platform degrades to "spawns run, just uncontained".
 */
export function createContainmentJob({ memoryBytes = 0, activeProcessLimit = 0, killOnClose = true, log = console.warn } = {}) {
  if (!isWin) {
    warnUnavailableOnce(log);
    return { contained: false, native: null, memoryBytes, activeProcessLimit, killOnClose, reason: `unavailable on ${process.platform}` };
  }
  const f = ensureFfi();
  if (!f) {
    warnUnavailableOnce(log);
    return { contained: false, native: null, memoryBytes, activeProcessLimit, killOnClose, reason: `koffi/kernel32 load failed: ${ffiError?.message || ffiError}` };
  }
  const h = f.CreateJobObjectW(null, null);
  if (!h) {
    return { contained: false, native: null, memoryBytes, activeProcessLimit, killOnClose, reason: `CreateJobObjectW failed (GetLastError=${f.GetLastError()})` };
  }
  // KILL_ON_JOB_CLOSE is the lifetime guarantee; opt-OUT for pools that host deliberately-persistent
  // launched apps. The memory + process caps below are independent of it and contain regardless.
  let flags = killOnClose ? JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE : 0;
  if (memoryBytes > 0) flags |= JOB_OBJECT_LIMIT_PROCESS_MEMORY;
  if (activeProcessLimit > 0) flags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
  const info = {
    BasicLimitInformation: {
      PerProcessUserTimeLimit: 0, PerJobUserTimeLimit: 0, LimitFlags: flags,
      MinimumWorkingSetSize: 0, MaximumWorkingSetSize: 0, ActiveProcessLimit: activeProcessLimit || 0,
      Affinity: 0, PriorityClass: 0, SchedulingClass: 0,
    },
    IoInfo: zeroIo,
    ProcessMemoryLimit: memoryBytes || 0, JobMemoryLimit: 0, PeakProcessMemoryUsed: 0, PeakJobMemoryUsed: 0,
  };
  const ok = f.SetInformationJobObject(h, JobObjectExtendedLimitInformation, info, f.sizeofExt);
  if (!ok) {
    const reason = `SetInformationJobObject failed (GetLastError=${f.GetLastError()})`;
    f.CloseHandle(h);
    return { contained: false, native: null, memoryBytes, activeProcessLimit, killOnClose, reason };
  }
  return { contained: true, native: h, memoryBytes, activeProcessLimit, killOnClose };
}

/**
 * Assign a live process (by PID) to the containment job — the by-PID path, which holds ConPTY
 * children too. Returns { ok, reason? }. A no-op (ok:false) for an uncontained job or a falsy pid; never throws.
 */
export function assignProcess(job, pid) {
  if (!job || !job.native) return { ok: false, reason: job?.reason || 'uncontained job' };
  if (!pid) return { ok: false, reason: 'no pid' };
  const f = ensureFfi();
  if (!f) return { ok: false, reason: 'ffi unavailable' };
  const hProc = f.OpenProcess(PROCESS_TERMINATE | PROCESS_SET_QUOTA, 0, pid);
  if (!hProc) return { ok: false, reason: `OpenProcess(${pid}) failed (GetLastError=${f.GetLastError()})` };
  const ok = f.AssignProcessToJobObject(job.native, hProc);
  const reason = ok ? undefined : `AssignProcessToJobObject failed (GetLastError=${f.GetLastError()})`;
  f.CloseHandle(hProc); // the job holds its own reference to the process; this handle is no longer needed
  return { ok: !!ok, reason };
}

/**
 * Close the job handle. With KILL_ON_JOB_CLOSE set, this TERMINATES every process still in the job — the
 * teardown guarantee. Idempotent; safe on an uncontained job (no-op). Returns { ok }.
 */
export function closeJob(job) {
  if (!job || !job.native) return { ok: false, reason: 'no native handle' };
  const f = ensureFfi();
  if (!f) return { ok: false, reason: 'ffi unavailable' };
  const ok = f.CloseHandle(job.native);
  job.native = null;      // mark closed so a double-close is a harmless no-op
  job.contained = false;
  return { ok: !!ok };
}
