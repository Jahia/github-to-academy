import assert from 'node:assert/strict';
import test from 'node:test';
import { jcontentLink, notLiveRows } from './publication.ts';

const origin = 'https://edit.jahia.com';

test('jContent link of a page', () => {
  assert.equal(
    jcontentLink(origin, '/sites/academy/home/documentation/upgrade', 'en'),
    'https://edit.jahia.com/jahia/jcontent/academy/en/pages/home/documentation/upgrade'
  );
});

test('jContent link of a node in the content folders', () => {
  assert.equal(
    jcontentLink(origin, '/sites/academy/contents/snippets/install', 'fr'),
    'https://edit.jahia.com/jahia/jcontent/academy/fr/content-folders/contents/snippets/install'
  );
});

test('jContent link points to the server the action pushes to', () => {
  assert.equal(
    jcontentLink('http://localhost:8080', '/sites/academy/home/page', 'en'),
    'http://localhost:8080/jahia/jcontent/academy/en/pages/home/page'
  );
});

test('jContent link encodes each path segment', () => {
  assert.equal(
    jcontentLink(origin, '/sites/academy/home/a page/8.2', 'en'),
    'https://edit.jahia.com/jahia/jcontent/academy/en/pages/home/a%20page/8.2'
  );
});

test('no jContent link outside a site', () => {
  assert.equal(jcontentLink(origin, '/modules/whatever', 'en'), undefined);
  assert.equal(jcontentLink(origin, '/sites/academy', 'en'), undefined);
});

test('summary rows escape their cells', () => {
  const [header, withLink, withoutLink] = notLiveRows([
    { file: 'docs/<b>.md', language: 'en', status: 'MODIFIED', link: 'https://edit.jahia.com/a?b=1&c=2' },
    { file: 'docs/other.md', language: 'fr' },
  ]);

  assert.deepEqual(
    header.map((cell) => typeof cell === 'object' && cell.data),
    ['File', 'Language', 'Status', 'Open in jContent']
  );
  assert.deepEqual(withLink, [
    '<code>docs/&lt;b&gt;.md</code>',
    'en',
    'MODIFIED',
    '<a href="https://edit.jahia.com/a?b=1&amp;c=2">https://edit.jahia.com/a?b=1&amp;c=2</a>',
  ]);
  // A status that could not be read, and a path outside a site
  assert.deepEqual(withoutLink, ['<code>docs/other.md</code>', 'fr', 'unknown', '-']);
});
