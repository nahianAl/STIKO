import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emailFrom, sendEmail } from '../../lib/email.ts';

// The message builders (invite, new submission, mention, reset, code) are
// covered against the approved previews in emailTemplates.test.mjs. Until
// 2026-12-08 this file pinned their old plain-text copy, including the quoted
// "What changed" note, which the branded templates deliberately never show.

// EMAIL_FROM used to default to 'Stiko <noreply@stiko.app>'. stiko.app is not a
// domain Stiko owns and does not resolve, so that default silently broke every
// email in the product whenever the variable went missing — and password resets
// discard the delivery result, so nobody found out.
test('emailFrom refuses to invent a sender', () => {
  const saved = process.env.EMAIL_FROM;
  try {
    for (const value of [undefined, '', '   ']) {
      if (value === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = value;

      assert.throws(() => emailFrom(), /EMAIL_FROM must be configured/, `value=${JSON.stringify(value)}`);
    }
  } finally {
    if (saved === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = saved;
  }
});

test('emailFrom returns the configured sender, trimmed', () => {
  const saved = process.env.EMAIL_FROM;
  try {
    process.env.EMAIL_FROM = '  Stiko <noreply@stiko.design>  ';
    assert.equal(emailFrom(), 'Stiko <noreply@stiko.design>');
  } finally {
    if (saved === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = saved;
  }
});

test('sendEmail reports undelivered rather than throwing when the sender is missing', async () => {
  // sendEmail's callers rely on an EmailResult, never a thrown error:
  // app/api/participants/route.ts surfaces result.delivered to the invite UI.
  // Making emailFrom throw must not turn that into a 500.
  const savedFrom = process.env.EMAIL_FROM;
  const savedKey = process.env.RESEND_API_KEY;
  try {
    delete process.env.EMAIL_FROM;
    process.env.RESEND_API_KEY = 'test-key-never-used';

    const { sendEmail } = await import('../../lib/email.ts');
    const result = await sendEmail({ to: 'a@b.com', subject: 's', body: 'b' });

    assert.equal(result.delivered, false);
    assert.match(result.reason, /sender/i);
  } finally {
    if (savedFrom === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = savedFrom;
    if (savedKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = savedKey;
  }
});

/**
 * Run sendEmail against a stubbed Resend and return the JSON it posted.
 * @param {import('../../lib/email.ts').EmailMessage} message
 */
async function postedPayload(message) {
  const saved = {
    from: process.env.EMAIL_FROM,
    key: process.env.RESEND_API_KEY,
    fetch: globalThis.fetch,
  };
  let posted;
  try {
    process.env.EMAIL_FROM = 'stiko <notifications@stiko.design>';
    process.env.RESEND_API_KEY = 'test-key-never-used';
    globalThis.fetch = async (_url, init) => {
      posted = JSON.parse(init.body);
      return new Response('{"id":"x"}', { status: 200 });
    };
    const result = await sendEmail(message);
    assert.equal(result.delivered, true);
    return posted;
  } finally {
    for (const [k, env] of [['from', 'EMAIL_FROM'], ['key', 'RESEND_API_KEY']]) {
      if (saved[k] === undefined) delete process.env[env];
      else process.env[env] = saved[k];
    }
    globalThis.fetch = saved.fetch;
  }
}

test('sendEmail posts the branded HTML alongside the plain text', async () => {
  const posted = await postedPayload({
    to: 'a@b.com',
    subject: 's',
    body: 'plain',
    html: '<p>branded</p>',
  });
  assert.equal(posted.text, 'plain');
  assert.equal(posted.html, '<p>branded</p>');
  assert.deepEqual(posted.to, ['a@b.com']);
});

test('a message with no HTML is sent as plain text only', async () => {
  const posted = await postedPayload({ to: 'a@b.com', subject: 's', body: 'plain' });
  assert.equal(posted.text, 'plain');
  assert.ok(!('html' in posted));
});
