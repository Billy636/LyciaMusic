import type {
  RenameApplyResult,
  RenameOperation,
  ToolboxPreviewConfig,
  ToolboxPreviewItem,
} from './contracts';
import { tauriInvoke } from './invoke';

export const toolboxApi = {
  preview: (rootPath: string, config: ToolboxPreviewConfig): Promise<ToolboxPreviewItem[]> =>
    tauriInvoke('preview_toolbox', { rootPath, config }),
  applyRename: (operations: RenameOperation[]): Promise<RenameApplyResult> =>
    tauriInvoke('apply_rename', { operations }),
  undoRename: (token: string): Promise<RenameApplyResult> =>
    tauriInvoke('undo_toolbox_rename', { token }),
  launchProgram: (path: string, args: string[] = []): Promise<void> =>
    tauriInvoke('open_external_program', { path, args }),
};
