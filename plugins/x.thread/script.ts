/**
 * x.thread: one X post with its media, quoted post, the posts it replies to and its most relevant
 * replies as a tree, read from X's own TweetDetail GraphQL responses. Read only.
 */
type Input = { url: string; maxReplies?: number };

export default async function run(page: Page, input: Input) {
  const raw = String(input.url ?? "").trim();
  const id =
    raw.match(/status(?:es)?\/(\d{5,25})/)?.[1] ??
    (raw.match(/^\d{5,25}$/) ? raw : null);
  if (!id)
    throw new Error(
      `"${raw}" is not an X post: give https://x.com/name/status/123… or its id.`,
    );
  const MAX = Math.max(
    0,
    Math.min(Math.floor(Number(input.maxReplies ?? 20)), 100),
  );

  // --- shared X helpers (same post shape as x.home-timeline) ---
  const num = (v: any) => (v == null || v === "" ? null : Number(v));
  const iso = (s: any) => {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d.toISOString();
  };
  const decode = (s: string) =>
    s.split("&lt;").join("<").split("&gt;").join(">").split("&amp;").join("&");
  const user = (u: any) => ({
    handle: u?.core?.screen_name ?? u?.legacy?.screen_name ?? null,
    name: u?.core?.name ?? u?.legacy?.name ?? null,
    verified: !!u?.is_blue_verified,
    avatar: u?.avatar?.image_url ?? u?.legacy?.profile_image_url_https ?? null,
  });
  const unwrap = (t: any) =>
    t?.__typename === "TweetWithVisibilityResults" ? t.tweet : t;
  const textOf = (t: any) => {
    const note = t?.note_tweet?.note_tweet_results?.result;
    let text: string = note?.text ?? t?.legacy?.full_text ?? "";
    for (const u of note?.entity_set?.urls ?? t?.legacy?.entities?.urls ?? [])
      if (u.url && u.expanded_url)
        text = text.split(u.url).join(u.expanded_url);
    for (const m of t?.legacy?.entities?.media ?? [])
      if (m.url) text = text.split(m.url).join("");
    return decode(text.trim());
  };
  const shape = (raw: any, deep = true): any => {
    const t = unwrap(raw);
    if (!t || !t.legacy) return null;
    const a = user(t.core?.user_results?.result);
    const id = t.rest_id ?? t.legacy.id_str;
    const url = a.handle
      ? `https://x.com/${a.handle}/status/${id}`
      : `https://x.com/i/status/${id}`;
    return {
      id,
      url,
      author: a,
      text: textOf(t),
      createdAt: iso(t.legacy.created_at),
      lang: t.legacy.lang ?? null,
      metrics: {
        replies: num(t.legacy.reply_count),
        reposts: num(t.legacy.retweet_count),
        quotes: num(t.legacy.quote_count),
        likes: num(t.legacy.favorite_count),
        bookmarks: num(t.legacy.bookmark_count),
        views: num(t.views?.count),
      },
      media: (t.legacy.extended_entities?.media ?? []).map((m: any) => ({
        type: m.type,
        video: m.type === "video" || m.type === "animated_gif",
        url:
          m.type === "photo"
            ? m.media_url_https
            : ((m.video_info?.variants ?? [])
                .filter((v: any) => v.content_type === "video/mp4")
                .sort(
                  (x: any, y: any) => (y.bitrate ?? 0) - (x.bitrate ?? 0),
                )[0]?.url ?? m.media_url_https),
        preview: m.media_url_https ?? null,
        link: m.expanded_url ?? url,
      })),
      inReplyTo: t.legacy.in_reply_to_screen_name ?? null,
      quoted:
        deep && t.quoted_status_result?.result
          ? shape(t.quoted_status_result.result, false)
          : null,
    };
  };
  const loggedOut = () => {
    const u = page.url();
    return (
      u.includes("/login") || u.includes("/i/flow") || u === "https://x.com/"
    );
  };
  const NOT_LOGGED_IN =
    "Not logged in to x.com: ask the owner to log in (browser_handoff), then retry.";
  const gql = (op: string) => (r: { url(): string }) =>
    r.url().split("?")[0]!.includes("/graphql/") &&
    r
      .url()
      .split("?")[0]!
      .endsWith("/" + op);
  const findIns = (o: any, depth = 0): any[] => {
    if (!o || typeof o !== "object" || depth > 9) return [];
    if (Array.isArray(o.instructions)) return o.instructions;
    for (const k of Object.keys(o)) {
      const found = findIns(o[k], depth + 1);
      if (found.length) return found;
    }
    return [];
  };
  /** Every item of a timeline response, with whether its entry is an ad */
  const itemsOf = (data: any) => {
    const out: { ic: any; promoted: boolean; entryId: string }[] = [];
    for (const ins of findIns(data)) {
      for (const e of ins.entries ?? (ins.entry ? [ins.entry] : [])) {
        const promoted = String(e.entryId).startsWith("promoted-");
        const c = e.content ?? {};
        if (c.itemContent)
          out.push({ ic: c.itemContent, promoted, entryId: e.entryId });
        for (const it of c.items ?? [])
          out.push({
            ic: it.item?.itemContent,
            promoted,
            entryId: it.entryId ?? e.entryId,
          });
      }
      for (const it of ins.moduleItems ?? [])
        out.push({
          ic: it.item?.itemContent,
          promoted: false,
          entryId: it.entryId,
        });
    }
    return out.filter((x) => x.ic);
  };
  /** A timeline post: reposts carry the original post and repostedBy */
  const timelinePost = (ic: any, promoted: boolean): any => {
    if (ic?.itemType !== "TimelineTweet") return null;
    const raw = unwrap(ic.tweet_results?.result);
    if (!raw?.legacy) return null;
    const rtRaw = raw.legacy.retweeted_status_result?.result;
    const post = shape(rtRaw ?? raw);
    if (!post) return null;
    post.repostedBy = rtRaw ? user(raw.core?.user_results?.result) : null;
    post.promoted = promoted || !!ic.promotedMetadata;
    return post;
  };
  /** A user row (followers, reposters...) */
  const person = (u: any) => {
    const b = user(u);
    let bio: string =
      u?.profile_bio?.description ?? u?.legacy?.description ?? "";
    for (const x of u?.profile_bio?.entities?.description?.urls ??
      u?.legacy?.entities?.description?.urls ??
      [])
      if (x.url && x.expanded_url) bio = bio.split(x.url).join(x.expanded_url);
    const rel = u?.relationship_perspectives ?? {};
    return {
      ...b,
      url: b.handle ? `https://x.com/${b.handle}` : null,
      bio: decode(bio),
      followers: num(
        u?.relationship_counts?.followers ?? u?.legacy?.followers_count,
      ),
      following: num(
        u?.relationship_counts?.following ?? u?.legacy?.friends_count,
      ),
      youFollow: !!(rel.following ?? u?.legacy?.following),
      followsYou: !!(rel.followed_by ?? u?.legacy?.followed_by),
    };
  };
  /**
   * Reads a GraphQL timeline page by page: the first response, then more by scrolling the last
   * rendered cell into view (X's virtual list ignores the wheel), until enough() or X stops.
   */
  const readTimeline = async (
    ops: string[],
    ingest: (data: any) => void,
    enough: () => boolean,
    maxIdle = 30,
  ) => {
    const match = (r: { url(): string }) => ops.some((op) => gql(op)(r));
    const next = async (ms: number) => {
      try {
        ingest(
          await (await page.waitForResponse(match, { timeout: ms })).json(),
        );
        return true;
      } catch {
        return false;
      }
    };
    let pages = 0;
    if (await next(20000)) pages++;
    else {
      if (loggedOut()) throw new Error(NOT_LOGGED_IN);
      await page.reload();
      if (await next(25000)) pages++;
      else if (loggedOut()) throw new Error(NOT_LOGGED_IN);
      else
        throw new Error(
          `X sent no ${ops[0]} data: is the owner logged in to x.com?`,
        );
    }
    const cells = page.locator('[data-testid="cellInnerDiv"]');
    let idle = 0;
    while (!enough() && idle < maxIdle) {
      try {
        await cells.last().scrollIntoViewIfNeeded();
      } catch {}
      if (await next(700)) {
        pages++;
        idle = 0;
      } else idle++;
    }
    return pages;
  };
  // --- end of shared helpers ---

  let focal: any = null;
  const context: any[] = [];
  const replies = new Map<string, any>();
  const order: string[] = [];
  let pages = 0;
  let tombstone: string | null = null;
  const take = (ic: any) => {
    if (!ic || ic.itemType !== "TimelineTweet" || ic.promotedMetadata) return;
    const r = ic.tweet_results?.result;
    if (r?.__typename === "TweetTombstone") {
      if (!focal)
        tombstone = r.tombstone?.text?.text ?? "This post is unavailable.";
      return;
    }
    const t = unwrap(r);
    const post = shape(t);
    if (!post) return;
    if (post.id === id) {
      focal = post;
      return;
    }
    const parent = t.legacy?.in_reply_to_status_id_str ?? null;
    if (!focal) {
      if (!context.some((p) => p.id === post.id)) context.push(post);
      return;
    }
    if (!parent || replies.has(post.id)) return;
    post.parentId = parent;
    replies.set(post.id, post);
    order.push(post.id);
  };
  const ingest = (data: any) => {
    const ins =
      data?.data?.threaded_conversation_with_injections_v2?.instructions;
    if (!ins) return false;
    pages++;
    for (const i of ins)
      for (const e of i.entries ?? (i.entry ? [i.entry] : [])) {
        const c = e.content ?? {};
        if (c.itemContent) take(c.itemContent);
        for (const it of c.items ?? []) take(it.item?.itemContent);
      }
    for (const it of ins.flatMap((i: any) => i.moduleItems ?? []))
      take(it.item?.itemContent);
    return true;
  };
  const next = async (ms: number) => {
    try {
      return ingest(
        await (
          await page.waitForResponse(gql("TweetDetail"), { timeout: ms })
        ).json(),
      );
    } catch {
      return false;
    }
  };

  await page.goto(`https://x.com/i/status/${id}`);
  if (!(await next(20000))) {
    if (loggedOut()) throw new Error(NOT_LOGGED_IN);
    await page.reload();
    if (!(await next(25000))) {
      if (loggedOut()) throw new Error(NOT_LOGGED_IN);
      throw new Error(
        "X sent no conversation for this post: is the owner logged in to x.com?",
      );
    }
  }
  if (!focal)
    throw new Error(
      tombstone ??
        `Post ${id} was not found (deleted, or from a protected account).`,
    );

  const topLevel = () =>
    order.filter((k) => replies.get(k).parentId === id).length;
  const cells = page.locator('[data-testid="cellInnerDiv"]');
  let idle = 0;
  while (
    topLevel() < MAX &&
    idle < 25 &&
    (focal.metrics.replies ?? 0) > topLevel()
  ) {
    try {
      await cells.last().scrollIntoViewIfNeeded();
    } catch {}
    if (await next(700)) idle = 0;
    else idle++;
  }

  // Build the tree: replies to replies go under their parent, in X's order
  const op = focal.author.handle;
  const nodes = new Map<string, any>();
  for (const k of order) {
    const { parentId, ...p } = replies.get(k);
    nodes.set(k, {
      ...p,
      op: p.author.handle === op,
      replies: [],
      _parent: parentId,
    });
  }
  const roots: any[] = [];
  for (const k of order) {
    const n = nodes.get(k);
    const parent = nodes.get(n._parent);
    delete n._parent;
    if (parent) parent.replies.push(n);
    else if (replies.get(k).parentId === id) roots.push(n);
  }
  const top = roots.slice(0, MAX);
  let count = 0;
  const walk = (n: any) => {
    count++;
    n.replies.forEach(walk);
  };
  top.forEach(walk);

  return {
    post: focal,
    context,
    replies: top,
    returned: count,
    more: (focal.metrics.replies ?? 0) > count,
  };
}
