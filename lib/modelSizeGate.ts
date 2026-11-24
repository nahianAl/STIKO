import { NextResponse } from 'next/server';
import { MAX_MODEL_BYTES, MAX_MODEL_LABEL } from '@/lib/fileFormats';

/**
 * 413 for a 3D file over MAX_MODEL_BYTES, from the presign and the complete route alike. Not
 * planLimitResponse's 402: the limit is what the viewer opens well, the same on every plan, so it
 * must never open the upgrade dialog.
 */
export function modelTooLargeResponse(): NextResponse {
  return NextResponse.json(
    {
      error: `3D files can be up to ${MAX_MODEL_LABEL}.`,
      code: 'file_too_large',
      maxBytes: MAX_MODEL_BYTES,
    },
    { status: 413 }
  );
}
