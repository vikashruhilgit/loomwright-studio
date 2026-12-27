// A healthy file that reports all the time and outlasts the stall limit `../prove.mjs` sets. Run only by it.
for (let i = 0; i < 20; i += 1) {
  it(`step ${i}`, async () => {
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
}
