// hunt: how study materials embed (lib/hunt-study-embed.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { embedFor, googlePreview, videoEmbed } from "../../src/lib/hunt-study-embed.mjs";

test("YouTube videos, shorts, youtu.be and playlists become nocookie embeds; junk does not", () => {
  assert.equal(videoEmbed("https://www.youtube.com/watch?v=AbCdEfGhIj0"), "https://www.youtube-nocookie.com/embed/AbCdEfGhIj0");
  assert.equal(videoEmbed("https://youtu.be/Zz9Yy8Xx7W_?t=30"), "https://www.youtube-nocookie.com/embed/Zz9Yy8Xx7W_");
  assert.equal(videoEmbed("https://m.youtube.com/shorts/Qq1Ww2Ee3R-"), "https://www.youtube-nocookie.com/embed/Qq1Ww2Ee3R-");
  assert.equal(videoEmbed("https://www.youtube.com/playlist?list=PLexamplePlaylist0123456789abcdef"), "https://www.youtube-nocookie.com/embed/videoseries?list=PLexamplePlaylist0123456789abcdef");
  assert.equal(videoEmbed("https://www.youtube.com/watch?v=AbCdEfGhIj0&list=PLexamplePlaylist0123456789abcdef"), "https://www.youtube-nocookie.com/embed/AbCdEfGhIj0?list=PLexamplePlaylist0123456789abcdef");
  assert.equal(videoEmbed("https://www.youtube.com/watch?v=bad\"id"), null);
  assert.equal(videoEmbed("https://www.youtube.com/@acme"), null);
  assert.equal(videoEmbed("javascript:alert(1)"), null);
  assert.equal(videoEmbed("https://evil.com/watch?v=AbCdEfGhIj0"), null);
});

test("Loom and Vimeo players", () => {
  assert.equal(videoEmbed("https://www.loom.com/share/0123456789abcdef0123456789abcdef"), "https://www.loom.com/embed/0123456789abcdef0123456789abcdef");
  assert.equal(videoEmbed("https://loom.com/share/nothex"), null);
  assert.equal(videoEmbed("https://vimeo.com/123456789"), "https://player.vimeo.com/video/123456789");
});

test("Google Drive and Docs previews", () => {
  assert.equal(googlePreview("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view"), "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/preview");
  assert.equal(googlePreview("https://docs.google.com/document/d/1DocExampleId_abcdefghijklmnopqrstuvwxyz0/edit"), "https://docs.google.com/document/d/1DocExampleId_abcdefghijklmnopqrstuvwxyz0/preview");
  assert.equal(googlePreview("http://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view"), null);
});

test("embedFor picks one view per material", () => {
  const base = { id: "m0123456789ab", url: null, file_path: null, type: null, text_chars: null, awaiting_file: null, kind: "note" };
  assert.deepEqual(embedFor({ ...base, file_path: "x/y.pdf", type: "application/pdf" }), { view: "pdf", src: "/api/profile/study-materials/file?id=m0123456789ab", openHref: "/api/profile/study-materials/file?id=m0123456789ab", openLabel: "Open PDF" });
  assert.equal(embedFor({ ...base, file_path: "x/y.png", type: "image/png" }).view, "image");
  assert.equal(embedFor({ ...base, file_path: "x/y.md", type: "text/markdown" }).view, "text");
  assert.equal(embedFor({ ...base, awaiting_file: "guide.pdf", kind: "pdf" }).view, "awaiting");
  const yt = embedFor({ ...base, kind: "video", url: "https://www.youtube.com/watch?v=AbCdEfGhIj0" });
  assert.equal(yt.view, "frame");
  assert.equal(yt.aspect, "video");
  assert.equal(yt.openLabel, "Open on youtube.com");
  assert.equal(embedFor({ ...base, kind: "article", url: "https://acme.example/blog/x", text_chars: 4000 }).view, "reader");
  const deck = embedFor({ ...base, kind: "deck", url: "https://docsend.com/view/abc" });
  assert.equal(deck.view, "outside");
  assert.match(deck.reason, /DocSend/);
  assert.equal(embedFor(base).view, "note");
});
