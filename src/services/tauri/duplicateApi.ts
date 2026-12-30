import type {
  DuplicateDeleteGroup,
  DuplicateDeleteResult,
  DuplicateScanResult,
} from '../../features/duplicates/types';
import { tauriInvoke } from './invoke';

export const duplicateApi = {
  scan: (rootPaths: string[], recursive: boolean, verifyContent?: boolean, scanId?: string): Promise<DuplicateScanResult> =>
    tauriInvoke('scan_duplicate_songs', { rootPaths, recursive, verifyContent, scanId }),
  cancelScan: (scanId: string) => tauriInvoke('cancel_duplicate_scan', { scanId }),
  deleteDuplicates: (groups: DuplicateDeleteGroup[], permanent = false): Promise<DuplicateDeleteResult> =>
    tauriInvoke('delete_duplicate_songs', { groups, permanent }),
};
