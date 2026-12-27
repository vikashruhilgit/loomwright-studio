// Runs inside Linux: the built kernel, with a stand-in for saved secrets. Its access token is the first line on stdin
// and stays in memory. When stdin closes, the kernel stops. No model, no real secret.
import { createInterface } from "node:readline";

const { startKernel } = await import(new URL("../../../kernel/dist/kernel.js", import.meta.url).href);

const lines = createInterface({ input: process.stdin });
const closed = new Promise((resolve) => lines.once("close", resolve));
const token = await new Promise((resolve) => lines.once("line", resolve));
const secrets = new Map([["loomwright-studio-api", token.trim()]]);

const kernel = await startKernel(
  { dataDir: process.argv[2], port: Number(process.argv[3]), authProviderId: "api-key" },
  {
    keychain: { read: (service) => secrets.get(service) },
    keychainWriter: { add: (service, _account, value) => void secrets.set(service, value) },
    keychainDeleter: { delete: (service) => void secrets.delete(service) },
  },
);
console.log("kernel ready");

await closed;
await kernel.stop();
console.log("kernel stopped");
process.exit(0);
