import type {
  RenameApplyResult,
  RenameOperation,
  ToolboxPreviewConfig,
  ToolboxPreviewItem,
} from './contracts';
import { tauriInvoke } from './invoke';

// Keep scan IDs ordered even if two IPC requests reach the worker out of order.
let sessionId = Math.floor(performance.timeOrigin) * 1000;

export const toolboxApi = {
  preview(rootPath: string, config: ToolboxPreviewConfig): Promise<ToolboxPreviewItem[]> {
    sessionId++;
    return tauriInvoke('preview_toolbox', { rootPath, config, sessionId, reuse: false });
  },
  recalculate: (rootPath: string, config: ToolboxPreviewConfig) =>
    tauriInvoke('preview_toolbox', { rootPath, config, sessionId, reuse: true }),
  releasePreview() {
    return tauriInvoke('release_toolbox_preview', { sessionId });
  },
  applyRename: (operations: RenameOperation[]): Promise<RenameApplyResult> =>
    tauriInvoke('apply_rename', { operations, sessionId }),
  undoRename: (token: string): Promise<RenameApplyResult> =>
    tauriInvoke('undo_toolbox_rename', { token }),
  launchProgram: (path: string, args: string[] = []): Promise<void> =>
    tauriInvoke('open_external_program', { path, args }),
};
