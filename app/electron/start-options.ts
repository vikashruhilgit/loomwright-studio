// The packaged app takes no start options (D244). `main.ts` imports only `closed-output.ts` before this file, so it runs before
// anything else of Studio's and before Chromium acts on an option: a refused start ends with nothing else loaded and no port open.
//
// - Every option is refused, not a list of the bad ones: Chromium knows hundreds and gets new ones with each Electron.
//   Only the few that the system itself adds pass. A link arrives another way.
// - "Packaged" means that Electron loaded Studio from the archive inside the app. No start option and no environment
//   variable changes that. `npm start` and the e2e tests load a folder, and keep every option.
import { app, dialog } from "electron";

/** Windows starts an app with this when one of its notifications is pressed. */
const FROM_WINDOWS = /^-embedding$/i;
/** What macOS itself has been known to add, for example when it opens an app again after a restart. Chromium has no option that begins like these. */
const FROM_MACOS = /^(--?psn_\d+_\d+|-(NS|Apple)[A-Z][A-Za-z]*)$/;
const NAME_LIMIT = 60;

/** The first start option among `args` by name, without its value, or `undefined`. Reads them as Chromium does: spaces around one don't count, and on Windows `/` begins one too. */
export function startOptionIn(args: readonly string[], platform: NodeJS.Platform): string | undefined {
  const windows = platform === "win32";
  const fromSystem = windows ? FROM_WINDOWS : FROM_MACOS;
  const found = args
    .map((arg) => arg.trim())
    .find((arg) => (arg.startsWith("-") || (windows && arg.startsWith("/"))) && !fromSystem.test(arg));
  return found?.split("=", 1)[0]?.replace(/[^\x20-\x7e]/g, "").slice(0, NAME_LIMIT);
}

export function isPackagedCopy(appPath: string): boolean {
  return appPath.endsWith(".asar");
}

/** Ends this start if the packaged app was given an option. The box says why, or the owner would see Studio not open and nothing else. */
export function refuseStartOptions(argv: readonly string[] = process.argv): void {
  if (!isPackagedCopy(app.getAppPath())) return;
  const option = startOptionIn(argv.slice(1), process.platform);
  if (option === undefined) return;
  console.error(`loomwright-studio: not started, because the installed app takes no start options (${option})`);
  dialog.showErrorBox("Studio didn't start", `Something started it with the option ${option}. The installed Studio takes no start options, because some of them let another program look inside it.\n\nOpen Studio the usual way, without options.`);
  app.exit(1);
}

/** The installed app never writes down the keys of its connections, whoever asked for it. Chromium reads this later than here. */
export function keepConnectionKeys(env: NodeJS.ProcessEnv = process.env): void {
  if (isPackagedCopy(app.getAppPath())) delete env.SSLKEYLOGFILE;
}

keepConnectionKeys();
refuseStartOptions();
