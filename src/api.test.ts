import assert from 'node:assert/strict';
import test from 'node:test';

import { print } from 'graphql';
import { VFile } from 'vfile';
import { matter } from 'vfile-matter';

import {
  getPublicationStatus,
  isUnchanged,
  prepareProperties,
  RetryableError,
  upsertNode,
  withStamp,
} from './api.ts';

/** Parses a frontmatter value the way the action really does, via vfile-matter. */
const fromFrontmatter = (yaml: string) => {
  const file = new VFile({ value: `---\nv: ${yaml}\n---\n` });
  matter(file);
  return (file.data.matter as { v: unknown }).v;
};

const one = (value: unknown) => prepareProperties({ p: value }, 'en')[0];

test('strings stay STRING, single valued, in the given language', () => {
  assert.deepEqual(one('hello'), { name: 'p', value: 'hello', language: 'en', type: 'STRING' });
});

test('booleans become BOOLEAN', () => {
  assert.deepEqual(one(true), { name: 'p', value: 'true', language: 'en', type: 'BOOLEAN' });
  assert.deepEqual(one(false), { name: 'p', value: 'false', language: 'en', type: 'BOOLEAN' });
});

test('bare numbers are refused rather than silently re-rendered', () => {
  // YAML has already discarded the text the author wrote: `0123` arrives as 123,
  // `0x1F` as 31, `1.10` as 1.1. Writing any of those back into a STRING property
  // would store a different value than the one in the file, so refuse and say how
  // to be explicit.
  for (const yaml of ['42', '0123', '0x1F', '1.10', '12345678901234567890']) {
    const value = fromFrontmatter(yaml);
    assert.equal(typeof value, 'number');
    assert.throws(() => one(value), /Property "p"/);
    assert.throws(() => one(value), /quote it|explicit form/);
  }
});

test('dates become DATE', () => {
  const prop = one(new Date('2026-10-01T00:00:00.000Z'));
  assert.equal(prop.type, 'DATE');
  assert.equal(prop.value, '2026-10-01T00:00:00.000Z');
});

test('an unquoted timestamp is a string to YAML 1.2, not a date', () => {
  // The core schema has no implicit timestamp type, so this is NOT a Date and is
  // sent as STRING. Only an explicit !!timestamp tag produces one.
  assert.equal(typeof fromFrontmatter('2026-10-01T00:00:00.000Z'), 'string');
  assert.ok(fromFrontmatter('!!timestamp 2026-10-01') instanceof Date);
  assert.equal(one(fromFrontmatter('!!timestamp 2026-10-01')).type, 'DATE');
});

test('arrays become multivalued, with no `value`', () => {
  const prop = one(['a', 'b']);
  assert.deepEqual(prop, { name: 'p', values: ['a', 'b'], language: 'en', type: 'STRING' });
  assert.ok(!('value' in prop), '`value` and `values` are mutually exclusive');
});

test('an empty array is still multivalued', () => {
  assert.deepEqual(one([]), { name: 'p', values: [], language: 'en', type: 'STRING' });
});

test('arrays take their type from their elements', () => {
  assert.equal(one([true, false]).type, 'BOOLEAN');
});

test('the explicit form carries a type that cannot be inferred', () => {
  // A weakreference is just a path or a uuid, indistinguishable from a string
  const prop = one({
    type: 'WEAKREFERENCE',
    values: ['/sites/systemsite/categories/products/jahia'],
  });
  assert.deepEqual(prop, {
    name: 'p',
    values: ['/sites/systemsite/categories/products/jahia'],
    language: 'en',
    type: 'WEAKREFERENCE',
  });
});

test('the explicit form accepts a single value and an option', () => {
  const prop = one({ type: 'STRING', option: 'ENCRYPTED', value: 'hunter2' });
  assert.deepEqual(prop, {
    name: 'p',
    value: 'hunter2',
    language: 'en',
    type: 'STRING',
    option: 'ENCRYPTED',
  });
});

test('the explicit form coerces non-string values', () => {
  assert.deepEqual(one({ type: 'DATE', value: new Date('2026-10-01T00:00:00.000Z') }), {
    name: 'p',
    value: '2026-10-01T00:00:00.000Z',
    language: 'en',
    type: 'DATE',
  });
});

