// A healthy file with hooks. Run only by `../prove.mjs`, together with `late-reports.mjs`.
afterEach(() => {});
for (let i = 0; i < 20; i += 1) it(`test ${i}`, () => {});
