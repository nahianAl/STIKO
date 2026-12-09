import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  inviteEmail,
  newVersionEmail,
  mentionEmail,
  passwordResetEmail,
  verificationCodeEmail,
  DEFAULT_ASSET_BASE,
} from '../../lib/email.ts';

// The branded templates came from a design handoff as finished, approved
// output: fixtures/email-preview holds the HTML and plain text the designers
// signed off on, rendered from the sample data below. The previews load their
// images from '../assets', so that is the one option passed here that
// production never passes.
//
// The HTML fixtures differ from the handoff's in one deliberate fix
// (2026-12-09). The handoff wrapped the body and footer in the Gmail
// white-text blend pair, which blanked them in the Gmail app, and it locked the
// light areas with background-image. Both are gone; see the two Gmail tests
// below. Light-mode rendering is unchanged.
const fixture = (name) =>
  readFileSync(new URL(`./fixtures/email-preview/${name}`, import.meta.url), 'utf8');

const ASSETS = '../assets';

const SAMPLES = {
  invitation: () =>
    inviteEmail({
      inviterName: 'Maya Chen',
      packageName: 'Level 3 fit-out',
      projectName: 'Riverside Clinic',
      role: 'Reviewer',
      link: 'https://stiko.design/invite/7f3k2q',
      fileCount: 12,
      assetBase: ASSETS,
    }),
  'new-submission': () =>
    newVersionEmail({
      publisherName: 'Daniel Ortiz',
      packageName: 'Level 3 fit-out',
      projectName: 'Riverside Clinic',
      versionNumber: 3,
      fileCount: 12,
      link: 'https://stiko.design/p/level-3-fit-out/v/3',
      settingsLink: 'https://stiko.design/settings/notifications',
      assetBase: ASSETS,
    }),
  mention: () =>
    mentionEmail({
      actorName: 'Priya Nair',
      fileName: 'A-301 Door Schedule.pdf',
      packageName: 'Level 3 fit-out',
      projectName: 'Riverside Clinic',
      link: 'https://stiko.design/p/level-3-fit-out/c/912',
      settingsLink: 'https://stiko.design/settings/notifications',
      assetBase: ASSETS,
    }),
  'password-reset': () =>
    passwordResetEmail({
      link: 'https://stiko.design/reset-password?token=Qm9wZ2Fy',
      assetBase: ASSETS,
    }),
  'verification-code': () => verificationCodeEmail({ code: '482913', assetBase: ASSETS }),
};

for (const [name, build] of Object.entries(SAMPLES)) {
  test(`${name}: the HTML is exactly the approved preview`, () => {
    assert.equal(build().html, fixture(`${name}.html`));
  });

  test(`${name}: the subject and plain text are exactly the approved preview`, () => {
    const mail = build();
    assert.equal(`Subject: ${mail.subject}\n\n${mail.body}\n`, fixture(`${name}.txt`));
  });
}

