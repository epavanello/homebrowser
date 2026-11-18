/**
 * reddit.post: one post and its comments as a tree, read from the old.reddit.com page (Reddit
 * blocks its JSON endpoints for this kind of browser; the old page renders the whole thread as
 * nested HTML). With a comment, that comment comes forward with its parents and replies.
 * Read only.
 */
type Input = {
  url?: string;
  id?: string;
  comment?: string;
  sort?: "best" | "top" | "new" | "controversial" | "old" | "qa";
  limit?: number;
  depth?: number;
  context?: number;
};

type Comment = {
  id: string;
  url: string;
  author: string;
  authorUrl: string | null;
  tags: string[];
  text: string;
  score: number | null;
  createdAt: string | null;
  edited: boolean;
  focused: boolean;
  moreReplies: number;
  moreUrl: string | null;
  replies: Comment[];
};

export default async function run(page: Page, input: Input) {
  const OLD = "https://old.reddit.com";
  const BASE = "https://www.reddit.com";
  const MAX = Math.min(input.limit ?? 50, 150);
  const abs = (u: string | null) =>
    !u
      ? null
      : u.startsWith("//")
        ? "https:" + u
        : u.startsWith("/")
          ? BASE + u
          : u;
  /** preview.redd.it/NAME.jpeg?width=..&s=.. (signed, small) → i.redd.it/NAME.jpeg (the original) */
  const original = (u: string | null) => {
    const m = u?.match(/^https?:\/\/preview\.redd\.it\/([^?#/]+)/);
    return m ? "https://i.redd.it/" + m[1] : u;
  };
  const textOf = async (loc: Locator) =>
    (await loc.count())
      ? (await loc.first().innerText()).replace(/\n{3,}/g, "\n\n").trim()
      : "";
  /** Paragraph by paragraph when the block is hidden (innerText of a hidden element is empty) */
  const mdText = async (md: Locator) => {
    if (!(await md.count())) return "";
    const shown = (await md.first().innerText()).trim();
    if (shown) return shown.replace(/\n{3,}/g, "\n\n");
    return (await md.first().locator(":scope > *").allTextContents())
      .map((p) => p.trim())
      .filter(Boolean)
      .join("\n\n");
  };
  const blocked = async () => {
    if (
      /blocked by network security/i.test(
        await page.locator("body").innerText(),
      )
    ) {
      throw new Error(
        'Reddit blocked this browser ("network security"): try again later.',
      );
    }
  };

  // ── Which post, which comment ───────────────────────────────────────────
  let postId = (input.id ?? "").replace(/^t3_/, "");
  let focus: string | null = (input.comment ?? "").replace(/^t1_/, "") || null;
  if (!postId && input.url) {
    let link = input.url.trim();
    if (/\/s\/[A-Za-z0-9]+/.test(link)) {
      // Share links redirect to the post
      await page.goto(link);
      link = page.url();
    }
    const m =
      link.match(/comments\/([a-z0-9]+)(?:\/[^/?#]*\/([a-z0-9]+))?/i) ??
      link.match(/redd\.it\/([a-z0-9]+)/i);
    if (!m) throw new Error("Not a Reddit post link: " + link);
    postId = m[1]!;
    focus = focus ?? m[2] ?? null;
  }
  if (!postId) throw new Error("Give url or id.");
  const sort = input.sort ?? "best";
  const depth = input.depth ?? 4;
  const levels = focus ? depth + 8 : depth;
  const params = new URLSearchParams({
    sort: sort === "best" ? "confidence" : sort,
    limit: String(MAX),
    depth: String(levels),
  });
  if (focus) params.set("context", String(input.context ?? 3));
  await page.goto(
    `${OLD}/comments/${postId}/${focus ? "_/" + focus + "/" : ""}?${params}`,
  );
  await blocked();

  // ── Post ─────────────────────────────────────────────────────────────────
  const t = page.locator("#siteTable > div.thing.link[data-fullname]").first();
  if (!(await t.count())) throw new Error("Post not found: " + postId);
  const attr = (name: string) => t.getAttribute(name);
  const cls = ((await attr("class")) ?? "").split(/\s+/);
  const postUrl =
    BASE + ((await attr("data-permalink")) ?? `/comments/${postId}/`);
  const domain = await attr("data-domain");
  const target = abs(await attr("data-url"));
  const author = await attr("data-author");
  const prefixed =
    (await attr("data-subreddit-prefixed")) ??
    "r/" + (await attr("data-subreddit"));
  const isSelf = cls.includes("self");
  const isGallery = /\/gallery\//.test(target ?? "");
  const isVideo =
    domain === "v.redd.it" ||
    /youtube\.com|youtu\.be|streamable\.com/.test(domain ?? "");
  const isImage =
    !isGallery &&
    /^https:\/\/i\.redd\.it\/|\.(jpe?g|png|gif|webp)(\?|$)/i.test(target ?? "");
  const kind = (await attr("data-crosspost-root-author"))
    ? "crosspost"
    : isSelf
      ? "text"
      : isGallery
        ? "gallery"
        : isVideo
          ? "video"
          : isImage
            ? "image"
            : "link";
  const media: { preview: string; video: boolean; link: string | null }[] = [];
  if (isImage && target)
    media.push({ preview: target, video: false, link: target });
  else if (isGallery) {
    const imgs = t.locator(
      "div.expando div.media-preview-content img, div.expando .gallery-tile img",
    );
    const n = Math.min(await imgs.count(), 20);
    for (let i = 0; i < n; i++) {
      const src = original(abs(await imgs.nth(i).getAttribute("src")));
      if (src && !media.some((m) => m.preview === src))
        media.push({ preview: src, video: false, link: src });
    }
  }
  if (!media.length) {
    const thumb = t.locator("a.thumbnail img");
    const src = (await thumb.count())
      ? original(abs(await thumb.first().getAttribute("src")))
      : null;
    if (src)
      media.push({
        preview: src,
        video: isVideo,
        link: kind === "link" ? target : postUrl,
      });
  }
  const flairEl = t.locator("span.linkflairlabel");
  const flair = (await flairEl.count())
    ? (await flairEl.first().getAttribute("title")) ||
      (await flairEl.first().innerText())
    : null;
  const timeEl = t.locator("p.tagline time");
  const time = (await timeEl.count())
    ? await timeEl.first().getAttribute("datetime")
    : null;
  const upvote = await textOf(page.locator("div.side div.linkinfo div.score"));
  const known = author && author !== "[deleted]";
  const post = {
    id: postId,
    url: postUrl,
    subreddit: prefixed,
    subredditUrl: `${BASE}/${prefixed}/`,
    author: known ? "u/" + author : "[deleted]",
    authorUrl: known ? `${BASE}/user/${author}/` : null,
    title: (await t.locator("a.title").first().innerText()).trim(),
    kind,
    tags: [
      flair,
      cls.includes("over18") && "NSFW",
      cls.includes("spoiler") && "Spoiler",
      cls.includes("stickied") && "Pinned",
      cls.includes("locked") && "Locked",
    ]
      .filter(Boolean)
      .map(String),
    text: await mdText(t.locator("div.expando div.usertext-body div.md")),
    link:
      kind === "link" || (kind === "video" && domain !== "v.redd.it")
        ? target
        : null,
    domain,
    media,
    score: Number(await attr("data-score")) || 0,
    upvotePercent: Number(upvote.match(/(\d+)%/)?.[1] ?? NaN) || null,
    comments: Number(await attr("data-comments-count")) || 0,
    createdAt: time ? new Date(time).toISOString() : null,
  };

  // ── Comments: the nested HTML, walked level by level ────────────────────
  let shown = 0;
  /** Replies Reddit did not render: "load more comments (5 replies)", "continue this thread" */
  const moreOf = async (box: Locator) => {
    let n = 0;
    const more = box.locator(
      ":scope > div.thing.morechildren, :scope > div.thing.morerecursion",
    );
    const count = await more.count();
    for (let i = 0; i < count; i++) {
      const label = await more.nth(i).innerText();
      n += Number(label.match(/\((\d+)\s+repl/)?.[1] ?? 1);
    }
    return n;
  };
  const walk = async (box: Locator, level: number): Promise<Comment[]> => {
    const out: Comment[] = [];
    const things = box.locator(":scope > div.thing.comment");
    const n = await things.count();
    for (let i = 0; i < n && shown < MAX; i++) {
      const c = things.nth(i);
      shown++;
      const id = ((await c.getAttribute("data-fullname")) ?? "").replace(
        /^t1_/,
        "",
      );
      const who = await c.getAttribute("data-author");
      const tagline = c.locator(":scope > div.entry p.tagline");
      const scoreEl = tagline.locator("span.score.unvoted");
      const scoreTitle = (await scoreEl.count())
        ? await scoreEl.first().getAttribute("title")
        : null;
      const cFlairEl = tagline.locator("span.flair");
      const cFlair = (await cFlairEl.count())
        ? (await cFlairEl.first().getAttribute("title")) || null
        : null;
      const cTimeEl = tagline.locator("time");
      const ctime = (await cTimeEl.count())
        ? await cTimeEl.first().getAttribute("datetime")
        : null;
      const childBox = c.locator(":scope > div.child > div.sitetable");
      const hasChildren = (await childBox.count()) > 0;
      const replies =
        hasChildren && level + 1 < levels
          ? await walk(childBox.first(), level + 1)
          : [];
      const hidden = hasChildren
        ? (await moreOf(childBox.first())) +
          (replies.length
            ? 0
            : await childBox
                .first()
                .locator(":scope > div.thing.comment")
                .count())
        : 0;
      const permalink = await c.getAttribute("data-permalink");
      out.push({
        id,
        url: permalink ? BASE + permalink : postUrl,
        author: who ? "u/" + who : "[deleted]",
        authorUrl: who ? `${BASE}/user/${who}/` : null,
        tags: [
          (await tagline.locator("a.author.submitter").count()) && "OP",
          (await tagline.locator("a.author.moderator").count()) && "Mod",
          (await tagline.locator("a.author.admin").count()) && "Admin",
          ((await c.getAttribute("class")) ?? "").includes("stickied") &&
            "Pinned",
          cFlair,
        ]
          .filter(Boolean)
          .map(String),
        text: await mdText(
          c.locator(":scope > div.entry div.usertext-body div.md"),
        ),
        score:
          scoreTitle !== null && scoreTitle !== "" ? Number(scoreTitle) : null,
        createdAt: ctime ? new Date(ctime).toISOString() : null,
        edited: (await tagline.locator("time.edited-timestamp").count()) > 0,
        focused: id === focus,
        moreReplies: hidden,
        moreUrl: hidden > 0 && permalink ? BASE + permalink : null,
        replies,
      });
    }
    return out;
  };
  const area = page.locator("div.commentarea > div.sitetable").first();
  const hasArea = (await area.count()) > 0;
  const comments = hasArea ? await walk(area, 0) : [];
  const moreTopLevel = hasArea ? await moreOf(area) : 0;

  // Around a comment old.reddit does not render the post's text: read it from the plain page
  if (isSelf && !post.text) {
    await page.goto(`${OLD}/comments/${postId}/?limit=1&depth=1`);
    await blocked();
    post.text = await mdText(
      page.locator(
        "#siteTable > div.thing.link div.expando div.usertext-body div.md",
      ),
    );
  }
  return {
    post,
    sort,
    focus,
    allCommentsUrl: focus ? postUrl : null,
    shownComments: shown,
    moreTopLevel,
    comments,
  };
}
