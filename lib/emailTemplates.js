/**
 * stiko transactional email: branded HTML + plain text for Resend.
 *
 * Drop-in replacement for the five builders in lib/email.ts. Same names and
 * option shapes; each now returns { subject, body, html } where `body` is the
 * plain-text part (unchanged contract) and `html` is the branded version.
 *
 * Plain ES module with JSDoc types, so it imports from TS as-is (allowJs).
 * Table-based layout with inline styles: Gmail, Apple Mail, Outlook (desktop
 * falls back to the flat #5B60FF banner and square button corners).
 *
 * Images are PNGs (Gmail strips SVG). Host emails/assets/* at
 * `${assetBase}/…` — by default https://app.stiko.design/email (public/email/).
 * Not the bare stiko.design: that is the Webflow marketing site, which 301s to
 * www and has no such files.
 */

export const DEFAULT_ASSET_BASE = 'https://app.stiko.design/email';

const FONT = "Manrope,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const MONO = "'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
const C = {
  ink: '#1C2030', secondary: '#5A6076', muted: '#8A90A6', faint: '#A2A7B8',
  primary: '#5B60FF', primaryLight: '#8094F5', field: '#F6F8FE', wash: '#FBFCFF',
  border: '#F1F1F4', divider: '#E4E5EC', avatarBg: '#EBE4FD', avatarInk: '#6b4fc4',
};
const GRADIENT = `background-color:${C.primary};background-image:linear-gradient(135deg,${C.primaryLight},${C.primary})`;

/** @param {unknown} s */
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
/** @param {string} name */
const firstName = (name) => String(name).trim().split(/\s+/)[0] || name;
/** @param {string} name */

/* -------------------------------------------------------------------------- */
/* Building blocks                                                            */
/* -------------------------------------------------------------------------- */

const spacer = (h) => `<div style="height:${h}px;line-height:${h}px;font-size:1px">&nbsp;</div>`;

/**
 * Dark mode. Goal: the light design wherever a client allows it.
 *  - Apple Mail / iOS Mail / Outlook for Mac: `color-scheme: light only` opts out.
 *  - Outlook.com / Outlook apps: they recolour, then honour [data-ogsc]/[data-ogsb]
 *    overrides keyed on the classes below.
 *  - Gmail apps can't be opted out, and they invert every text colour. Only the
 *    brand gradient is locked (Gmail never recolours a background-image), and
 *    the white text on it is wrapped in keepWhite, whose screen/difference
 *    blend pair undoes the inversion for white. The light areas are plain
 *    background colours, so Gmail darkens them along with their text. Locking
 *    a light area would leave Gmail's inverted, pale text on white.
 *
 * keepWhite only ever wraps bare WHITE text. The pair ends in "screen" over the
 * page, which turns anything darker than white invisible on a light card, in
 * light mode too. Wrapping the body did exactly that: Gmail showed it blank.
 */
const keepWhite = (html) =>
  `<div class="gm-screen"><div class="gm-diff">${html}</div></div>`;

const p = (html, mb = 20) =>
  `<p class="t-sec" style="margin:0 0 ${mb}px;font-family:${FONT};font-size:15px;line-height:1.65;color:${C.secondary}">${html}</p>`;

const small = (html, mb = 0) =>
  `<p class="t-muted" style="margin:0 0 ${mb}px;font-family:${FONT};font-size:12.5px;line-height:1.6;color:${C.muted}">${html}</p>`;

const label = (text) =>
  `<div class="t-faint" style="font-family:${FONT};font-size:10.5px;line-height:1.3;font-weight:800;letter-spacing:0.1em;text-transform:uppercase;color:${C.faint}">${esc(text)}</div>`;

/** Bulletproof gradient button. */
const button = (href, text) => `
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px">
  <tr><td class="bg-brand" bgcolor="${C.primary}" style="border-radius:12px;${GRADIENT};box-shadow:0 6px 16px -5px rgba(91,96,255,0.6)">
    <a class="t-white" href="${esc(href)}" target="_blank" style="display:inline-block;padding:14px 30px;font-family:${FONT};font-size:15px;line-height:1.2;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:12px">${keepWhite(esc(text))}</a>
  </td></tr>
</table>`;

/** Up to three label/value cells in a bordered strip. Stacks on mobile. */
const facts = (items) => `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;border:1px solid ${C.divider};border-radius:12px;border-collapse:separate">
  <tr>${items
    .map(
      ([k, v], i) => `<td class="stack" valign="top" style="padding:12px 16px;${i < items.length - 1 ? `border-right:1px solid ${C.divider};` : ''}">${label(k)}<div class="t-ink" style="font-family:${FONT};font-size:13.5px;line-height:1.4;font-weight:700;color:${C.ink};padding-top:3px">${esc(v)}</div></td>`
    )
    .join('')}</tr>
</table>`;

