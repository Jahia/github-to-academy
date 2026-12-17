/**
 * The properties to write on the content node: those of the frontmatter, plus the rendered markdown in the
 * `$body` property. With `$body: false` the node gets the frontmatter properties only: this pushes a node
 * whose values are all structured data, such as a store security advisory, from a document with no body.
 */
export const contentProperties = (
  properties: Readonly<Record<string, unknown>>,
  body: string | false,
  html: string
): Record<string, unknown> => (body === false ? { ...properties } : { ...properties, [body]: html });
