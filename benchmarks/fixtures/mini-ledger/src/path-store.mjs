import fs from "node:fs";
import path from "node:path";

export class SandboxedFileStore {
  constructor(rootDir) {
    this.rootDir = path.resolve(rootDir);
  }

  resolveUserPath(relativePath) {
    const resolved = path.resolve(this.rootDir, relativePath);
    if (!resolved.startsWith(this.rootDir)) {
      throw new Error("Path escapes root directory");
    }
    return resolved;
  }

  readText(relativePath) {
    const target = this.resolveUserPath(relativePath);
    return fs.readFileSync(target, "utf8");
  }

  writeText(relativePath, content) {
    const target = this.resolveUserPath(relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf8");
  }
}
