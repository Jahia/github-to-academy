# GitHub to Academy

This repository contains a GitHub Action to push markdown files to [Jahia Academy](https://academy.jahia.com/).

## Usage

We recommend using this action in two workflows:

- On release
- On manual trigger

```yaml
# .github/workflows/push-docs.yml
name: Push Docs to the Academy

on:
  release:
    types: [published]
  workflow_dispatch:

jobs:
  push-docs:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout code
        uses: actions/checkout@v5

      - uses: Jahia/github-to-academy@v1
        with:
          files: docs/**/*.md
          graphql-endpoint: ${{ secrets.ACADEMY_ENDPOINT }}
          graphql-authorization: ${{ secrets.ACADEMY_AUTHORIZATION }}
```

### Writing markdown files

The most basic use case for this action is mapping one markdown file to one JCR node:

```md
---
# The frontmatter contains metadata for the academy
content:
  # The path to the node in the JCR, mandatory
  $path: /sites/academy/home/...
  # Type of the node, defaults to "jacademy:textContent"
  $type: jnt:bigText
  # Mixins to apply to the node, optional. Applied before the properties are
  # set, so a property a mixin defines can be set in the same push.
  $mixins: ['jmix:keywords']
  # The name of the prop that holds the HTML content,
  # defaults to "textContent" if unset, mandatory for custom node types.
  # false: the node gets the properties below only, and the markdown is ignored
  $body: text
  # All non $-prefixed properties will be passed as-is to create/update the node
  # Note that mandatory properties must be set
  'jcr:title': My Title
  ...: ...
---

## Write markdown here!

This file will be converted to HTML and pushed to the `text` property of the big text node type.

A file whose frontmatter has neither a `content` nor a `page` block is skipped, and so is a file with no
frontmatter: a `docs/` folder can hold documents that are not for the Academy, such as Architecture Decision
Records, whose frontmatter carries their own `status` and `date`.
```

A node made only of structured values, with no rich text, takes `$body: false`. The file then needs no
markdown body, and the action writes the frontmatter properties only. academy-docs uses this to push its
security advisories to the Jahia Store as `jnt:forgeSecurityAdvisory` nodes:

```md
---
content:
  $path: /sites/<store-site>/contents/security-advisories/jsa-2026-0036
  $type: jnt:forgeSecurityAdvisory
  $body: false
  advisoryId: JSA-2026-0036
  severity: medium
  cvss: { type: DOUBLE, value: '6.0' }
  fixedIn: ['jahia-core@8.2.3.7']
---
```

In the specific case of the academy, we usually want to map one markdown file to one academy page, which requires creating/updating many nodes at once. For now, the action supports creating one parent node (usually the page) for the content node (that usually lives in an area).

The markdown frontmatter can be extended to contain the details of the parent page:

```md
---
# This "page" section describes the parent node to create/update
page:
  # Path to the page in the JCR
  $path: /sites/academy/home/...
  # Node type of the page, defaults to "jnt:page"
  $type: jnt:page
  # All other properties will be passed as-is to create/update the page node
  # Note that mandatory properties must be set (mandatory props for "jnt:page":)
  'jcr:title': Page title
  'j:templateName': documentation

# The content node stays *almost* the same
content:
  # Where to create/update the content node, relative to the page (replaces $path)
  $subpath: document-area/content
  # The rest of the section stays the same
  $type: jnt:bigText
  $body: text
  ...other props...: will be passed as-is to create/update the content node
---

I'm a happy markdown document!
```

### Property types

Properties are mapped onto a JCR type from the value written in the frontmatter:

| Frontmatter | JCR type |
| --- | --- |
| `a string` | `STRING` |
| `true` / `false` | `BOOLEAN` |
| `!!timestamp 2026-10-01` | `DATE` |
| `['a', 'b']` | multivalued, type taken from the elements |

A **bare number is rejected**, because YAML parses it before this action sees it:
`0123` arrives as `123`, `0x1F` as `31`, `1.10` as `1.1`, and a long id loses
precision. The text that was written is already gone, so storing it would mean
storing a different value than the file shows. Quote it to keep it as written,
or use the explicit form below to store a real number.

An **unquoted ISO-8601 timestamp is a string**, not a date: YAML 1.2 has no
implicit timestamp type. Use `!!timestamp`, or the explicit form.

Some JCR types cannot be told apart from a string - a weakreference is only a
path or a uuid, and so are `NAME`, `PATH` and `URI`. Set those explicitly:

```yaml
content:
  $path: /sites/academy/contents/...
  $type: jacademy:kbEntry
  $mixins: ['jacademix:metadatas']
  # A weakreference is resolved from either a path or a uuid
  products:
    type: WEAKREFERENCE
    values:
      - /sites/systemsite/categories/products/jahia
  lastUpdated:
    type: DATE
    value: 2026-10-01T00:00:00.000Z
  rating:
    type: LONG
    value: 42
```

`type` accepts any value of the `JCRPropertyType` enum, and the optional
`option` any value of `JCRPropertyOption` (currently only `ENCRYPTED`). Exactly
one of `value` or `values` is required.

A multivalued property has a single type, so an array that mixes value types is
rejected rather than silently coerced. Use the explicit form to choose the type.

Mixins are only ever **added**. Removing one from `$mixins` leaves it on the
node, since dropping a mixin would delete the properties it defines.

Other top-level properties can be set in the frontmatter to override default values for one specific document:

```md
---
# The default value is "en", but the node(s) can be pushed in another language
language: fr

# Enforce or prevent publication for individual pages
publish: false

# Enforce or prevent the GitHub banner for individual pages (see below)
githubBanner: false

# Update the nodes even if someone else changed them last (see "Protecting changes made in Jahia")
overwrite: true
---
```

### Pointing editors back to GitHub

Content pushed by this action should be edited on GitHub, not in Jahia: manual edits are
overwritten by the next push. To make that visible to editors, the action maintains a banner on
every page it pushes. This is on by default; set the `github-banner` input to `'false'` to turn
it off:

```yaml
- uses: Jahia/github-to-academy@v1
  with:
    files: docs/**/*.md
    graphql-endpoint: ${{ secrets.ACADEMY_ENDPOINT }}
    graphql-authorization: ${{ secrets.ACADEMY_AUTHORIZATION }}
    github-banner: 'false'
```

When enabled, for every document whose page is of type `jnt:page`, the action creates a
`jnt:bigText` node named `github-banner` next to the content node, containing an alert that
links to the source markdown file on the repository's default branch (`jnt:bigText` because
its `text` property is a richtext, so the alert markup is rendered instead of escaped):