test('rejects values it cannot represent, naming the property', () => {
  assert.throws(() => one(null), /Property "p"/);
  assert.throws(() => one({ nested: 'object' }), /Property "p"/);
  assert.throws(() => one([{ a: 1 }]), /Property "p"/);
  assert.throws(() => one({ type: 'STRING' }), /Property "p"/); // neither value nor values
  assert.throws(() => one({ type: 'STRING', value: 'a', values: ['b'] }), /Property "p"/);
  assert.throws(() => one({ type: 'NOPE', value: 'a' }), /Property "p"/);
});

test('mixed-type arrays are rejected rather than silently coerced', () => {
  assert.throws(() => one(['a', 1]), /Property "p"/);
});


// --- upsertNode -------------------------------------------------------------

const PATH = '/sites/academy/contents/kb/entry';

/** Minimal urql stand-in that records the mutations it is handed. */
const fakeClient = (queryResult: unknown) => {
  const mutations: { document: string; variables: Record<string, unknown> }[] = [];
  const client = {
    query: async () => queryResult,
    mutation: async (document: unknown, variables: Record<string, unknown>) => {
      mutations.push({ document: print(document as never), variables });
      return { error: undefined };
    },
  };
  return { client: client as never, mutations };
};

const NOT_FOUND = { error: { graphQLErrors: [{ message: 'PathNotFoundException: nope' }] } };
/**
 * An existing node, holding `properties` and `mixins`, created by `createdBy`
 * and last changed by `lastModifiedBy`.
 */
const found = ({
  properties = [] as { name: string; value?: string; values?: string[] }[],
  mixins = [] as string[],
  lastModifiedBy = 'jahia-ci@jahia.com' as string | null,
  createdBy = undefined as string | undefined,
} = {}) => ({
  data: {
    jcr: {
      nodeByPath: {
        primaryNodeType: { name: 'jacademy:kbEntry' },
        lastModifiedBy: lastModifiedBy === null ? null : { value: lastModifiedBy },
        createdBy: createdBy === undefined ? null : { value: createdBy },
        properties,
        mixinTypes: mixins.map((name) => ({ name })),
      },
    },
  },
});

const FOUND = found();

test('creating a node passes the mixins to addNode', async () => {
  const { client, mutations } = fakeClient(NOT_FOUND);

  await upsertNode(client, {
    path: PATH,
    type: 'jacademy:kbEntry',
    mixins: ['jacademix:kbQa'],
    properties: { 'jcr:title': 'Title' },
    language: 'en',
    publish: false,
  });

  assert.equal(mutations.length, 1);
  assert.match(mutations[0].document, /addNode\([^)]*mixins: \$mixins/s);
  assert.deepEqual(mutations[0].variables.mixins, ['jacademix:kbQa']);
});

test('updating a node adds the mixins before setting the properties', async () => {
  const { client, mutations } = fakeClient(FOUND);

  await upsertNode(client, {
    path: PATH,
    type: 'jacademy:kbEntry',
    mixins: ['jacademix:kbQa', 'jacademix:metadatas'],
    properties: { 'jcr:title': 'Title' },
    language: 'en',
    publish: false,
  });

  const { document, variables } = mutations[0];
  assert.deepEqual(variables.mixins, ['jacademix:kbQa', 'jacademix:metadatas']);
  assert.equal(variables.hasMixins, true);
  // A mixin has to exist before a property it defines can be set, and only
  // root-level mutation fields are guaranteed to run in order
  assert.ok(
    document.indexOf('addMixins') < document.indexOf('setPropertiesBatch'),
    'addMixins must come before setPropertiesBatch'
  );
});

test('updating a node without mixins does not call addMixins', async () => {
  const { client, mutations } = fakeClient(FOUND);

  await upsertNode(client, {
    path: PATH,
    type: 'jacademy:kbEntry',
    properties: { 'jcr:title': 'Title' },
    language: 'en',
    publish: false,
  });

  // Existing users set no mixins; they must not start depending on addMixins
  assert.equal(mutations[0].variables.hasMixins, false);
  assert.deepEqual(mutations[0].variables.mixins, []);
});

const foundBy = (lastModifiedBy: string) => found({ lastModifiedBy });

const node = {
  path: PATH,
  type: 'jacademy:kbEntry',
  properties: { 'jcr:title': 'Title' },
  language: 'en',
  publish: false,
};

test('overwrite protection updates a node the action changed last', async () => {
  const { client, mutations } = fakeClient(foundBy('jahia-ci@jahia.com'));

  await upsertNode(client, { ...node, owner: 'jahia-ci@jahia.com' });

  assert.equal(mutations.length, 1);
});

