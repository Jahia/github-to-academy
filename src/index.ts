import * as core from '@actions/core';
import * as github from '@actions/github';
import { Client, fetchExchange } from '@urql/core';
import { graphql } from 'gql.tada';
import * as fs from 'node:fs';
import { resolve } from 'node:path/posix';
import { inspect } from 'node:util';
import { read } from 'to-vfile';
import * as z from 'zod';
import {
  deleteIfTypeDiffers,
  ensureFirstChild,
  getCurrentUserName,
  getPublicationStatus,
  RetryableError,
  upsertNode,
  withStamp,
} from './api.ts';
import { githubBannerHtml } from './banner.ts';
import { contentProperties } from './body.ts';
import { isAcademyFrontmatter } from './frontmatter.ts';
import { toMarkdown } from './markdown.ts';
import { jcontentLink, notLiveRows, type NotLive } from './publication.ts';
import { createStickyFetch } from './sticky-fetch.ts';

const GITHUB_BANNER_NODE_NAME = 'github-banner';

/**
 * Maximum number of attempts per file. A file can fail because it links to a
 * page that comes later in the batch: it is then retried after the others.
 */
const MAX_ATTEMPTS = 3;

const defaultPublish = core.getInput('publish') !== 'false';
const defaultLanguage = core.getInput('language') || 'en';
const defaultGithubBanner = core.getInput('github-banner') !== 'false';
const overwriteProtection = core.getInput('overwrite-protection') === 'true';

/** Schema to parse the frontmatter in single content node mode. */
const ContentSchema = z.object({
  content: z.looseObject({
    $path: z.string(),
    // We could make the schema "smarter" at the expense of complexity
    // Let's keep it dumb for now
    $type: z.string().default('jacademy:textContent'),
    $mixins: z.array(z.string()).default([]),
    // `false`: the node gets the frontmatter properties only, not the markdown
    $body: z.union([z.string(), z.literal(false)]).default('textContent'),
  }),
});

/** Schema to parse the frontmatter in page and content node mode. */
const PageAndContentSchema = z.object({
  page: z.looseObject({
    $path: z.string(),
    $type: z.string().default('jnt:page'),
    $mixins: z.array(z.string()).default([]),
  }),
  content: z.looseObject({
    $subpath: z.string(),
    $type: z.string().default('jacademy:textContent'),
    $mixins: z.array(z.string()).default([]),
    // `false`: the node gets the frontmatter properties only, not the markdown
    $body: z.union([z.string(), z.literal(false)]).default('textContent'),
  }),
});

/** Whole frontmatter schema. (with individual overrides) */
const FrontmatterSchema = z
  .object({
    language: z.string().optional().default(defaultLanguage),
    publish: z.boolean().optional().default(defaultPublish),
    githubBanner: z.boolean().optional().default(defaultGithubBanner),
    // Per document only: overwriting content changed in Jahia must be a
    // deliberate decision, made for one document at a time
    overwrite: z.boolean().optional().default(false),
  })
  .and(ContentSchema.or(PageAndContentSchema));

