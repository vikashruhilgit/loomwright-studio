// Electron writes the full address of every page or frame that fails to load to Studio's output, as a warning of Node's. An address
// is what the owner or Wright read, so it stays out of there (D230, D263). Every other warning still shows.

export function dropAddressesOfFailures(node: Pick<NodeJS.Process, "emitWarning"> = process): void {
  const tell = node.emitWarning.bind(node) as (...args: unknown[]) => void;
  node.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (String(warning instanceof Error ? warning.message : warning).startsWith("Failed to load URL: ")) return;
    tell(warning, ...rest);
  }) as NodeJS.Process["emitWarning"];
}

dropAddressesOfFailures();
