# D107: a kernel-held card's own buttons, and the Chat band (2026-12-16)

## 1. Run-login card buttons (fixed)

Live: card 202 ("Loomwright runs' sign-in on this Mac has expired: sign in to Claude again in Terminal, then Retry") was
drawn with Allow once, Always for this playbook (disabled) and Deny. `GET /approvals` carried no answers, so the app
drew its generic three on every kernel-held card. The same was true of the health kill, cockpit Ask, lane watchdog,
stall net, step loop and Manager escalation cards (the live app's Chat showed the step-loop card with Allow once /
Always / Deny on 2026-12-16 at about 04:10Z).

Now the kernel names each held card's two answers once (`KERNEL_HELD_CHOICES`), the listing carries them
(`ApprovalView.choices`), and the gateway and the app both draw from that table.

- `chat-run-login-card-{light,dark}.png`: Chat, card 202 with Retry and Leave it.
- `approvals-run-login-card-{light,dark}.png`: Approvals, the same card.

These are written by `app/e2e/held-card-choices.spec.ts` with `D107_SHOTS=<this dir>`, built app against the
fixture kernel. Retry posts `approve {decision: "once"}`, and Leave it posts `deny`.

## 2. "Couldn't reach the kernel" while the kernel is up (diagnosed, not fixed here)

- The band is the shell's, shown while the live store reads `reconnecting`/`unreachable`. A store attempt is the main
  process's `GET /status` (10 s deadline), then the event feed.
- The store's reconnect is sound. `app/e2e/store.spec.ts` "D107: after a real kernel restart…" models a real restart
  (api.json removed, new port). The band holds exactly while `GET /status` misses its deadline, and the store is live
  again within one backoff cycle once `/status` answers.
- Live, 04:23–04:31Z, kernel pid 12570 (started 03:51): 40 of 90 `studio status` calls failed with "kernel daemon did not
  answer within 5 s" (p50 1.33 s, p90 6.29 s, max 7.69 s for the ones that answered; the last failure was at 04:29:13Z, and
  every call after 04:30:43Z answered in 0.2–1.5 s, so the stall comes and goes). A 2 s `sample` of the process showed the main thread in synchronous fs work the whole time
  (`readFileSync` utf8, `open`, `lstat`, mostly GC on the strings) from an async continuation. The process was up, but
  its event loop was not answering.
- So the band was the app reporting a kernel that did not answer. The fix is in the kernel: find the pass that does
  the synchronous reads and move it off the event loop. That is a separate piece of work.
