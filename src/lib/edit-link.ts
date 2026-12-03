// Where a pasted chart image links to: the editor on /make with that chart loaded, so someone who
// sees the chart in a README or an email can open it, change it and make their own. A short URL
// (/c/{id}.png) carries no config, and a very long URL would double in the snippet, so both link
// to /make as it opens. Pure, so the page script and the API build the same link.
export const EDIT_LINK_MAX = 4000;

export function editLink(imageUrl: string): string {
  let url: URL;
  try {
    url = new URL(imageUrl);
  } catch {
    return 'https://chartpng.dev/make';
  }
  const make = `${url.origin}/make`;
  if (url.pathname !== '/chart') return make;
  // Also ( ) ' ! *, which encodeURIComponent leaves and which would end a Markdown link early.
  const encoded = encodeURIComponent(imageUrl).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const linked = `${make}#url=${encoded}`;
  return linked.length <= EDIT_LINK_MAX ? linked : make;
}
