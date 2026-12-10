/**
 * Invite autocomplete — the pure parts. No imports, so `node --test` can load
 * it.
 */

/** Fewer characters than this would list a whole address book one letter at a time. */
export const MIN_SUGGEST_QUERY = 2;
export const MAX_SUGGESTIONS = 8;

/** Escape what ILIKE treats specially, so typed text only ever matches itself. */
export function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * The two ILIKE patterns a query is searched with: a prefix of the whole
 * value (an email, or a name from its start) and a prefix of any later word in
 * a name. Null when the query is too short to search.
 */
export function suggestPatterns(raw: string): { prefix: string; word: string } | null {
  const q = raw.trim();
  if (q.length < MIN_SUGGEST_QUERY) return null;
  const escaped = escapeLike(q);
  return { prefix: `${escaped}%`, word: `% ${escaped}%` };
}

/** Shaped like an address. Stops a half-typed name being sent as an invite. */
export function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/**
 * Free mail and throwaway providers. Two people who share one of these domains share nothing
 * else, so an address here has no company to suggest colleagues from. Exact domains, plus the
 * big providers' country variants (hotmail.co.uk, yahoo.fr, outlook.de…) by pattern.
 */
const FREE_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'icloud.com', 'me.com', 'mac.com', 'aim.com',
  'proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me', 'tutanota.com', 'tutanota.de',
  'tuta.io', 'tuta.com', 'duck.com', 'hey.com', 'fastmail.com', 'fastmail.fm',
  'mail.com', 'email.com', 'zoho.com', 'zohomail.com', 'rocketmail.com', 'rediffmail.com',
  'mail.ru', 'inbox.ru', 'list.ru', 'bk.ru', 'rambler.ru', 'ukr.net',
  'qq.com', '163.com', '126.com', 'sina.com', 'yeah.net', 'naver.com', 'daum.net', 'hanmail.net',
  'web.de', 't-online.de', 'freenet.de', 'orange.fr', 'free.fr', 'laposte.net', 'wanadoo.fr',
  'sfr.fr', 'libero.it', 'virgilio.it', 'seznam.cz', 'wp.pl', 'o2.pl', 'interia.pl', 'onet.pl',
  'btinternet.com', 'sky.com', 'virginmedia.com', 'comcast.net', 'verizon.net', 'att.net',
  'sbcglobal.net', 'bellsouth.net', 'cox.net', 'charter.net', 'earthlink.net',
  'bigpond.com', 'optusnet.com.au', 'shaw.ca', 'rogers.com', 'sympatico.ca',
  'uol.com.br', 'bol.com.br', 'terra.com.br',
  'mailinator.com', 'yopmail.com', 'guerrillamail.com', 'sharklasers.com', '10minutemail.com',
  'temp-mail.org', 'trashmail.com', 'dispostable.com',
]);
const FREE_MAIL_PROVIDER =
  /^(hotmail|outlook|live|msn|windowslive|yahoo|ymail|aol|gmx|yandex)\.[a-z]{2,3}(\.[a-z]{2})?$/;

/**
 * The company an address belongs to, as its domain, for suggesting colleagues. Null for an
 * address at a free or throwaway mail provider, and for anything not shaped like an address.
 */
export function companyDomain(email: string | null | undefined): string | null {
  if (!email) return null;
  const at = email.lastIndexOf('@');
  if (at < 1) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return null;
  if (FREE_MAIL_DOMAINS.has(domain) || FREE_MAIL_PROVIDER.test(domain)) return null;
  return domain;
}

/**
 * Splits a several-addresses field ("a@x.com, b@y.com, ca") into what is already settled and the
 * address still being typed — the part after the last comma or space, which is what gets
 * searched. Same separators the invite boxes split on when they send.
 */
export function currentAddress(value: string): { head: string; typing: string } {
  const match = /^([\s\S]*[,\s])?([^,\s]*)$/.exec(value);
  return { head: match?.[1] ?? '', typing: match?.[2] ?? '' };
}

/** The field after picking `email` for the address being typed, ready for the next one. */
export function pickIntoAddresses(value: string, email: string): string {
  return `${currentAddress(value).head}${email}, `;
}
