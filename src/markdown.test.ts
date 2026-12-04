import assert, { AssertionError } from 'node:assert/strict';
import test from 'node:test';
import type { Options } from 'vfile';
import { fixLink, toMarkdown } from './markdown.ts';

test('all custom markdown features', async () => {
  const code = '```';
  const input: Options = {
    data: { url: 'http://example.com/path/to/file.md' },
    value: `---
ok: true
---

# Hello World!

Relative image path: ![alt text](relative.png)

![lone images will be lightboxed](lightbox.png)

${code}tsx
// Code blocks are trimmed
// tsx is changed to js
${code}

CMS links are un-escaped: [nice page](/cms/{mode}/{lang}/whatever)

<details><summary>Raw HTML</summary>

I'm hidden right?

</details>

<p>Test raw HTML processing <img src="/absolute.png" alt="" /></p>

:::success
I'm green
:::
:::danger
I'm red
:::
:::warning
I'm orange
:::
:::info
I will not get margin-top inline style

I'm blue
:::

Ensure some directives are NOT processed:

Open localhost:8080.

::ignore

![File upload](/files/{workspace}/sites/www/files/islands%20architecture%20schema.svg)

| foo | bar |
| --- | --- |
| baz | qux |
`,
  };
  const expected: Options = {
    data: { matter: { ok: true } },
    value: `<h1>Hello World!</h1>
<p>Relative image path: <img src="http://example.com/path/to/relative.png" alt="alt text"></p>
<figure class="figure"><a href="http://example.com/path/to/lightbox.png" data-toggle="lightbox" data-gallery="doc-images"><img src="http://example.com/path/to/lightbox.png" alt="lone images will be lightboxed" class="figure-img img-fluid rounded shadow"></a></figure>
<pre><code class="language-js">// Code blocks are trimmed
// tsx is changed to js</code></pre>
<p>CMS links are un-escaped: <a href="/cms/{mode}/{lang}/whatever.html">nice page</a></p>
<details><summary>Raw HTML</summary>
<p>I'm hidden right?</p>
</details>
<p>Test raw HTML processing <img src="http://example.com/absolute.png" alt=""></p>
<div class="alert alert-success"><p style="margin-bottom:0">I'm green</p></div>
<div class="alert alert-danger"><p style="margin-bottom:0">I'm red</p></div>
<div class="alert alert-warning"><p style="margin-bottom:0">I'm orange</p></div>
<div class="alert alert-info"><p>I will not get margin-top inline style</p><p style="margin-bottom:0">I'm blue</p></div>
<p>Ensure some directives are NOT processed:</p>
<p>Open localhost:8080.</p>
<p>::ignore</p>
<figure class="figure"><a href="/files/{workspace}/sites/www/files/islands%20architecture%20schema.svg" data-toggle="lightbox" data-gallery="doc-images"><img src="/files/{workspace}/sites/www/files/islands%20architecture%20schema.svg" alt="File upload" class="figure-img img-fluid rounded shadow"></a></figure>
\n\n\n\n\n\n\n\n\n\n\n\n\n<table><thead><tr><th>foo</th><th>bar</th></tr></thead><tbody><tr><td>baz</td><td>qux</td></tr></tbody></table>`,
  };

  try {
    assert.partialDeepStrictEqual(await toMarkdown(input), expected);
  } catch (error) {
    if (error instanceof AssertionError) {
      console.log(`Output HTML: \`${(error.actual as any).value.replaceAll(/[\\`]/g, '\\$&')}\``);
    }
    throw error;
  }
});

test('CMS links get ".html"', () => {
  // The link that failed in academy-docs run 41991684500
  const page =
    '/cms/{mode}/{lang}/sites/academy/home/documentation/jahia-cloud/latest/environment/upgrade-your-environment';
  assert.equal(fixLink(page), `${page}.html`);
  assert.equal(fixLink(`${page}#steps`), `${page}.html#steps`);
  assert.equal(fixLink(`${page}?a=b#steps`), `${page}.html?a=b#steps`);
  // A dot in a parent folder is not an extension
  assert.equal(
    fixLink('/cms/{mode}/{lang}/sites/academy/home/8.2/page'),
    '/cms/{mode}/{lang}/sites/academy/home/8.2/page.html'
  );
});

test('links have their {mode} and {lang} placeholders un-escaped', () => {
  assert.equal(
    fixLink('/cms/%7Bmode%7D/%7Blang%7D/sites/academy/home/page'),
    '/cms/{mode}/{lang}/sites/academy/home/page.html'
  );
});

test('other links are kept as they are', () => {
  for (const href of [
    '/cms/{mode}/{lang}/sites/academy/home/page.html',
    '/cms/{mode}/{lang}/sites/academy/home/page.html#steps',
    '/cms/{mode}/{lang}/sites/academy/home/',
    '/files/{workspace}/sites/academy/files/schema',
    '/sites/academy/home/page',
    '/modules/graphql?path=/cms/{mode}/{lang}/sites/academy/home/page',
    'https://example.com/cms/{mode}/{lang}/sites/page',
    '#anchor',
  ])
    assert.equal(fixLink(href), href);
});

test('markdown and raw HTML CMS links get ".html"', async () => {
  const output = String(
    await toMarkdown({
      data: { url: 'http://example.com/path/to/file.md' },
      value:
        '[page](/cms/{mode}/{lang}/sites/academy/home/page#steps)\n\n' +
        '<a href="/cms/{mode}/{lang}/sites/academy/home/other">other</a>\n',
    })
  );
  assert.ok(output.includes('href="/cms/{mode}/{lang}/sites/academy/home/page.html#steps"'));
  assert.ok(output.includes('href="/cms/{mode}/{lang}/sites/academy/home/other.html"'));
});
