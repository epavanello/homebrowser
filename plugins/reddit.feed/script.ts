/**
 * reddit.feed: posts of the owner's home feed or of a subreddit, read from old.reddit.com pages
 * (Reddit answers its JSON endpoints with "blocked by network security" for this kind of
 * browser; the old pages carry every field as data-* attributes). Read only.
 */
type Input = {
  count?: number;
  sort?: "best" | "hot" | "new" | "top" | "rising";
  subreddit?: string;
  time?: "hour" | "day" | "week" | "month" | "year" | "all";
};

export default async function run(page: Page, input: Input) {
  const OLD = "https://old.reddit.com";
  const BASE = "https://www.reddit.com";
  const sub = (input.subreddit ?? "")
    .trim()
    .replace(/^\/?r\//i, "")
    .replace(/\/+$/, "");
  const sort = input.sort ?? (sub ? "hot" : "best");
  const count = Math.max(1, Math.min(input.count ?? 15, 100));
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

  let url: string | null =
    `${OLD}${sub ? "/r/" + sub : ""}/${sort}/` +
    (sort === "top" ? `?t=${input.time ?? "day"}` : "");
  const posts: unknown[] = [];
  let pages = 0;
  while (url && posts.length < count && pages < 5) {
    await page.goto(url);
    pages++;
    if (
      /blocked by network security/i.test(
        await page.locator("body").innerText(),
      )
    ) {
      throw new Error(
        'Reddit blocked this browser ("network security"): try again later.',
      );
    }
    const things = page.locator("#siteTable > div.thing.link[data-fullname]");
    const n = await things.count();
    for (let i = 0; i < n && posts.length < count; i++) {
      const t = things.nth(i);
      if ((await t.getAttribute("data-promoted")) === "true") continue;
      const attr = (name: string) => t.getAttribute(name);
      const cls = ((await attr("class")) ?? "").split(/\s+/);
      const permalink = (await attr("data-permalink")) ?? "";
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
        /^https:\/\/i\.redd\.it\/|\.(jpe?g|png|gif|webp)(\?|$)/i.test(
          target ?? "",
        );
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
      const thumbEl = t.locator("a.thumbnail img");
      const thumb = (await thumbEl.count())
        ? abs(await thumbEl.first().getAttribute("src"))
        : null;
      const preview = isImage ? target : original(thumb);
      const flairEl = t.locator("span.linkflairlabel");
      const flair = (await flairEl.count())
        ? (await flairEl.first().getAttribute("title")) ||
          (await flairEl.first().innerText())
        : null;
      const timeEl = t.locator("p.tagline time");
      const time = (await timeEl.count())
        ? await timeEl.first().getAttribute("datetime")
        : null;
      const postUrl = BASE + permalink;
      const known = author && author !== "[deleted]";
      posts.push({
        id: ((await attr("data-fullname")) ?? "").replace(/^t3_/, ""),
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
        link:
          kind === "link" || (kind === "video" && domain !== "v.redd.it")
            ? target
            : null,
        domain,
        media: preview
          ? [
              {
                preview,
                video: kind === "video",
                link: kind === "image" || kind === "link" ? target : postUrl,
              },
            ]
          : [],
        score: Number(await attr("data-score")) || 0,
        comments: Number(await attr("data-comments-count")) || 0,
        createdAt: time ? new Date(time).toISOString() : null,
      });
    }
    const next = page.locator("span.next-button a");
    url = (await next.count()) ? await next.first().getAttribute("href") : null;
  }
  return {
    feed: sub ? "r/" + sub : "home",
    sort,
    ...(sort === "top" ? { time: input.time ?? "day" } : {}),
    returned: posts.length,
    posts,
  };
}
