import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeLike, suggestPatterns, looksLikeEmail, companyDomain, currentAddress, pickIntoAddresses,
} from '../../lib/peopleSuggest.ts';

// Unescaped, a "%" typed into the invite field matches every connection and a
// "_" matches any single character.
test('escapeLike neutralises the three characters ILIKE treats specially', () => {
  assert.equal(escapeLike('50%_'), '50\\%\\_');
  assert.equal(escapeLike('a\\b'), 'a\\\\b');
  assert.equal(escapeLike('plain'), 'plain');
});

test('suggestPatterns needs two characters after trimming', () => {
  assert.equal(suggestPatterns(''), null);
  assert.equal(suggestPatterns('d'), null);
  assert.equal(suggestPatterns('  d  '), null);
});

test('suggestPatterns builds a prefix pattern and a word-prefix pattern', () => {
  assert.deepEqual(suggestPatterns('  da '), { prefix: 'da%', word: '% da%' });
  assert.deepEqual(suggestPatterns('%%'), { prefix: '\\%\\%%', word: '% \\%\\%%' });
});

test('looksLikeEmail accepts an address and refuses a half-typed name', () => {
  assert.equal(looksLikeEmail('dana@consultant.com'), true);
  assert.equal(looksLikeEmail('  dana@consultant.com  '), true);
  assert.equal(looksLikeEmail('dana'), false);
  assert.equal(looksLikeEmail('dana@'), false);
  assert.equal(looksLikeEmail('dana@consultant'), false);
  assert.equal(looksLikeEmail('dana lee@consultant.com'), false);
  assert.equal(looksLikeEmail(''), false);
});

test('companyDomain is the domain of a work address', () => {
  assert.equal(companyDomain('dana@acme-architects.com'), 'acme-architects.com');
  assert.equal(companyDomain('  Dana@ACME.co.uk '), 'acme.co.uk');
});

// Two strangers on gmail.com are not colleagues; suggesting each other would leak addresses.
test('companyDomain has no company for free and throwaway mail', () => {
  for (const email of ['a@gmail.com', 'a@googlemail.com', 'a@icloud.com', 'a@proton.me',
    'a@hotmail.co.uk', 'a@outlook.de', 'a@yahoo.fr', 'a@live.com', 'a@yahoo.co.in', 'a@gmx.net',
    'a@mailinator.com', 'a@yopmail.com']) {
    assert.equal(companyDomain(email), null, email);
  }
});

test('companyDomain refuses what is not an address', () => {
  assert.equal(companyDomain(null), null);
  assert.equal(companyDomain(''), null);
  assert.equal(companyDomain('dana'), null);
  assert.equal(companyDomain('@acme.com'), null);
  assert.equal(companyDomain('dana@localhost'), null);
  assert.equal(companyDomain('dana@acme.com%'), null);
});

// A company that merely starts like a provider is still a company.
test('companyDomain keeps look-alike company domains', () => {
  assert.equal(companyDomain('a@outlookarchitects.com'), 'outlookarchitects.com');
  assert.equal(companyDomain('a@live.acme.com'), 'live.acme.com');
});

test('currentAddress separates settled addresses from the one being typed', () => {
  assert.deepEqual(currentAddress(''), { head: '', typing: '' });
  assert.deepEqual(currentAddress('da'), { head: '', typing: 'da' });
  assert.deepEqual(currentAddress('a@x.com, da'), { head: 'a@x.com, ', typing: 'da' });
  assert.deepEqual(currentAddress('a@x.com b@y.com'), { head: 'a@x.com ', typing: 'b@y.com' });
  assert.deepEqual(currentAddress('a@x.com, '), { head: 'a@x.com, ', typing: '' });
  assert.deepEqual(currentAddress('a@x.com,\nda'), { head: 'a@x.com,\n', typing: 'da' });
});

test('pickIntoAddresses replaces only the address being typed', () => {
  assert.equal(pickIntoAddresses('da', 'dana@acme.com'), 'dana@acme.com, ');
  assert.equal(pickIntoAddresses('a@x.com, da', 'dana@acme.com'), 'a@x.com, dana@acme.com, ');
});
