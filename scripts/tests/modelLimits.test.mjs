import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_UPLOAD_LIMITS, LARGE_MODEL_BYTES, LARGE_MODEL_LABEL, createUploadLimitsLoader, isModelTooLargeFor,
  modelLimitFor, parseLargeModelEmails, parseUploadLimits, tooLargeMessage, uploadLimitsFor,
} from '../../lib/modelLimits.ts';
import { MAX_MODEL_BYTES, isModelTooLarge } from '../../lib/fileFormats.ts';

const MIB = 1024 * 1024;
const LIST = ' Admin@Example.com ;other@example.com,,  third@example.com ';
const ALL = 'step,iges,brep';
const admin = uploadLimitsFor('admin@example.com', LIST, ALL);
const person = uploadLimitsFor('someone@example.com', LIST, ALL);

test('the large limit is 520 MiB, said as 500 MB', () => {
  assert.equal(LARGE_MODEL_BYTES, 545_259_520);
  assert.equal(LARGE_MODEL_LABEL, '500 MB');
});

test('the list is lenient about case, spaces, commas and semicolons, and unset means nobody', () => {
  assert.deepEqual([...parseLargeModelEmails(LIST)], ['admin@example.com', 'other@example.com', 'third@example.com']);
  assert.equal(parseLargeModelEmails(undefined).size, 0);
  assert.equal(parseLargeModelEmails('').size, 0);
  assert.equal(parseLargeModelEmails(' , ; ').size, 0);
});

test('someone on the list gets the large limit for every format with copies switched on', () => {
  assert.deepEqual(admin, {
    maxModelBytes: MAX_MODEL_BYTES, largeModelBytes: LARGE_MODEL_BYTES, largeModelFormats: ['step', 'iges', 'brep'],
  });
  assert.deepEqual(uploadLimitsFor(' ADMIN@example.COM ', LIST, ALL), admin);
});

test('the large formats follow the copy switch, always in the order STEP, IGES, BREP, OBJ, FBX, 3MF, STL, PLY, DAE, 3DS', () => {
  assert.deepEqual(uploadLimitsFor('admin@example.com', LIST, 'brep, STEP').largeModelFormats, ['step', 'brep']);
  assert.deepEqual(uploadLimitsFor('admin@example.com', LIST, 'step').largeModelFormats, ['step']);
  assert.deepEqual(uploadLimitsFor('admin@example.com', LIST, '3ds dae ply stl 3mf fbx obj brep').largeModelFormats, ['brep', 'obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds']);
});

test('with copies switched off, nobody gets the large limit', () => {
  for (const setting of [undefined, '', 'sldprt,rhino', '3dm']) {
    assert.deepEqual(uploadLimitsFor('admin@example.com', LIST, setting), DEFAULT_UPLOAD_LIMITS, String(setting));
  }
});

test("off the list, with no list, or with no email: today's rule", () => {
  assert.deepEqual(DEFAULT_UPLOAD_LIMITS, { maxModelBytes: MAX_MODEL_BYTES, largeModelBytes: null, largeModelFormats: [] });
  assert.deepEqual(person, DEFAULT_UPLOAD_LIMITS);
  assert.deepEqual(uploadLimitsFor('admin@example.com', undefined, ALL), DEFAULT_UPLOAD_LIMITS);
  assert.deepEqual(uploadLimitsFor('', LIST, ALL), DEFAULT_UPLOAD_LIMITS);
  assert.deepEqual(uploadLimitsFor(null, LIST, ALL), DEFAULT_UPLOAD_LIMITS);
});

