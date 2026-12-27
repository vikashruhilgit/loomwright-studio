// Loops for ever on purpose, in microtasks: no timer runs, so no timeout can end it. Outside both suites' folders;
// run only by `../prove.mjs`.
it("passes first", () => {});

it("never yields", async () => {
  for (;;) await Promise.resolve();
}, 1_000);
