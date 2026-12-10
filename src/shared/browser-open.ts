import { spawn } from "node:child_process";

/**
 * Opens a local loopback `http://127.0.0.1:` URL in the OS default browser.
 * Strictly refuses non-loopback URLs and always spawns with `shell: false` (Invariant 8).
 */
export function openLoopbackUrlInBrowser(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") {
    return false;
  }

  const [cmd, cmdArgs] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];

  try {
    const child = spawn(cmd, cmdArgs, {
      detached: true,
      stdio: "ignore",
      shell: false,
      windowsHide: true
    });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