test('the limit per file: large formats, other 3D formats, and none for anything else', () => {
  for (const name of ['a.step', 'a.STP', 'b.iges', 'b.igs', 'c.brep']) {
    assert.equal(modelLimitFor(name, admin), LARGE_MODEL_BYTES, name);
    assert.equal(modelLimitFor(name, person), MAX_MODEL_BYTES, name);
  }
  for (const name of ['d.glb', 'e.obj']) {
    assert.equal(modelLimitFor(name, admin), MAX_MODEL_BYTES, name);
    assert.equal(modelLimitFor(name, person), MAX_MODEL_BYTES, name);
  }
  for (const name of ['g.pdf', 'h.mp4', 'noext']) {
    assert.equal(modelLimitFor(name, admin), null, name);
    assert.equal(modelLimitFor(name, person), null, name);
  }
  assert.equal(modelLimitFor('b.igs', uploadLimitsFor('admin@example.com', LIST, 'step')), MAX_MODEL_BYTES);
});

test('520 MiB exactly is accepted and one byte over is not', () => {
  assert.equal(isModelTooLargeFor('a.step', LARGE_MODEL_BYTES, admin), false);
  assert.equal(isModelTooLargeFor('a.step', LARGE_MODEL_BYTES + 1, admin), true);
  assert.equal(isModelTooLargeFor('d.glb', MAX_MODEL_BYTES, admin), false);
  assert.equal(isModelTooLargeFor('d.glb', MAX_MODEL_BYTES + 1, admin), true);
  assert.equal(isModelTooLargeFor('a.step', MAX_MODEL_BYTES + 1, person), true);
  assert.equal(isModelTooLargeFor('g.pdf', 5000 * MIB, admin), false);
});

test('off the list it is exactly isModelTooLarge', () => {
  for (const [name, bytes] of [
    ['a.step', MAX_MODEL_BYTES], ['a.step', MAX_MODEL_BYTES + 1], ['d.glb', 300 * MIB], ['g.pdf', 300 * MIB],
  ]) {
    assert.equal(isModelTooLargeFor(name, bytes, person), isModelTooLarge(name, bytes), `${name} ${bytes}`);
  }
});

