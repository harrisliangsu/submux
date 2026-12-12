/**
 * Compatibility facade for `submux init` and host inspection.
 * All host-specific integration modules now live symmetrically under `src/hosts/`
 * alongside their plugin manifests under `plugins/<host>/`.
 */
export {
  HOST_IDS as INIT_TARGETS,
  type HostId as InitTarget,
  type HostInstallStatus,
  type HostIntegration,
  type HostUiCapability,
  type InitFileAction,
  type InitTargetOptions,
  type InitTargetResult,
  type McpCommandSpec
} from "../hosts/types.js";

export {
  createLocalMcpCommand,
  mergeCodexTomlMcpServer,
  resolveLocalCliEntryPath,
  resolvePluginsRootDir as resolvePluginTemplateDir
} from "../hosts/fs-utils.js";

export {
  getHostIntegration,
  inspectAllHosts as inspectHostInstallations,
  installHostTargets as runInit,
  listHostIntegrations
} from "../hosts/registry.js";

export { resolveLaunchMode, resolveMcpCommand, type LaunchMode } from "../hosts/binding.js";