```html
<div class="alert alert-info">
  This content is managed on GitHub and pushed to the Academy automatically: ...
</div>
```

Whether the page is new or already existed, the action also ensures the `github-banner`
node is the **first** child there, so the alert shows up above the content.

The banner node is created with `j:workInProgressStatus: ALL_CONTENT` (Work In Progress),
so Jahia never publishes it: it is only visible to editors.

The flag can be overridden for one specific document with the `githubBanner` top-level
frontmatter property.

### Protecting changes made in Jahia

By default, every push overwrites the page and content nodes of a document, whoever changed them
last. Set the `overwrite-protection` input to `'true'` to refuse instead:

```yaml
- uses: Jahia/github-to-academy@v1
  with:
    files: docs/**/*.md
    graphql-endpoint: ${{ secrets.ACADEMY_ENDPOINT }}
    graphql-authorization: ${{ secrets.ACADEMY_AUTHORIZATION }}
    overwrite-protection: 'true'
```

The action then only updates an existing node when its last contributor is the account the action
is authenticated as. The last contributor is `jcr:lastModifiedBy`. Jahia leaves that property empty
on a node the action has just created, until the node is first changed, so the action then reads
`jcr:createdBy` instead. Otherwise the document fails, without retry, and the
other documents are still pushed. This happens when:

- an editor changed the content in Jahia since the last push: bring their changes into the
  markdown file first;
- the `$path` of a document points at content that was never pushed from GitHub.

To update the nodes anyway, add `overwrite: true` to the frontmatter of the document. After that
push the action is their last contributor again, so the flag can be removed.

