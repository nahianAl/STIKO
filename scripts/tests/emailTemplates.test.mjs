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
