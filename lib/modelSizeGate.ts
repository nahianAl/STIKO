import { NextResponse } from 'next/server';
import { modelLimitFor, tooLargeMessage, uploadLimitsFor, type UploadLimits } from '@/lib/modelLimits';

/**
 * The signed-in person's 3D limits (lib/modelLimits.ts). Both settings are server-only and read on
 * every request, so changing LARGE_MODEL_EMAILS takes effect on the next deploy. The limit is the
 * uploader's, never the project owner's.
 */
export function sessionUploadLimits(email: string | null | undefined): UploadLimits {
  return uploadLimitsFor(email, process.env.LARGE_MODEL_EMAILS, process.env.SERVER_COPY_FORMATS);
}

/**
 * 413 for a 3D file over the uploader's limit, from the presign and the complete route alike. Not
 * planLimitResponse's 402: the limit is what the viewer opens well, not a plan limit, so it must
 * never open the upgrade dialog. `maxBytes` is the limit that applied to this file.
 */
export function modelTooLargeResponse(filename: string, limits: UploadLimits): NextResponse {
  return NextResponse.json(
    {
      error: tooLargeMessage(limits),
      code: 'file_too_large',
      maxBytes: modelLimitFor(filename, limits),
    },
    { status: 413 }
  );
}
