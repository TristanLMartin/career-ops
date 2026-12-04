// hunt: how a study material is shown inside the dashboard (Study materials page and
// /study-materials/<id>). Pure: no I/O, so the page, the viewer and tests share one rule set.
//
// - Stored PDFs embed from /api/profile/study-materials/file (our own route, inline).
// - Stored images show as images; stored MD/TXT/DOCX show their extracted text.
// - YouTube (videos, playlists, shorts), Loom and Vimeo use the sites' own embed players;
//   Google Drive files and Google Docs/Slides/Sheets use their /preview pages. Nothing is
//   downloaded: the browser plays it from the site, like a shared link.
// - Other web pages mostly refuse to be framed, so they show the stored readable snapshot
//   (when there is one) with a button to open the page.
// - DocSend, LinkedIn and pages with no snapshot: an "open it in a new tab" card.

const YT_ID = /^[A-Za-z0-9_-]{11}$/;

function parse(url) {
  try { return new URL(String(url ?? "")); } catch { return null; }
}

/** The embed player URL for a YouTube / Loom / Vimeo link, or null. */
export function videoEmbed(url) {
  const u = parse(url);
  if (!u || !/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  if (host === "youtube.com" || host === "youtube-nocookie.com" || host === "youtu.be") {
    let id = null;
    if (host === "youtu.be") id = u.pathname.split("/")[1] ?? null;
    else if (u.pathname === "/watch") id = u.searchParams.get("v");
    else { const m = /^\/(?:shorts|embed|live|v)\/([^/?#]+)/.exec(u.pathname); if (m) id = m[1]; }
    const list = u.searchParams.get("list");
    const okList = list && /^[A-Za-z0-9_-]{10,64}$/.test(list) ? list : null;
    if (id && YT_ID.test(id)) return `https://www.youtube-nocookie.com/embed/${id}${okList ? `?list=${okList}` : ""}`;
    if (okList) return `https://www.youtube-nocookie.com/embed/videoseries?list=${okList}`;
    return null;
  }
  if (host === "loom.com") {
    const m = /^\/(?:share|embed)\/([0-9a-f]{32})\b/i.exec(u.pathname);
    return m ? `https://www.loom.com/embed/${m[1].toLowerCase()}` : null;
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const m = /^\/(?:video\/)?(\d{5,12})\b/.exec(u.pathname);
    return m ? `https://player.vimeo.com/video/${m[1]}` : null;
  }
  return null;
}

/** A Google Drive file or Google Docs/Slides/Sheets link as its /preview page, or null. */
export function googlePreview(url) {
  const u = parse(url);
  if (!u || u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  if (host === "drive.google.com") {
    const m = /^\/file\/d\/([A-Za-z0-9_-]{10,})/.exec(u.pathname) ?? (u.pathname === "/open" && u.searchParams.get("id") ? [null, u.searchParams.get("id")] : null);
    return m && /^[A-Za-z0-9_-]{10,}$/.test(m[1]) ? `https://drive.google.com/file/d/${m[1]}/preview` : null;
  }
  if (host === "docs.google.com") {
    const m = /^\/(document|presentation|spreadsheets)\/d\/([A-Za-z0-9_-]{10,})/.exec(u.pathname);
    return m ? `https://docs.google.com/${m[1]}/d/${m[2]}/preview` : null;
  }
  return null;
}

const host = (url) => parse(url)?.hostname.replace(/^www\./, "") ?? "";

/** Why a link opens outside, in words for the card. */
function outsideReason(url) {
  const h = host(url);
  if (/(^|\.)docsend\.com$/.test(h)) return "DocSend decks only open on docsend.com (it may ask for your email).";
  if (/(^|\.)linkedin\.com$/.test(h)) return "LinkedIn only shows this when you're signed in.";
  return `${h || "This site"} can't be shown inside the dashboard.`;
}

/** The file route for a stored material. */
export const fileHref = (id, { download = false } = {}) => `/api/profile/study-materials/file?id=${encodeURIComponent(id)}${download ? "&download=1" : ""}`;

/**
 * How to show a material (publicMaterial shape: id, url, file_path, type, text_chars, awaiting_file, kind).
 * Returns { view, src?, aspect?, reason?, openHref, openLabel }:
 *   view: "pdf" | "image" | "frame" | "reader" | "text" | "awaiting" | "note" | "outside"
 *   aspect: "video" (16:9) or "doc" (tall) for frames
 *   openHref/openLabel: the "open in a new tab" target (the file, else the link), or null
 */
export function embedFor(m) {
  const type = String(m?.type ?? "");
  const file = m?.file_path ? fileHref(m.id) : null;
  const open = file ? { openHref: file, openLabel: type === "application/pdf" ? "Open PDF" : "Open file" } : m?.url ? { openHref: m.url, openLabel: `Open on ${host(m.url) || "the site"}` } : { openHref: null, openLabel: null };
  if (file) {
    if (type === "application/pdf") return { view: "pdf", src: file, ...open };
    if (type.startsWith("image/")) return { view: "image", src: file, ...open };
    return { view: "text", ...open };
  }
  if (m?.awaiting_file) return { view: "awaiting", ...open };
  if (m?.url) {
    const video = videoEmbed(m.url);
    if (video) return { view: "frame", src: video, aspect: "video", ...open };
    const g = googlePreview(m.url);
    if (g) return { view: "frame", src: g, aspect: m.kind === "video" ? "video" : "doc", ...open };
    if (m.text_chars) return { view: "reader", ...open };
    return { view: "outside", reason: outsideReason(m.url), ...open };
  }
  return { view: "note", ...open };
}
