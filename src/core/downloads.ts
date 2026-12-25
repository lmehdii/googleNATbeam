// Unified download lifecycle helpers for NATBeam Web.
// Solves three real browser failure modes:
//   1. Premature Blob URL revocation (600 ms broke slow/mobile downloads).
//   2. Duplicate giant RAM copies (zero-copy Blob(chunks) + optional direct-to-disk streaming).
//   3. Confusing "auto-saved (in memory)" + redundant Save/Clear/Free Memory buttons.

export type DownloadMode = 'auto' | 'ask';

export type DownloadState =
  | 'pending'          // verified in memory; waiting for user to click Save ('ask' mode)
  | 'downloaded'       // browser download triggered; Blob held briefly for safe grace window
  | 'released'         // browser download finished / user released memory
  | 'saved_to_disk';   // streamed straight into a user-chosen file on disk (zero Blob RAM)

export const BLOB_GRACE_MS = 10 * 60 * 1000; // 10 minutes before auto-revoking a triggered download URL

export interface FileSystemWritableLike {
  write(data: { type: 'write'; position: number; data: Uint8Array } | Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface FileSystemFileHandleLike {
  createWritable(options?: { keepExistingData?: boolean }): Promise<FileSystemWritableLike>;
}

interface SavePickerWindow {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{ description: string; accept: Record<string, string[]> }>;
  }) => Promise<FileSystemFileHandleLike>;
}

export function supportsSaveFilePicker(): boolean {
  if (typeof window === 'undefined') return false;
  // showSaveFilePicker requires a secure context and top-level/compatible frame.
  return typeof (window as unknown as SavePickerWindow).showSaveFilePicker === 'function';
}

export async function promptSaveFileHandle(suggestedName: string): Promise<FileSystemFileHandleLike | null> {
  if (!supportsSaveFilePicker()) return null;
  const picker = (window as unknown as SavePickerWindow).showSaveFilePicker!;
  try {
    return await picker({ suggestedName: suggestedName || 'download' });
  } catch (err) {
    // User cancelled (AbortError) or sandboxed iframe blocked the picker (SecurityError).
    return null;
  }
}

export interface TransferDownloadSummary {
  primaryAction: 'save' | 'save_again' | 'none';
  showFreeRam: boolean;
  showDiscard: boolean;
  statusNote: string;
}

/**
 * Pure UI state mapper so TransferZone never renders redundant or contradictory buttons.
 */
export function describeDownloadActions(params: {
  direction: 'in' | 'out';
  status: 'pending' | 'active' | 'done' | 'error' | 'cancelled';
  downloadState?: DownloadState;
  hasBlob: boolean;
  verified?: boolean;
}): TransferDownloadSummary {
  if (params.direction !== 'in' || params.status !== 'done') {
    return { primaryAction: 'none', showFreeRam: false, showDiscard: false, statusNote: '' };
  }

  const verifyTag = params.verified === true
    ? 'SHA-256 verified'
    : params.verified === false
      ? 'Checksum mismatch'
      : 'Complete';

  if (params.downloadState === 'saved_to_disk') {
    return {
      primaryAction: 'none',
      showFreeRam: false,
      showDiscard: false,
      statusNote: `Saved to disk · ${verifyTag}`,
    };
  }

  if (params.downloadState === 'released' || !params.hasBlob) {
    return {
      primaryAction: 'none',
      showFreeRam: false,
      showDiscard: false,
      statusNote: `Downloaded · ${verifyTag}`,
    };
  }

  if (params.downloadState === 'downloaded') {
    return {
      primaryAction: 'save_again',
      showFreeRam: true,
      showDiscard: false,
      statusNote: `Downloaded · ${verifyTag}`,
    };
  }

  // 'pending' (ask mode): single primary Save button + Discard
  return {
    primaryAction: 'save',
    showFreeRam: false,
    showDiscard: true,
    statusNote: `Ready to save · ${verifyTag}`,
  };
}

export function triggerAnchorDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'download';
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  // Remove DOM anchor quickly; keep Blob URL itself alive for BLOB_GRACE_MS.
  setTimeout(() => a.remove(), 1000);
}

export function sanitizeDownloadName(name: string): string {
  const base = (name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim();
  const safe = base.replace(/^\.+/, '') || 'file';
  return safe.slice(0, 180);
}

/**
 * Estimates whether a file should nudge users on Chrome/Edge toward direct-to-disk streaming.
 */
export function shouldRecommendDiskStreaming(sizeBytes: number): boolean {
  return sizeBytes >= 128 * 1024 * 1024;
}