/** Project / Package / Files strip shown on every collaboration email. Files
 *  are a count, never names: long names break the grid. */
const where = ({ project, pkg, files, file }) => {
  const count = typeof files === 'number' ? files : undefined;
  const fileVal = file ?? (count ? `${count} ${count === 1 ? 'file' : 'files'}` : undefined);
  return facts([['Project', project], ['Package', pkg], ...(fileVal ? [[file ? 'File' : 'Files', fileVal]] : [])].filter(([, v]) => v));
};
/** @param {{ fileCount?: number, fileNames?: string[] }} o */
const countFiles = (o) => o.fileCount ?? (o.fileNames ?? []).filter(Boolean).length;
/** @param {number} n */
const fileLine = (n) => (n ? [`Files: ${n} ${n === 1 ? 'file' : 'files'}`] : []);

const linkFallback = (url) =>
  small(`Or copy this link into your browser:<br><a class="t-link" href="${esc(url)}" style="color:${C.primary};word-break:break-all">${esc(String(url).replace(/^https?:\/\//, ''))}</a>`);

const headline = (text) =>
  `<h1 class="h1 t-white" style="margin:0;font-family:${FONT};font-size:30px;line-height:1.18;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF">${keepWhite(esc(text))}</h1>`;

const codeHero = (code) => {
  const shown = code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
  return `<div class="t-white" style="font-family:${MONO};font-size:46px;line-height:1.1;font-weight:700;letter-spacing:0.12em;color:#FFFFFF">${keepWhite(esc(shown))}</div>`;
};

/* -------------------------------------------------------------------------- */
/* Layout                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * @param {{ title: string, preheader: string, eyebrow: string, hero: string,
 *           body: string, footer: string, assetBase?: string }} o
 */
