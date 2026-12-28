import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { signalWork } from "../src/sessions/work-user.js";
import type { SignalDeps } from "../src/sessions/work-user.js";

const failed = (code: string): Error => Object.assign(new Error(code), { code });

/** A computer whose `kill` answers `answers` in turn: an error's code, or "sent". */
function computer(answers: string[], more: Partial<SignalDeps> = {}): { readonly deps: SignalDeps; readonly log: string[] } {
  const log: string[] = [];
  return {
    log,
    deps: {
      kill: (pid, signal) => {
        log.push(`kernel ${pid} ${signal}`);
        const answer = answers.shift() ?? "sent";
        if (answer !== "sent") throw failed(answer);
      },
      hasStarter: () => true,
      killAsWork: (pid, signal) => void log.push(`sessions' user ${pid} ${signal}`),
      ...more,
    },
  };
}

describe("signalWork", () => {
  it("sends the signal itself when it may", () => {
    const { deps, log } = computer([]);
    signalWork(-40, "SIGKILL", deps);
    expect(log).toEqual(["kernel -40 SIGKILL"]);
  });

  it("sends it as the sessions' user when the kernel may not", () => {
    const { deps, log } = computer(["EPERM"]);
    signalWork(-40, "SIGKILL", deps);
    expect(log).toEqual(["kernel -40 SIGKILL", "sessions' user -40 SIGKILL"]);
  });

  it("never asks the starter about a process that is gone", () => {
    const { deps, log } = computer(["ESRCH"]);
    expect(() => signalWork(-40, "SIGKILL", deps)).toThrow("ESRCH");
    expect(log).toHaveLength(1);
  });

  it("keeps the refusal where there is no second user", () => {
    const { deps, log } = computer(["EPERM"], { hasStarter: () => false });
    expect(() => signalWork(-40, "SIGKILL", deps)).toThrow("EPERM");
    expect(log).toHaveLength(1);
  });

  const cannot = { killAsWork: () => { throw new Error("status 1"); } };
  it("says it is gone when it ended before the second try", () => {
    expect(() => signalWork(-40, "SIGKILL", computer(["EPERM", "ESRCH"], cannot).deps)).toThrow("ESRCH");
  });

  it("says it was refused when it is still there, so a stop never counts as done", () => {
    expect(() => signalWork(-40, "SIGKILL", computer(["EPERM", "EPERM"], cannot).deps)).toThrow("EPERM");
    expect(() => signalWork(-40, "SIGKILL", computer(["EPERM", "sent"], cannot).deps)).toThrow("EPERM");
  });

  it("stops a real process of the kernel's own", async () => {
    const child = spawn("/bin/sleep", ["60"], { detached: true, stdio: "ignore" });
    signalWork(-(child.pid as number), "SIGKILL");
    expect((await once(child, "exit"))[1]).toBe("SIGKILL");
  });
});