test('overwrite protection refuses a node someone else changed last', async () => {
  const { client, mutations } = fakeClient(foundBy('an-editor'));

  await assert.rejects(
    upsertNode(client, { ...node, owner: 'jahia-ci@jahia.com' }),
    (error) =>
      error instanceof Error &&
      !(error instanceof RetryableError) &&
      error.message.includes('"an-editor"') &&
      error.message.includes('overwrite: true'),
  );
  assert.equal(mutations.length, 0);
});

test('overwrite protection updates a node the action created and nobody changed since', async () => {
  // Jahia leaves jcr:lastModifiedBy empty on a node that addNode created,
  // until the node is first changed
  const { client, mutations } = fakeClient(found({ lastModifiedBy: '', createdBy: 'jahia-ci@jahia.com' }));

  await upsertNode(client, { ...node, owner: 'jahia-ci@jahia.com' });

  assert.equal(mutations.length, 1);
});

test('overwrite protection refuses a node someone else created and nobody changed since', async () => {
  const { client, mutations } = fakeClient(found({ lastModifiedBy: '', createdBy: 'an-editor' }));

  await assert.rejects(
    upsertNode(client, { ...node, owner: 'jahia-ci@jahia.com' }),
    (error) =>
      error instanceof Error &&
      !(error instanceof RetryableError) &&
      error.message.includes('created by "an-editor"') &&
      error.message.includes('overwrite: true'),
  );
  assert.equal(mutations.length, 0);
});

test('overwrite protection reads jcr:createdBy when jcr:lastModifiedBy is missing', async () => {
  const { client, mutations } = fakeClient(found({ lastModifiedBy: null, createdBy: 'jahia-ci@jahia.com' }));

  await upsertNode(client, { ...node, owner: 'jahia-ci@jahia.com' });

  assert.equal(mutations.length, 1);
});

test('overwrite protection refuses a node an editor changed, even one the action created', async () => {
  const { client, mutations } = fakeClient(found({ lastModifiedBy: 'an-editor', createdBy: 'jahia-ci@jahia.com' }));

  await assert.rejects(upsertNode(client, { ...node, owner: 'jahia-ci@jahia.com' }), /last changed by "an-editor"/);
  assert.equal(mutations.length, 0);
});

test('overwrite protection updates a node the action changed last, whoever created it', async () => {
  const { client, mutations } = fakeClient(found({ lastModifiedBy: 'jahia-ci@jahia.com', createdBy: 'an-editor' }));

  await upsertNode(client, { ...node, owner: 'jahia-ci@jahia.com' });

  assert.equal(mutations.length, 1);
});

test('overwrite protection refuses a node with no known contributor', async () => {
  for (const unknown of [found({ lastModifiedBy: '' }), found({ lastModifiedBy: null, createdBy: '' })]) {
    const { client, mutations } = fakeClient(unknown);

    await assert.rejects(upsertNode(client, { ...node, owner: 'jahia-ci@jahia.com' }), /it has no known contributor/);
    assert.equal(mutations.length, 0);
  }
});

test('without an owner, a node someone else changed last is updated', async () => {
  const { client, mutations } = fakeClient(foundBy('an-editor'));

  await upsertNode(client, node);

  assert.equal(mutations.length, 1);
});

test('overwrite protection still creates a node that does not exist', async () => {
  const { client, mutations } = fakeClient(NOT_FOUND);

  await upsertNode(client, { ...node, owner: 'jahia-ci@jahia.com' });

  assert.match(mutations[0].document, /addNode/);
});

// --- unchanged nodes ---------------------------------------------------------

const body = (html: string) => withStamp(html, 'https://github.com/Jahia/academy-docs/blob/abc/a.md');
const stored = (properties: { name: string; value?: string; values?: string[] }[], mixins: string[] = []) => ({
  properties,
  mixins,
});

test('a node holding the same values and mixins is unchanged', () => {
  const properties = prepareProperties({ 'jcr:title': 'Title', tags: ['a', 'b'], hidden: false }, 'en');
  assert.ok(
    isUnchanged(properties, ['jmix:tagged'], stored(
      [
        { name: 'jcr:title', value: 'Title' },
        { name: 'tags', values: ['a', 'b'] },
        { name: 'hidden', value: 'false' },
      ],
      ['jmix:tagged', 'jmix:other'],
    )),
  );
});

