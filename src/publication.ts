import { encodePath, escapeHtml } from './banner.ts';

/** A pushed document whose content the live site does not show. */
export type NotLive = {
  file: string;
  language: string;
  /** Its `PublicationStatus`, such as `MODIFIED`, or undefined when it could not be read. */
  status?: string;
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
 * The rows of the job summary table that lists the documents that are not
 * live, header first. Cells are HTML.
 */
export const notLiveRows = (documents: NotLive[]) => [
  [
    { data: 'File', header: true },
    { data: 'Language', header: true },
    { data: 'Status', header: true },
    { data: 'Open in jContent', header: true },
  ],
  ...documents.map(({ file, language, status, link }) => [
    `<code>${escapeHtml(file)}</code>`,
    escapeHtml(language),
    status ? escapeHtml(status) : 'unknown',
    link ? `<a href="${escapeHtml(link)}">${escapeHtml(link)}</a>` : '-',
  ]),
];
