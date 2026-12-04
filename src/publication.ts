import { encodePath, escapeHtml } from './banner.ts';

/** A pushed document that an editor must publish in the Academy. */
export type Unpublished = {
  file: string;
  language: string;
  /** The jContent URL of the document, when its path is in a site. */
  link?: string;
};

/**
 * The jContent URL of a node on the Jahia server at `origin`:
 * `/sites/academy/home/a/b` in `en` opens at
 * `${origin}/jahia/jcontent/academy/en/pages/home/a/b`, and a node under
 * `/sites/academy/contents` opens in the content folders.
 */
export const jcontentLink = (origin: string, path: string, language: string) => {
  const match = /^\/sites\/([^/]+)\/(.+)$/.exec(path);
  if (!match) return undefined;
  const [, site, rest] = match;
  const accordion = rest === 'contents' || rest.startsWith('contents/') ? 'content-folders' : 'pages';
  return `${origin}/jahia/jcontent/${encodeURIComponent(site)}/${encodeURIComponent(language)}/${accordion}/${encodePath(rest)}`;
};

/**
 * The rows of the job summary table that lists the documents to publish,
 * header first. Cells are HTML.
 */
export const unpublishedRows = (documents: Unpublished[]) => [
  [
    { data: 'File', header: true },
    { data: 'Language', header: true },
    { data: 'Open in jContent', header: true },
  ],
  ...documents.map(({ file, language, link }) => [
    `<code>${escapeHtml(file)}</code>`,
    escapeHtml(language),
    link ? `<a href="${escapeHtml(link)}">${escapeHtml(link)}</a>` : '-',
  ]),
];
