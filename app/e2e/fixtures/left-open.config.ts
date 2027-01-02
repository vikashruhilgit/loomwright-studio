// The runner that `e2e/left-over.spec.ts` starts and kills. A runner empties its folder for results as it starts, so this one
// has its own: in the usual one is what the tests before it left.
export default { testDir: ".", testMatch: "left-open.fixture.ts", outputDir: "../../test-results-left-open", timeout: 60_000 };