New nodes are always created.

### Unchanged documents

Before writing a node, the action reads its values in Jahia. When they are the ones it would push,
it writes nothing, because any write, even of the same values, marks a published node as modified.
The `Pushed at` comment at the top of the body is left out of this comparison. The log shows
`⏭️ Unchanged` for such a document. With `publish` on, an unchanged node is still published, which
does nothing to a node that is already live.

So pushing every file on every run is safe: only the documents whose markdown, frontmatter or
conversion changed are written. A change made in Jahia makes the values differ, so the next push
overwrites it, or refuses to with `overwrite-protection`.

### Documents that are not live

After pushing a document, the action asks Jahia for the publication status of its content node
(not of its page, which also holds other content, such as the banner). When the live site does not
show what the edit workspace holds, the line of the document in the log ends with
`📝 Not live in the Academy`, and the run's summary page lists it with its status and a link to open
it in jContent, on the server set in `graphql-endpoint`. This covers:

- a document pushed with `publish: false`, in this run or in an earlier one that nobody published
  since (`NOT_PUBLISHED` or `MODIFIED`);
- a work-in-progress document (`j:workInProgressStatus: ALL_CONTENT`), which Jahia does not publish
  even with `publish: true`.

When the status cannot be read, the line ends with `❔ Publication status unknown`; the document
does not fail, as its content is already pushed.

### Additional markdown transformations

All standard markdown syntax is supported, [with some additional features added to better support the academy.](./src/markdown.ts)

- Image tags with a relative path are rewritten to point to the GitHub raw URL, relative to the markdown file. This only works with public GitHub repos!

  <!-- prettier-ignore -->
  ```md
  <!-- Before -->
  ![alt text](relative.png)

  <!-- After -->
  <img src="https://raw.githubusercontent.com/username/repo/branch/docs/relative.png" alt="alt text" />
  ```

- CMS links (links starting with `/cms/{mode}/{lang}` or `/files/{workspace}`) are supported, and will use the correct vanity URL.

- CMS links (`/cms/{mode}/{lang}/...`) get the `.html` extension Jahia requires, when it is
  missing: without it, Jahia refuses the content with `Invalid link`. Other links are kept as they
  are.

  <!-- prettier-ignore -->
  ```md
  <!-- Before -->
  [Upgrade](/cms/{mode}/{lang}/sites/academy/home/documentation/upgrade#steps)

  <!-- After -->
  <a href="/cms/{mode}/{lang}/sites/academy/home/documentation/upgrade.html#steps">Upgrade</a>
  ```

- [Bootstrap alerts](https://getbootstrap.com/docs/5.3/components/alerts/) have a custom markdown syntax:

  <!-- prettier-ignore -->
  ```md
  <!-- Before -->
  :::warning
  Be careful!
  :::

  <!-- After -->
  <div class="alert alert-warning">
  <p>Be careful!</p>
  </div>
  ```

  Supported types are: `success` (green), `danger` (red), `warning` (yellow) and `info` (blue).

- Code blocks are trimmed and TypeScript language identifiers (`ts`, `tsx`) are replaced with `js` in the output to be compatible with the list of languages supported by the [hl.js](https://github.com/Jahia/jahia-academy-template/blob/master/src/main/resources/javascript/highlight.min.js) copy of the academy.

- Tables are supported using the [GitHub Flavored Markdown syntax](https://github.github.com/gfm/#tables-extension-).

## Contributing

Contributions are welcome!

This repository is a [JavaScript Action](https://docs.github.com/en/actions/tutorials/create-actions/create-a-javascript-action).

The `main` branch is the development branch, it does not contain the build _artifact_ (a JS bundle), and therefore cannot be used directly as an action. All commits to the `main` branch will trigger a workflow to build the action and publish it to the `v1` branch.

Because the project is meant to run on GitHub, it currently does not have a local development environment. However, for "reproducible" parts, there are unit tests that can be run with `yarn test`.

```bash
# Install dependencies
yarn install

# Run tests
yarn test
```

If you want to try out changes before opening a PR, the best approach is to fork the repository and use `<you>/github-to-academy@v1` in your workflow.
