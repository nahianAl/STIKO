#!/usr/bin/env node
/**
 * Puts the walkthrough's four demo files into R2 under demo/walkthrough/
 * (lib/walkthrough/demoFiles.ts). Run once before turning WALKTHROUGH on, and again whenever the
 * files change.
 *
 * Usage:  node scripts/uploadDemoFiles.mjs <folder>
 * The folder holds the four files under their storage names: desk-lamp.glb, floor-plan.pdf,
 * living-room.png and site-walk.mp4.
 *
 * Reads the four R2_* values from .env.local itself, trimmed (a value there has a leading space),
 * and never prints them. Nothing else in .env.local is read.
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DEMO_FILES } from '../lib/walkthrough/demoFiles.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const folder = process.argv[2];
if (!folder) {
  console.error('Usage: node scripts/uploadDemoFiles.mjs <folder>');
  process.exit(1);
}

const NEEDED = ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_ENDPOINT_URL', 'R2_BUCKET_NAME'];
const env = {};
for (const line of readFileSync(path.join(root, '.env.local'), 'utf8').split('\n')) {
  const at = line.indexOf('=');
  if (at === -1) continue;
  const key = line.slice(0, at).trim();
  if (NEEDED.includes(key)) env[key] = line.slice(at + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
}
const missing = NEEDED.filter((k) => !env[k]);
if (missing.length > 0) {
  console.error(`.env.local is missing: ${missing.join(', ')}`);
  process.exit(1);
}

const files = DEMO_FILES.map((demo) => {
  const local = path.join(folder, path.basename(demo.sourceKey));
  try {
    return { demo, local, size: statSync(local).size };
  } catch {
    console.error(`Missing: ${local}`);
    process.exit(1);
  }
});

const s3 = new S3Client({
  region: 'auto',
  endpoint: env.R2_ENDPOINT_URL,
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
});

// Each file is copied for every new owner (lib/walkthrough/demoFiles.ts): keep them small.
const LARGE_BYTES = 3 * 1024 * 1024;
for (const { demo, local, size } of files) {
  try {
    await s3.send(
      new PutObjectCommand({
        Bucket: env.R2_BUCKET_NAME,
        Key: demo.sourceKey,
        Body: readFileSync(local),
        ContentType: demo.contentType,
      }),
    );
  } catch (err) {
    // The raw error can carry the endpoint (the account id) and request details: name and status only.
    const status = err?.$metadata?.httpStatusCode ?? 'no status';
    console.error(`✗ ${demo.sourceKey}: upload failed (${err?.name ?? 'Error'}, ${status}). Nothing after it was uploaded.`);
    process.exit(1);
  }
  const note = size > LARGE_BYTES ? '  ← over 3 MB; smaller is better, it is copied for every new owner' : '';
  console.log(`✓ ${demo.sourceKey}  (${(size / 1024 / 1024).toFixed(1)} MB, ${demo.contentType})${note}`);
}
console.log(`\nAll ${files.length} demo files are in R2.`);
