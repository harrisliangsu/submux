import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SUBMUX_VERSION } from "../shared/schema.js";
import { readBinding, resolveLaunchMode } from "./binding.js";
import {
  readSharedSkillMd,
  resolveLocalCliEntryPath,
  resolvePluginsRootDir,
  writeFileIdempotent
} from "./fs-utils.js";
import type {
  HostId,
  HostInstallStatus,
  HostIntegration,
  InitFileAction,
  McpCommandSpec
} from "./types.js";

// The last release without receipts. Adopt only exact bundled templates.
const legacyHashes: Record<string, string> = {
  "SKILL.md": "68e151ae04d29acd91b09ed0ae65ac56356375cdba42748a6e021a619b68031b",
  "logo.svg": "a40346564f8a84f18089f523d74c2657331c00818fac53ce0b60721d074f2cc2",
  "plugin.json": "f43a5401092bca2a8c2beda44224d99520751ad37b05d63ab21da0032af0f3fa",
  "submux-ui.md": "3561f4bfdab177814bdcd4b05d28c371f2220e76f47edbeeddfc44c877568df9"
};

function digest(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function fingerprint(spec: McpCommandSpec): string {
  return digest(JSON.stringify([spec.command, ...spec.args]));
}

// Refuse to replace a symlink or write through a linked parent (including
// dotfile-manager links). The chosen home itself may be a symlink.
function linked(home: string, file: string): boolean {
  for (let item = file; item !== home && item !== path.dirname(item); item = path.dirname(item)) {
    if (fs.lstatSync(item, { throwIfNoEntry: false })?.isSymbolicLink()) return true;
  }
  return false;
}

interface Receipt {
  command: string;
  skill: boolean;
  files: Record<string, string>;
}

function receiptPath(home: string, target: HostId): string {
  const dataDir = home === path.resolve(os.homedir()) && process.env.SUBMUX_HOME
    ? path.resolve(process.env.SUBMUX_HOME)
    : path.join(home, ".submux");
  return path.join(dataDir, "hosts", target + ".json");
}

function loadReceipt(file: string): Receipt | undefined {
  if (!fs.existsSync(file)) return;
  const data: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  const record = data as Receipt;
  const hash = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
  if (typeof record?.skill !== "boolean" || !hash(record.command) ||
      !record.files || typeof record.files !== "object" || Array.isArray(record.files) ||
      !Object.values(record.files).every(hash)) {
    throw new Error("Invalid host receipt");
  }
  return record;
}

function inspectSkill(
  home: string,
  skillPath: string,
  receipt?: Receipt
): HostInstallStatus["skill"] {
  if (linked(home, skillPath)) return "linked";
  if (!fs.existsSync(skillPath)) return receipt?.skill === false ? "omitted" : "missing";
  if (!fs.statSync(skillPath).isFile()) return "unreadable";
  const content = fs.readFileSync(skillPath, "utf8");
  if (content === readSharedSkillMd(resolvePluginsRootDir())) return "current";
  return digest(content) === (receipt?.files["SKILL.md"] ?? legacyHashes["SKILL.md"])
    ? "outdated" : "modified";
}

export function inspectHost(
  host: HostIntegration,
  home: string,
  configPath: string,
  skillPath: string
): HostInstallStatus {
  const binding = readBinding(host.id, configPath);
  const drift: string[] = [];
  let receipt: Receipt | undefined;
  const statePath = receiptPath(home, host.id);
  let skill: HostInstallStatus["skill"] = "missing";
  try {
    const stateRoot = path.dirname(path.dirname(statePath));
    if (linked(home, configPath) || linked(stateRoot, statePath)) drift.push("linked");
    receipt = loadReceipt(statePath);
  } catch {
    drift.push("unreadable-state");
  }
  try {
    skill = inspectSkill(home, skillPath, receipt);
  } catch {
    skill = "unreadable";
  }
  const managed = !!receipt && !!binding.spec && receipt.command === fingerprint(binding.spec);
  if (receipt && !managed) drift.push("binding-changed");
  if (binding.kind === "invalid" || binding.kind === "custom") drift.push(binding.kind);
  if (binding.disabled) drift.push("disabled");
  if (binding.pinnedVersion && binding.pinnedVersion !== SUBMUX_VERSION) drift.push("different-version");
  if (binding.spec && (binding.kind === "global" || binding.kind === "local")) {
    const { command, args } = binding.spec;
    if (path.isAbsolute(command) && !fs.existsSync(command)) drift.push("missing-node");
    if (!fs.existsSync(args[0]!)) drift.push("missing-entry");
    if (binding.kind === "global" && resolveLaunchMode() === "global" &&
        (command !== process.execPath || args[0] !== resolveLocalCliEntryPath())) {
      drift.push("different-installation");
    }
  }
  const configured = binding.kind !== "missing" && binding.kind !== "invalid";
  const pluginMissing = host.id === "antigravity" &&
    !fs.existsSync(path.join(path.dirname(configPath), "plugin.json"));
  if (configured && pluginMissing) drift.push("missing-plugin");
  if (configured && receipt?.skill !== false && skill !== "current") drift.push("skill-" + skill);
  return {
    target: host.id,
    displayName: host.displayName,
    uiCapability: host.uiCapability,
    uiSummary: host.uiSummary,
    pluginDir: host.pluginDir,
    installed: configured && !pluginMissing,
    configPath, skillPath,
    ...(binding.pinnedVersion ? { pinnedVersion: binding.pinnedVersion } : {}),
    binding: binding.kind, managed, skill, drift
  };
}

/** Store digests only. The installer supplies every destination, never the receipt. */
export function manageTemplates(
  home: string,
  target: HostId,
  command: McpCommandSpec,
  options: { skill?: boolean; update?: boolean; dryRun?: boolean }
) {
  const file = receiptPath(home, target);
  const previous = loadReceipt(file);
  const skill = options.update ? previous?.skill ?? true : options.skill !== false;
  const next: Receipt = { command: fingerprint(command), skill, files: { ...previous?.files } };
  return {
    skill,
    writeTemplate(destination: string, content: string, opts?: { dryRun?: boolean; mode?: number }): InitFileAction {
      const key = path.basename(destination);
      const skip = (reason: string): InitFileAction => ({ path: destination, action: "skipped", reason });
      if (!skill && key.endsWith(".md")) return skip("guidance-disabled");
      if (linked(home, destination)) return skip("linked");
      if (options.update && !previous?.files[key]) return skip("unmanaged");
      const exists = fs.existsSync(destination);
      if (!exists && options.update) return skip("missing");
      if (exists) {
        if (!fs.statSync(destination).isFile()) return skip("not-file");
        const current = fs.readFileSync(destination, "utf8");
        if (current !== content && digest(current) !== (previous?.files[key] ?? legacyHashes[key])) {
          return skip("modified");
        }
      }
      next.files[key] = digest(content);
      return writeFileIdempotent(destination, content, { ...opts, dryRun: options.dryRun || opts?.dryRun });
    },
    save() {
      return writeFileIdempotent(file, JSON.stringify(next, null, 2) + "\n", {
        dryRun: options.dryRun, mode: 0o600
      });
    }
  };
}
