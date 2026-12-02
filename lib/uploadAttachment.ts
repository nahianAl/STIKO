import type { CommentAttachment } from '@/lib/types';
import { openUpgradeDialog, PlanLimitError, readPlanLimit } from '@/lib/planLimitClient';
import { sendAttachment } from '@/lib/attachmentTransfer';
import { browserTransferEnv } from '@/lib/browserTransfer';

/**
 * Presign, PUT to storage, and return the attachment record. The work, and why the PUT is XHR
 * rather than fetch, is in lib/attachmentTransfer.ts; this hands it the browser.
 *
 * `fileId` is the file the comment will hang off. It is required because the
 * route uses it to check that the caller actually belongs to that package —
 * without it, any account could mint writes into the bucket.
 *
 * Throws PlanLimitError after opening the upgrade dialog, and otherwise an error whose message is a
 * sentence the composer can show as it is.
 */
export function uploadFile(file: File, fileId: string): Promise<CommentAttachment> {
  return sendAttachment(
    {
      transfer: browserTransferEnv,
      fetch: (input, init) => fetch(input, init),
      isOnline: () => navigator.onLine,
      refusePlanLimit: async (res) => {
        const limit = await readPlanLimit(res);
        if (limit) {
          openUpgradeDialog(limit);
          throw new PlanLimitError(limit);
        }
      },
    },
    file,
    fileId
  );
}

/** Convert a data URL (e.g. canvas JPEG) into a File for the upload pipeline. */
export async function dataUrlToFile(dataUrl: string, filename: string): Promise<File> {
  const blob = await (await fetch(dataUrl)).blob();
  return new File([blob], filename, { type: blob.type || 'image/jpeg' });
}