function layout(o) {
  const a = (o.assetBase ?? DEFAULT_ASSET_BASE).replace(/\/$/, '');
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${esc(o.title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;700;800&family=JetBrains+Mono:wght@700&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light only;supported-color-schemes:light only}
body{margin:0;padding:0;width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
table,td{mso-table-lspace:0;mso-table-rspace:0}
img{-ms-interpolation-mode:bicubic}
a{color:${C.primary}}
/* Outlook.com / Outlook apps dark mode: put every colour back. */
[data-ogsb] .bg-field{background-color:${C.field}!important}
[data-ogsb] .bg-card{background-color:#FFFFFF!important}
[data-ogsb] .bg-wash{background-color:${C.wash}!important}
[data-ogsb] .bg-brand{background-color:${C.primary}!important}
[data-ogsc] .t-ink{color:${C.ink}!important}
[data-ogsc] .t-sec{color:${C.secondary}!important}
[data-ogsc] .t-muted{color:${C.muted}!important}
[data-ogsc] .t-faint{color:${C.faint}!important}
[data-ogsc] .t-white{color:#FFFFFF!important}
[data-ogsc] .t-link{color:${C.primary}!important}
/* Gmail iOS/Android: keep white text on the brand gradient white (see keepWhite). */
u + .body .gm-screen{background:#000;mix-blend-mode:screen}
u + .body .gm-diff{background:#000;mix-blend-mode:difference}
@media (max-width:620px){
  .px{padding-left:24px!important;padding-right:24px!important}
  .h1{font-size:26px!important}
  .leaf{display:none!important}
  .stack{display:block!important;width:auto!important;border-right:0!important;border-bottom:1px solid ${C.divider}!important}
}
</style>
</head>
<body class="body bg-field" style="margin:0;padding:0;background-color:${C.field}">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${C.field};opacity:0">${esc(o.preheader)}${'&#847;&zwnj;&nbsp;'.repeat(40)}</div>
<table class="bg-field" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.field}" style="background-color:${C.field}">
<tr><td align="center" style="padding:28px 12px 20px">
  <table class="bg-card" role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#FFFFFF" style="width:100%;max-width:600px;background-color:#FFFFFF;border-radius:16px;border-collapse:separate;box-shadow:0 1px 3px rgba(28,32,48,0.05)">
    <tr><td class="bg-brand" bgcolor="${C.primary}" style="${GRADIENT};border-radius:16px 16px 0 0">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr>
          <td class="px" valign="top" style="padding:30px 0 34px 36px">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
              <td valign="middle" style="padding:0 9px 0 0"><img src="${a}/logo-mark-white.png" width="14" height="26" alt="" style="display:block;border:0;outline:none"></td>
              <td class="t-white" valign="middle" style="font-family:${FONT};font-size:18px;line-height:26px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF">${keepWhite('stiko')}</td>
            </tr></table>
            ${spacer(26)}
            <div class="t-white" style="font-family:${FONT};font-size:11px;line-height:1.3;font-weight:800;letter-spacing:0.1em;text-transform:uppercase;color:#FFFFFF">${keepWhite(esc(o.eyebrow))}</div>
            ${spacer(12)}
            ${o.hero}
          </td>
          <td class="leaf" width="140" valign="top" align="right" style="width:140px;padding:0"><img src="${a}/banner-leaf.png" width="140" height="190" alt="" style="display:block;border:0;outline:none"></td>
        </tr>
      </table>
    </td></tr>
    <tr><td class="px" style="padding:30px 36px 14px">${o.body}</td></tr>
    <tr><td class="px bg-wash t-muted" bgcolor="${C.wash}" style="background-color:${C.wash};border-top:1px solid ${C.border};border-radius:0 0 16px 16px;padding:20px 36px 24px;font-family:${FONT};font-size:12px;line-height:1.6;color:${C.muted}">${o.footer}</td></tr>
  </table>
  <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
    <tr><td class="t-faint" align="center" style="padding:18px 24px 8px;font-family:${FONT};font-size:11.5px;line-height:1.6;color:${C.faint}">stiko · Review and approval for construction and design teams</td></tr>
  </table>
</td></tr>
</table>
</body>
</html>`;
}

const ABOUT = 'stiko is where construction and design teams review and approve work together.';

/** @param {string} pkg @param {string | undefined} settingsLink */
const notificationFooter = (pkg, settingsLink) =>
  `You're getting this because you joined <b style="color:${C.secondary}">${esc(pkg)}</b>. ` +
  (settingsLink
    ? `<a href="${esc(settingsLink)}" style="color:${C.secondary};text-decoration:underline">Turn these emails off or mute the package</a>.`
    : `You can turn these emails off, or mute the package, in stiko's notification settings.`);

/* -------------------------------------------------------------------------- */
/* The five emails                                                            */
/* -------------------------------------------------------------------------- */

/**
 * @typedef {{ subject: string, body: string, html: string }} BrandedEmail
 */

/**
 * `note` is accepted for compatibility but deliberately not shown: emails never
 * preview comment or note text — the reader opens stiko to see it.
 *
 * @param {{ inviterName: string, packageName: string, projectName: string,
 *           role: string, link: string, note?: string | null,
 *           fileCount?: number, fileNames?: string[], assetBase?: string }} o
 * @returns {BrandedEmail}
 */
export function inviteEmail(o) {
  // "Review" is a verb. Never "a review".
  const subject = `${o.inviterName} invited you to review ${o.packageName}`;
  const title = subject;
  const n = countFiles(o);
  const body = [
    `${o.inviterName} invited you to review ${o.packageName} as ${o.role}.`,
    ``,
    `Project: ${o.projectName}`,
    `Package: ${o.packageName}`,
    ...fileLine(n),
    ``,
    `Review package: ${o.link}`,
    ``,
    `This invitation is just for you and expires in 14 days.`,
    ``,
    `—`,
    `${ABOUT} You got this because ${o.inviterName} invited you. Not expecting it? You can ignore it.`,
  ].join('\n');
  const html = layout({
    assetBase: o.assetBase,
    title: subject,
    preheader: `${o.projectName} · You're invited as ${o.role}`,
    eyebrow: 'Invitation to review',
    hero: headline(title),
    body:
      p(`<b style="color:${C.ink}">${esc(o.inviterName)}</b> added you as <b style="color:${C.ink}">${esc(o.role)}</b>. Open the package to review the files and add your feedback.`, 22) +
      where({ project: o.projectName, pkg: o.packageName, files: n }) +
      button(o.link, 'Review package') +
      small('This invitation is just for you and expires in 14 days.', 16) +
      linkFallback(o.link) + spacer(16),
    footer: `${ABOUT} You got this because ${esc(o.inviterName)} invited you. Not expecting it? You can ignore it.`,
  });
  return { subject, body, html };
}

/**
 * `changelog` is accepted for compatibility but not shown (no previews of
 * publisher notes or comments in email).
 *
 * @param {{ publisherName: string, packageName: string, versionNumber: number,
 *           changelog?: string | null, link: string, settingsLink?: string,
 *           projectName?: string, fileCount?: number, fileNames?: string[], assetBase?: string }} o
 * @returns {BrandedEmail}
 */
export function newVersionEmail(o) {
  const subject = `Submission ${o.versionNumber} of ${o.packageName} is ready to review`;
  const n = countFiles(o);
  const body = [
    `${o.publisherName} published submission ${o.versionNumber} of ${o.packageName}.`,
    ``,
    ...(o.projectName ? [`Project: ${o.projectName}`] : []),
    `Package: ${o.packageName}`,
    ...fileLine(n),
    ``,
    `Review it: ${o.link}`,
    ``,
    `—`,
    `You're getting this because you joined ${o.packageName}. You can turn these emails off, or mute the package, in stiko's notification settings.` +
      (o.settingsLink ? ` ${o.settingsLink}` : ''),
  ].join('\n');
  const html = layout({
    assetBase: o.assetBase,
    title: subject,
    preheader: `Published by ${o.publisherName}${o.projectName ? ` · ${o.projectName}` : ''}`,
    eyebrow: `Submission ${o.versionNumber}`,
    hero: headline(`${o.packageName} has a new submission`),
    body:
      p(`<b style="color:${C.ink}">${esc(o.publisherName)}</b> just published submission ${o.versionNumber}. Open it to see what's new.`, 22) +
      where({ project: o.projectName, pkg: o.packageName, files: n }) +
      button(o.link, `Review submission ${o.versionNumber}`) + spacer(6),
    footer: notificationFooter(o.packageName, o.settingsLink),
  });
  return { subject, body, html };
}

/**
 * `excerpt` is accepted for compatibility but not shown: the comment stays in
 * stiko.
 *
 * @param {{ actorName: string, fileName: string, packageName: string,
 *           excerpt?: string, link: string, settingsLink?: string,
 *           projectName?: string, assetBase?: string }} o
 * @returns {BrandedEmail}
 */
export function mentionEmail(o) {
  const subject = `${o.actorName} mentioned you in ${o.packageName}`;
  const body = [
    `${o.actorName} mentioned you in a comment.`,
    ``,
    ...(o.projectName ? [`Project: ${o.projectName}`] : []),
    `Package: ${o.packageName}`,
    `File: ${o.fileName}`,
    ``,
    `Open the comment: ${o.link}`,
    ``,
    `—`,
    `You're getting this because you joined ${o.packageName}. You can turn these emails off, or mute the package, in stiko's notification settings.` +
      (o.settingsLink ? ` ${o.settingsLink}` : ''),
  ].join('\n');
  const html = layout({
    assetBase: o.assetBase,
    title: subject,
    preheader: `${o.packageName}${o.projectName ? ` · ${o.projectName}` : ''}`,
    eyebrow: 'You were mentioned',
    hero: headline(`${firstName(o.actorName)} mentioned you on ${o.fileName}`),
    body:
      p(`<b style="color:${C.ink}">${esc(o.actorName)}</b> mentioned you in a comment. Open it in stiko to read and reply.`, 22) +
      where({ project: o.projectName, pkg: o.packageName, file: o.fileName }) +
      button(o.link, 'Open the comment') + spacer(6),
    footer: notificationFooter(o.packageName, o.settingsLink),
  });
  return { subject, body, html };
}

/**
 * @param {{ link: string, assetBase?: string }} o
 * @returns {BrandedEmail}
 */
export function passwordResetEmail(o) {
  const subject = 'Reset your stiko password';
  const body = [
    `Someone, hopefully you, asked to reset the password on this stiko account.`,
    ``,
    `Choose a new password: ${o.link}`,
    ``,
    `The link works once and expires in an hour.`,
    ``,
    `Didn't ask for this? Ignore this email. Your password won't change.`,
  ].join('\n');
  const html = layout({
    assetBase: o.assetBase,
    title: subject,
    preheader: 'The link works once and expires in an hour.',
    eyebrow: 'Password reset',
    hero: headline('Choose a new password'),
    body:
      p('Someone, hopefully you, asked to reset the password on this stiko account. The link below works once and expires in an hour.', 24) +
      button(o.link, 'Choose a new password') +
      linkFallback(o.link) + spacer(16),
    footer: `Didn't ask for this? Ignore this email. Your password won't change.`,
  });
  return { subject, body, html };
}

/**
 * @param {{ code: string, assetBase?: string }} o
 * @returns {BrandedEmail}
 */
export function verificationCodeEmail(o) {
  // Code first in the subject: it shows in the notification, and iOS/macOS
  // offer it for autofill without the email being opened.
  const subject = `${o.code} is your stiko code`;
  const body = [
    `Your stiko code is: ${o.code}`,
    ``,
    `Type it on the stiko page that asked for it. It works once and expires in a few minutes.`,
    ``,
    `Didn't just sign up or sign in? Someone may have typed your address by mistake. You can ignore this email; your account is safe.`,
  ].join('\n');
  const html = layout({
    assetBase: o.assetBase,
    title: subject,
    preheader: 'Type it on the page that asked. It expires in a few minutes.',
    eyebrow: 'Sign-in code',
    hero: codeHero(o.code),
    body: p('Type it on the stiko page that asked for it. It works once and expires in a few minutes.', 16),
    footer: `Didn't just sign up or sign in? Someone may have typed your address by mistake. You can ignore this email; your account is safe.`,
  });
  return { subject, body, html };
}
