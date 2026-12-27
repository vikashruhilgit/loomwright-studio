// A vitest reporter that pauses vitest's main process for a moment when `hooks.test.ts` is about to end, as a loaded
// machine does. The file's last two report batches are then read together, and vitest (5.0.x) handles those side by
// side, not one after another: the short one that ends the file overtakes the longer one with its last hooks.
// It says so when a hook's report comes after the file it is about has ended.
const ended = new Set();
let said = false;
const pause = (ms) => {
  for (const until = Date.now() + ms; Date.now() < until; );
};

export default class LateReports {
  onInit({ snapshot }) {
    // A worker saves its snapshots, and waits for the answer, just before it reports that its file has ended.
    const add = snapshot.add.bind(snapshot);
    snapshot.add = (result) => {
      add(result);
      if (!result.filepath.endsWith("hooks.test.ts")) return;
      pause(200); // Meanwhile the worker sends its last hooks; "the file ended" follows once it has the answer,
      setImmediate(() => pause(300)); // and both are waiting when this pause is over.
    };
  }
  onTestModuleEnd({ moduleId }) {
    ended.add(moduleId);
  }
  onHookEnd({ entity }) {
    if (said || !ended.has((entity.module ?? entity).moduleId)) return;
    said = true;
    console.log("a hook's report came after its file had ended");
  }
}
