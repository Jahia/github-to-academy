import assert from 'node:assert/strict';
import test from 'node:test';
import { contentProperties } from './body.ts';

test('the rendered markdown goes into the $body property, next to the frontmatter properties', () => {
  assert.deepEqual(contentProperties({ 'jcr:title': 'A page' }, 'textContent', '<p>Hello</p>'), {
    'jcr:title': 'A page',
    textContent: '<p>Hello</p>',
  });
});

test('$body: false writes the frontmatter properties only, for a node that holds no markdown', () => {
  assert.deepEqual(contentProperties({ advisoryId: 'JSA-2026-0036', severity: 'medium' }, false, '<p>ignored</p>'), {
    advisoryId: 'JSA-2026-0036',
    severity: 'medium',
  });
});

test('the frontmatter properties are not changed', () => {
  const properties = { 'jcr:title': 'A page' };
  contentProperties(properties, 'textContent', '<p>Hello</p>');
  assert.deepEqual(properties, { 'jcr:title': 'A page' });
});
