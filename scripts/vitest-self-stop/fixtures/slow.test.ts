// A healthy run that outlives the shell that started it. Run only by `../prove.mjs`.
it("takes a while", async () => {
  await new Promise((resolve) => setTimeout(resolve, 6_000));
}, 20_000);