test('the messages: the admin one names only the formats switched on', () => {
  assert.equal(tooLargeMessage(person), '3D files can be up to 100 MB.');
  assert.equal(
    tooLargeMessage(admin),
    'STEP, IGES and BREP files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
  assert.equal(
    tooLargeMessage(uploadLimitsFor('admin@example.com', LIST, 'step,brep')),
    'STEP and BREP files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
  assert.equal(
    tooLargeMessage(uploadLimitsFor('admin@example.com', LIST, 'iges')),
    'IGES files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
});

test('the limits answer is checked before it is trusted', () => {
  assert.deepEqual(parseUploadLimits(admin), admin);
  assert.deepEqual(parseUploadLimits(DEFAULT_UPLOAD_LIMITS), DEFAULT_UPLOAD_LIMITS);
  assert.deepEqual(parseUploadLimits({ ...admin, largeModelFormats: ['brep', 'sldprt', 'step'] }).largeModelFormats, ['step', 'brep']);
  assert.deepEqual(parseUploadLimits({ ...admin, largeModelFormats: ['gltf', 'brep', 'glb'] }).largeModelFormats, ['brep', 'glb', 'gltf']);
  for (const bad of [
    null, 'x', {}, { ...admin, maxModelBytes: '100' }, { ...admin, maxModelBytes: 0 },
    { ...admin, largeModelBytes: 'big' }, { ...admin, largeModelFormats: 'step' },
  ]) {
    assert.equal(parseUploadLimits(bad), null, JSON.stringify(bad));
  }
});

test('the loader asks once and shares the answer', async () => {
  let asks = 0;
  const load = createUploadLimitsLoader(async () => {
    asks += 1;
    return new Response(JSON.stringify(admin));
  });
  const [a, b] = await Promise.all([load(), load()]);
  assert.deepEqual(a, admin);
  assert.equal(a, b);
  await load();
  assert.equal(asks, 1);
});

test("a failed ask falls back to today's rule and is asked again next time", async () => {
  const failures = [
    async () => { throw new TypeError('Failed to fetch'); },
    async () => new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
    async () => new Response(JSON.stringify({ nonsense: true })),
    async () => new Response('not json'),
  ];
  for (const fail of failures) {
    let asks = 0;
    const load = createUploadLimitsLoader(async () => {
      asks += 1;
      return fail();
    });
    assert.deepEqual(await load(), DEFAULT_UPLOAD_LIMITS);
    await load();
    assert.equal(asks, 2);
  }
});

test('mesh formats get the large limit only when switched on, and the message names them in order', () => {
  const MESH = 'step,iges,brep,obj,fbx,3mf,stl,ply,dae,3ds,3dm';
  const all = uploadLimitsFor('admin@example.com', LIST, MESH);
  // 3dm in the switch is ignored (the worker refuses Rhino), so Rhino keeps the 100 MB limit.
  assert.deepEqual(all.largeModelFormats, ['step', 'iges', 'brep', 'obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds']);
  for (const name of ['m.obj', 'm.fbx', 'm.3mf', 'm.stl', 'm.ply', 'm.dae', 'm.3ds']) {
    assert.equal(modelLimitFor(name, all), LARGE_MODEL_BYTES, name);
  }
  assert.equal(modelLimitFor('m.3dm', all), MAX_MODEL_BYTES);
  assert.equal(modelLimitFor('d.glb', all), MAX_MODEL_BYTES);
  assert.equal(
    tooLargeMessage(all),
    'STEP, IGES, BREP, OBJ, FBX, 3MF, STL, PLY, DAE and 3DS files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
  // Once Rhino is taken, its label comes last.
  const withRhino = parseUploadLimits({ maxModelBytes: MAX_MODEL_BYTES, largeModelBytes: LARGE_MODEL_BYTES, largeModelFormats: [...all.largeModelFormats, '3dm'] });
  assert.equal(
    tooLargeMessage(withRhino),
    'STEP, IGES, BREP, OBJ, FBX, 3MF, STL, PLY, DAE, 3DS and Rhino files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
  const some = uploadLimitsFor('admin@example.com', LIST, '3dm stl step');
  assert.deepEqual(some.largeModelFormats, ['step', 'stl']);
  assert.equal(tooLargeMessage(some), 'STEP and STL files can be up to 500 MB. Other 3D files can be up to 100 MB.');
  assert.equal(modelLimitFor('m.obj', some), MAX_MODEL_BYTES);
  assert.equal(modelLimitFor('m.3dm', some), MAX_MODEL_BYTES);
  assert.deepEqual(parseUploadLimits({ maxModelBytes: MAX_MODEL_BYTES, largeModelBytes: LARGE_MODEL_BYTES, largeModelFormats: ['3dm', 'obj', 'step'] }).largeModelFormats, ['step', 'obj', '3dm']);
  assert.equal(tooLargeMessage(uploadLimitsFor('someone@example.com', LIST, MESH)), '3D files can be up to 100 MB.');
});

test('GLB and glTF get the large limit only when switched on, and the message names them last', () => {
  const on = uploadLimitsFor('admin@example.com', LIST, 'step,iges,brep,obj,fbx,3mf,stl,ply,dae,3ds,glb,gltf');
  assert.deepEqual(on.largeModelFormats, ['step', 'iges', 'brep', 'obj', 'fbx', '3mf', 'stl', 'ply', 'dae', '3ds', 'glb', 'gltf']);
  for (const name of ['d.glb', 'd.GLB', 'd.gltf']) {
    assert.equal(modelLimitFor(name, on), LARGE_MODEL_BYTES, name);
    assert.equal(modelLimitFor(name, person), MAX_MODEL_BYTES, name);
  }
  assert.equal(
    tooLargeMessage(on),
    'STEP, IGES, BREP, OBJ, FBX, 3MF, STL, PLY, DAE, 3DS, GLB and glTF files can be up to 500 MB. Other 3D files can be up to 100 MB.'
  );
  const glbOnly = uploadLimitsFor('admin@example.com', LIST, 'glb');
  assert.equal(tooLargeMessage(glbOnly), 'GLB files can be up to 500 MB. Other 3D files can be up to 100 MB.');
  assert.equal(modelLimitFor('d.gltf', glbOnly), MAX_MODEL_BYTES);
});