// The Gmail apps switch on the `u + .body` blend pair (screen over difference,
// both on black). It returns white text unchanged in light and dark mode, but
// it composites everything else with "screen", which turns dark text on a white
// card white: the mention email arrived with its whole body blank.
test('the Gmail blend pair wraps only bare white text', () => {
  const open = '<div class="gm-screen"><div class="gm-diff">';
  for (const [name, build] of Object.entries(SAMPLES)) {
    const { html } = build();
    const wrappers = html.split(open).length - 1;
    const found = [...html.matchAll(/(<[a-z0-9]+\b[^>]*>)<div class="gm-screen"><div class="gm-diff">([\s\S]*?)<\/div><\/div>/g)];
    assert.ok(wrappers > 0, `${name}: the white header text should still be protected`);
    for (const [, parent, inner] of found) {
      assert.match(parent, /color:#FFFFFF/, `${name}: wrapper inside non-white text: ${parent}`);
      assert.doesNotMatch(inner, /</, `${name}: wrapper holds markup, so it can hold non-white text`);
    }
    assert.equal(found.length, wrappers, `${name}: every wrapper sits directly inside its own element`);
  }
});

// Gmail's dark mode inverts every text colour but cannot recolour a
// background-image. Locking a light area that holds dark text therefore leaves
// pale text on white. Only the brand gradient, whose text is white and protected
// above, is locked; the light areas are plain colours that Gmail darkens with
// their text.
test('only the brand gradient is locked against Gmail dark mode', () => {
  for (const [name, build] of Object.entries(SAMPLES)) {
    const locks = [...build().html.matchAll(/background-image:([^;"]+)/g)].map((m) => m[1]);
    assert.ok(locks.length > 0, `${name}: the brand gradient should still be locked`);
    for (const lock of locks) {
      assert.equal(lock, 'linear-gradient(135deg,#8094F5,#5B60FF)', `${name}: a light area is locked`);
    }
  }
});

// stiko.design is the Webflow marketing site, and it 301s to www, which has no
// such files. The images are served from the app's own public/email/.
test('images load from the app host, not the marketing site', () => {
  assert.equal(DEFAULT_ASSET_BASE, 'https://app.stiko.design/email');

  const { html } = verificationCodeEmail({ code: '482913' });
  assert.ok(html.includes('src="https://app.stiko.design/email/logo-mark-white.png"'));
  assert.ok(html.includes('src="https://app.stiko.design/email/banner-leaf.png"'));
  assert.ok(!html.includes('../assets'));
});

// Product decision in the handoff: email never previews a note or a comment;
// the reader opens stiko to see it. These options are still accepted so the
// call sites keep compiling, and they must not leak into either part.
test('notes, changelogs and comment excerpts never appear in an email', () => {
  const secret = 'SECRET-NOTE-TEXT';
  const mails = [
    inviteEmail({
      inviterName: 'A', packageName: 'P', projectName: 'Q', role: 'Reviewer',
      link: 'https://app.stiko.design/invite/x', note: secret,
    }),
    newVersionEmail({
      publisherName: 'A', packageName: 'P', versionNumber: 2,
      link: 'https://app.stiko.design/portal/x', changelog: secret,
    }),
    mentionEmail({
      actorName: 'A', fileName: 'f.pdf', packageName: 'P',
      link: 'https://app.stiko.design/portal/x', excerpt: secret,
    }),
  ];
  for (const mail of mails) {
    assert.ok(!mail.body.includes(secret), mail.subject);
    assert.ok(!mail.html.includes(secret), mail.subject);
  }
});

test('names people typed are HTML-escaped in the branded part', () => {
  const { html } = inviteEmail({
    inviterName: '<script>x</script>',
    packageName: 'Tom & Jerry "Fit-out"',
    projectName: 'Q',
    role: 'Reviewer',
    link: 'https://app.stiko.design/invite/x',
  });
  assert.ok(!html.includes('<script>x</script>'));
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'));
  assert.ok(html.includes('Tom &amp; Jerry &quot;Fit-out&quot;'));
});

test('a file count of zero drops the Files line instead of saying "0 files"', () => {
  const mail = newVersionEmail({
    publisherName: 'A', packageName: 'P', projectName: 'Q', versionNumber: 2,
    link: 'https://app.stiko.design/portal/x', fileCount: 0,
  });
  assert.doesNotMatch(mail.body, /Files:/);
  assert.doesNotMatch(mail.html, />Files</);
});

// Team feedback, 2026-12-09: file names are long and full of odd characters,
// and an odd subject pushes a new user's first notification into Updates or
// spam. The subject names the package, as the invite and submission subjects
// do; the file name stays in the body.
test('the mention subject names the package, not the file', () => {
  const fileName = 'IMG_2291 (copy) FINAL__v7 [rev B].pdf';
  const mail = mentionEmail({
    actorName: 'Priya Nair',
    fileName,
    packageName: 'Level 3 fit-out',
    projectName: 'Riverside Clinic',
    link: 'https://app.stiko.design/p/x',
  });
  assert.equal(mail.subject, 'Priya Nair mentioned you in Level 3 fit-out');
  assert.ok(mail.body.includes(`File: ${fileName}`), 'the plain text still names the file');
  assert.ok(mail.html.includes(`>${fileName}</div>`), 'the File row still names the file');
});

test('one file is "1 file", not "1 files"', () => {
  const mail = inviteEmail({
    inviterName: 'A', packageName: 'P', projectName: 'Q', role: 'Reviewer',
    link: 'https://app.stiko.design/invite/x', fileCount: 1,
  });
  assert.match(mail.body, /^Files: 1 file$/m);
});

test('without a settings link the footer still says where to turn emails off', () => {
  const mail = mentionEmail({
    actorName: 'A', fileName: 'f.pdf', packageName: 'P',
    link: 'https://app.stiko.design/portal/x',
  });
  assert.match(mail.html, /in stiko&#39;s notification settings|in stiko's notification settings/);
  assert.doesNotMatch(mail.html, /Turn these emails off or mute the package<\/a>/);
});
