/** The how-to video link (HOWTO_VIDEO_URL). Pure (node --test). */

/** The link when it is an https URL; anything else is a configuration mistake and hides the item. */
export function safeVideoUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

const ID = /^[A-Za-z0-9_-]+$/;
const idOf = (s: string | null | undefined) => (s && ID.test(s) ? s : null);

/** A player URL for YouTube, Loom and Vimeo links; null means open the link in a new tab. */
export function embedUrlFor(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, '');

  if (host === 'youtube.com' || host === 'm.youtube.com') {
    const id = url.pathname === '/watch'
      ? idOf(url.searchParams.get('v'))
      : idOf(url.pathname.match(/^\/(?:shorts|embed)\/([^/]+)/)?.[1]);
    return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
  }
  if (host === 'youtu.be') {
    const id = idOf(url.pathname.slice(1).split('/')[0]);
    return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
  }
  if (host === 'loom.com') {
    const id = idOf(url.pathname.match(/^\/(?:share|embed)\/([^/]+)/)?.[1]);
    return id ? `https://www.loom.com/embed/${id}` : null;
  }
  if (host === 'vimeo.com') {
    const m = url.pathname.match(/^\/(\d+)(?:\/([A-Za-z0-9]+))?\/?$/);
    if (!m) return null;
    return `https://player.vimeo.com/video/${m[1]}${m[2] ? `?h=${m[2]}` : ''}`;
  }
  if (host === 'player.vimeo.com') {
    const id = url.pathname.match(/^\/video\/(\d+)/)?.[1];
    return id ? `https://player.vimeo.com/video/${id}` : null;
  }
  return null;
}