try {
  // Retrieve input params
  // One glob per line, so a workflow can pass just the files a push actually
  // changed instead of re-pushing every document on every run.
  const patterns = core
    .getInput('files', { required: true })
    .split('\n')
    .map((pattern) => pattern.trim())
    .filter(Boolean);
  const graphqlEndpoint = new URL(core.getInput('graphql-endpoint', { required: true }));
  const graphqlAuthorization = core.getInput('graphql-authorization', { required: true });

  const headers: Record<string, string> = {
    Referer: graphqlEndpoint.origin,
    Authorization: graphqlAuthorization,
    'X-GitHub-Action': 'github-to-academy',
  };

  const client = new Client({
    url: graphqlEndpoint.toString(),
    exchanges: [fetchExchange],
    // urql sends queries as GET by default; Jahia expects every request as POST
    preferGetMethod: false,
    // The Academy is a cluster: stick to one server for the whole run so that
    // freshly created nodes are visible to the requests that follow
    fetch: createStickyFetch(),
    fetchOptions: {
      headers,
    },
  });

  // With overwrite protection, a node may only be updated when this account
  // changed it last
  const account = overwriteProtection ? await getCurrentUserName(client) : undefined;
  if (account) core.info(`🔒 Overwrite protection is on, pushing as "${account}".`);

  // Patterns may overlap, and a file pushed twice in one run would be a wasted
  // write and a confusing count
  const files = [...new Set(fs.globSync(patterns))].sort().map((file) => ({ file, attempts: 0 }));
  const total = files.length;

  core.info(
    `Found ${files.length} markdown files from ${
      patterns.length === 1 ? `glob: "${patterns[0]}"` : `${patterns.length} patterns`
    }.`,
  );

  // A file that cannot be pushed must fail the job. Every file is still
  // attempted, so one bad document does not hide the state of the others.
  const failures: string[] = [];
  let pushed = 0;
  let unchanged = 0;
  let skipped = 0;
  // Documents whose content the live site does not show, after the push
  const notLive: NotLive[] = [];

  while (files.length > 0) {
    const { file, attempts } = files.shift()!;
    try {
      const input = await read(file, { encoding: 'utf8' });

      // Set the raw URL of the document to resolve relative resources (e.g. images)
      input.data.url = `https://raw.githubusercontent.com/${github.context.repo.owner}/${github.context.repo.repo}/${github.context.sha}/${file}`;

      const output = await toMarkdown(input);

      if (!isAcademyFrontmatter(output.data.matter)) {
        core.info(`⏩ Skipped "${file}" because its frontmatter has no "content" or "page" block.`);
        skipped++;
        continue;
      }

      const html = withStamp(
        String(output),
        `https://github.com/${github.context.repo.owner}/${github.context.repo.repo}/blob/${github.context.sha}/${file}`
      );

      const frontmatter = FrontmatterSchema.parse(output.data.matter);
      const { language, publish, overwrite, content } = frontmatter;
      const owner = overwrite ? undefined : account;
      // Whether the page or content node was written, rather than left as it was
      let written = false;

      // If `page` is defined, we need to create/update the page first
      if ('page' in frontmatter) {
        const { $path, $type, $mixins, ...properties } = frontmatter.page;

        written = await upsertNode(client, {
          path: $path,
          type: $type,
          mixins: $mixins,
          properties,
          language,
          publish,
          owner,
        });

        // Render the page in edit mode to trigger area creation
        const response = await client.query(
          graphql(
            `
              query ($path: String!, $language: String!) {
                jcr {
                  nodeByPath(path: $path) {
                    renderedContent(
                      contextConfiguration: "gwt"
                      isEditMode: true
                      language: $language
                      view: "default"
                      templateType: "html"
                    ) {
                      output
                    }
                  }
                }
              }
            `
          ),
          { path: $path, language }
        );

        if (response.error) throw new RetryableError(response.error);
      }

      const path =
        'page' in frontmatter
          ? resolve(frontmatter.page.$path, frontmatter.content.$subpath)
          : frontmatter.content.$path;

      const { $path, $subpath, $type, $mixins, $body, ...properties } = content;

      // Update or create the content node
      written = (await upsertNode(client, {
        path,
        type: $type,
        mixins: $mixins,
        properties: contentProperties(properties, $body, html),
        publish,
        language,
        owner,
      })) || written;

      // Optionally maintain the "github-banner" node as the first content of the
      // page, telling editors that this content is managed on GitHub
      if (
        'page' in frontmatter &&
        frontmatter.githubBanner &&
        frontmatter.page.$type === 'jnt:page'
      ) {
        // The banner lives next to the content node
        const area = resolve(path, '..');
        const bannerPath = resolve(area, GITHUB_BANNER_NODE_NAME);

        // Remove the banner if not a rich text node
        await deleteIfTypeDiffers(client, { path: bannerPath, type: 'jnt:bigText' });

        await upsertNode(client, {
          path: bannerPath,
          type: 'jnt:bigText',
          properties: {
            text: githubBannerHtml(file),
            // Keep the banner Work In Progress so it can never reach the live site
            'j:workInProgressStatus': 'ALL_CONTENT',
          },
          language,
          publish: false,
        });

        await ensureFirstChild(client, { parent: area, name: GITHUB_BANNER_NODE_NAME });
      }

      // Ask Jahia rather than trust "publish": an unchanged document may still
      // wait for a publication, and Jahia never publishes a work-in-progress
      // one. Only the content node counts, as the page holds other content,
      // such as the banner. The content is pushed already: a failure to read
      // its status does not fail the document.
      let status: string | undefined;
      let note = '';
      try {
        status = await getPublicationStatus(client, { path, language });
        if (status !== 'PUBLISHED') note = ' - 📝 Not live in the Academy';
      } catch (error) {
        note = ` - ❔ Publication status unknown: ${(error as Error).message}`;
      }

      core.info(`${written ? '✅ Pushed' : '⏭️ Unchanged'} "${file}"${note}.`);
      if (written) pushed++;
      else unchanged++;

      if (status !== 'PUBLISHED') {
        notLive.push({
          file,
          language,
          status,
          // Editors publish the page, which holds the content
          link: jcontentLink(
            graphqlEndpoint.origin,
            'page' in frontmatter ? frontmatter.page.$path : path,
            language
          ),
        });
      }
    } catch (error) {
      if (error instanceof RetryableError && attempts + 1 < MAX_ATTEMPTS) {
        // Not an annotation: the retry, after the other files, usually succeeds
        core.startGroup(`⚠️ Failed to process "${file}", will retry.`);
        core.info(inspect(error));
        core.endGroup();
        files.push({ file, attempts: attempts + 1 });
      } else {
        core.startGroup(
          attempts > 0
            ? `❌ Failed to process "${file}" after ${attempts + 1} attempts.`
            : `❌ Failed to process "${file}".`,
        );
        core.error(inspect(error));
        core.endGroup();
        failures.push(file);
      }
    }
  }

  core.info(
    `Processed ${total} markdown files: ${pushed} pushed, ${unchanged} unchanged, ` +
      `${skipped} skipped, ${failures.length} failed.`,
  );

  if (notLive.length > 0) {
    core.info(
      `📝 ${notLive.length} of ${pushed + unchanged} documents are not live in the Academy.`
    );
    // In the job summary rather than the log, where links are clickable
    await core.summary
      .addHeading('📝 Not live in the Academy', 3)
      .addTable(notLiveRows(notLive))
      .write();
  }

  // core.error only writes an annotation; without this the job would be green
  // while nothing reached the Academy
  if (failures.length > 0)
    core.setFailed(
      `${failures.length} of ${total} markdown files could not be pushed ` +
        `to the Academy: ${failures.join(', ')}. See the grouped errors above.`,
    );
} catch (error) {
  core.setFailed((error as Error).message);
}