test('the stamp of a body is left out of the comparison', () => {
  const stamped = { name: 'text', value: '<!-- Pushed at 2026-01-01T00:00:00.000Z from x -->\n<p>Body</p>' };
  assert.ok(isUnchanged(prepareProperties({ text: body('<p>Body</p>') }, 'en'), [], stored([stamped])));
  assert.ok(!isUnchanged(prepareProperties({ text: body('<p>Other</p>') }, 'en'), [], stored([stamped])));
});

test('a node is changed when a value, a list or a mixin differs', () => {
  const properties = prepareProperties({ 'jcr:title': 'Title', tags: ['a', 'b'] }, 'en');
  const same = [
    { name: 'jcr:title', value: 'Title' },
    { name: 'tags', values: ['a', 'b'] },
  ];
  assert.ok(isUnchanged(properties, ['jmix:tagged'], stored(same, ['jmix:tagged'])));

  // A different value, a missing property, a reordered list, a missing mixin
  assert.ok(!isUnchanged(properties, [], stored([{ ...same[0], value: 'Old' }, same[1]])));
  assert.ok(!isUnchanged(properties, [], stored([same[1]])));
  assert.ok(!isUnchanged(properties, [], stored([same[0], { name: 'tags', values: ['b', 'a'] }])));
  assert.ok(!isUnchanged(properties, ['jmix:tagged'], stored(same)));
});

test('a value Jahia normalizes counts as changed, never as unchanged', () => {
  // Jahia reads an explicit LONG "0123" back as "123": a write, not a skip
  const properties = prepareProperties({ n: { type: 'LONG', value: '0123' } }, 'en');
  assert.ok(!isUnchanged(properties, [], stored([{ name: 'n', value: '123' }])));
});

const same = found({ properties: [{ name: 'jcr:title', value: 'Title' }] });

test('an unchanged node is not written', async () => {
  const { client, mutations } = fakeClient(same);

  assert.equal(await upsertNode(client, node), false);
  assert.equal(mutations.length, 0);
});

test('an unchanged node is only published', async () => {
  const { client, mutations } = fakeClient(same);

  assert.equal(await upsertNode(client, { ...node, mixins: ['jmix:tagged'], publish: true }), true);
  // The mixin is missing, so this one is written
  assert.equal(mutations[0].variables.write, true);

  const { client: client2, mutations: mutations2 } = fakeClient(same);
  assert.equal(await upsertNode(client2, { ...node, publish: true }), false);
  assert.equal(mutations2.length, 1);
  assert.deepEqual(
    [mutations2[0].variables.write, mutations2[0].variables.hasMixins, mutations2[0].variables.publish],
    [false, false, true],
  );
});

test('a changed node is written, a missing one created', async () => {
  const changed = fakeClient(found({ properties: [{ name: 'jcr:title', value: 'Old' }] }));
  assert.equal(await upsertNode(changed.client, node), true);
  assert.equal(changed.mutations[0].variables.write, true);

  const missing = fakeClient(NOT_FOUND);
  assert.equal(await upsertNode(missing.client, node), true);
});

test('overwrite protection lets an unchanged node be, but does not publish it', async () => {
  const byEditor = found({ properties: [{ name: 'jcr:title', value: 'Title' }], lastModifiedBy: 'an-editor' });

  // Nothing is written, so nothing of theirs is lost
  const quiet = fakeClient(byEditor);
  assert.equal(await upsertNode(quiet.client, { ...node, owner: 'jahia-ci@jahia.com' }), false);

  // Publishing would put their other changes live
  const publishing = fakeClient(byEditor);
  await assert.rejects(
    upsertNode(publishing.client, { ...node, publish: true, owner: 'jahia-ci@jahia.com' }),
    /Refusing to update/,
  );
  assert.equal(publishing.mutations.length, 0);
});

// --- publication status -------------------------------------------------------

test('publication status of a node', async () => {
  const { client } = fakeClient({
    data: { jcr: { nodeByPath: { aggregatedPublicationInfo: { publicationStatus: 'MODIFIED' } } } },
  });

  assert.equal(await getPublicationStatus(client, { path: PATH, language: 'en' }), 'MODIFIED');
});

test('publication status that cannot be read', async () => {
  const failing = fakeClient({ error: new Error('Network down') });
  await assert.rejects(getPublicationStatus(failing.client, { path: PATH, language: 'en' }), /Network down/);

  const empty = fakeClient({ data: { jcr: { nodeByPath: null } } });
  await assert.rejects(getPublicationStatus(empty.client, { path: PATH, language: 'en' }), /no publication status/);
});
