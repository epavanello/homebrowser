/**
 * x.notifications: the owner's X notifications (All and Mentions tabs, merged) since a time,
 * read from X's own NotificationsTimeline GraphQL responses. Opening the page marks them read
 * on X, as it does in the app.
 */
type Input = { since?: string; max?: number };

export default async function run(page: Page, input: Input) {
  const MAX = Math.max(
    1,
    Math.min(Math.floor(Number(input.max ?? 100)) || 100, 300),
  );
  const sinceRaw = String(input.since ?? "24h")
    .trim()
    .toLowerCase();
  const now = new Date();
  let since: Date;
  const rel = sinceRaw.match(/^(\d{1,4})\s*([hd])$/);
  if (sinceRaw === "today")
    since = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  else if (sinceRaw === "yesterday")
    since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  else if (rel)
    since = new Date(
      now.getTime() - Number(rel[1]) * (rel[2] === "h" ? 3600e3 : 86400e3),
    );
  else since = new Date(String(input.since));
  if (isNaN(since.getTime())) {
    throw new Error(
      `since "${input.since}" is not understood: use today, yesterday, 12h, 3d or an ISO date (2026-11-18T08:00:00Z).`,
    );
  }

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

  const kindOf = (element: string, icon: string) => {
    const e = `${element} ${icon}`.toLowerCase();
    if (e.includes("repl")) return "reply";
    if (e.includes("quote")) return "quote";
    if (e.includes("mention")) return "mention";
    if (e.includes("follow") || e.includes("person_icon")) return "follow";
    if (e.includes("like") || e.includes("heart") || e.includes("favorite"))
      return "like";
    if (e.includes("retweet") || e.includes("repost")) return "repost";
    return "other";
  };

  const items: any[] = [];
  const seen = new Set<string>();
  let unreadAbove = Infinity;
  let oldest = Infinity;
  let pages = 0;
  const ingest = (data: any) => {
    const tl =
      data?.data?.viewer_v2?.user_results?.result?.notification_timeline
        ?.timeline;
    if (!tl) return false;
    pages++;
    for (const ins of tl.instructions ?? []) {
      if (
        ins.type === "TimelineMarkEntriesUnreadGreaterThanSortIndex" &&
        unreadAbove === Infinity
      ) {
        const v = Number(ins.sort_index ?? ins.sortIndex);
        if (!isNaN(v)) unreadAbove = v;
      }
      for (const e of ins.entries ?? []) {
        const c = e.content?.itemContent;
        if (!c) continue;
        const element = e.content?.clientEventInfo?.element ?? "";
        let item: any = null;
        if (c.itemType === "TimelineNotification") {
          const users = (c.template?.from_users ?? [])
            .map((x: any) => user(x.user_results?.result))
            .filter((x: any) => x.handle);
          const target = (c.template?.target_objects ?? [])
            .map((x: any) => shape(x.tweet_results?.result, false))
            .find(Boolean);
          item = {
            id: c.id ?? e.entryId,
            type: kindOf(element, c.notification_icon ?? ""),
            text: decode(c.rich_message?.text ?? c.message?.text ?? ""),
            createdAt: iso(c.timestamp_ms),
            users: users.slice(0, 5),
            post: target ?? null,
            url:
              target?.url ??
              String(c.notification_url?.url ?? "").replace(
                "https://twitter.com/",
                "https://x.com/",
              ) ??
              null,
          };
        } else if (c.itemType === "TimelineTweet") {
          const post = shape(c.tweet_results?.result);
          if (!post) continue;
          const kind = kindOf(element, "");
          const type = kind === "other" ? "mention" : kind;
          const who = post.author.name ?? "@" + post.author.handle;
          item = {
            id: post.id,
            type,
            text:
              type === "reply"
                ? `${who} replied to you`
                : type === "quote"
                  ? `${who} quoted your post`
                  : `${who} mentioned you`,
            createdAt: post.createdAt,
            users: [post.author],
            post,
            url: post.url,
          };
        }
        if (!item) continue;
        const t = item.createdAt ? new Date(item.createdAt).getTime() : NaN;
        if (!isNaN(t)) oldest = Math.min(oldest, t);
        const key = item.type + ":" + item.id;
        if (
          seen.has(key) ||
          seen.has("post:" + item.post?.id + ":" + item.type)
        )
          continue;
        seen.add(key);
        if (item.post) seen.add("post:" + item.post.id + ":" + item.type);
        item._s = Number(e.sortIndex);
        item._t = t;
        items.push(item);
      }
    }
    return true;
  };
  const isTl = (r: { url(): string }) =>
    r.url().split("?")[0]!.endsWith("/NotificationsTimeline");
  const next = async (ms: number) => {
    try {
      return ingest(
        await (await page.waitForResponse(isTl, { timeout: ms })).json(),
      );
    } catch {
      return false;
    }
  };
  const readTab = async (first: boolean) => {
    if (!first || !(await next(20000))) {
      if (first) {
        await page.reload();
        if (!(await next(25000)))
          throw new Error(
            loggedOut()
              ? NOT_LOGGED_IN
              : "X sent no notifications: is the owner logged in to x.com?",
          );
      } else if (!(await next(15000))) return;
    }
    const cells = page.locator('[data-testid="cellInnerDiv"]');
    let idle = 0;
    const startOldest = () => oldest;
    while (oldest >= since.getTime() && items.length < MAX * 2 && idle < 30) {
      const before = startOldest();
      try {
        await cells.last().scrollIntoViewIfNeeded();
      } catch {}
      if (await next(700)) idle = oldest < before ? 0 : idle + 5;
      else idle++;
    }
  };

  await page.goto("https://x.com/notifications");
  if (loggedOut()) throw new Error(NOT_LOGGED_IN);
  await readTab(true);
  // Mentions: X's own tab, merged (replies and mentions the All tab may have folded)
  oldest = Infinity;
  try {
    await page.locator('a[href="/notifications/mentions"]').first().click();
    await readTab(false);
  } catch {}

  const out = items
    .filter((i) => isNaN(i._t) || i._t >= since.getTime())
    .sort((a, b) => (b._t || 0) - (a._t || 0))
    .slice(0, MAX)
    .map(({ _t, _s, ...i }) => ({ ...i, unread: _s > unreadAbove }));
  const counts: Record<string, number> = {};
  for (const i of out) counts[i.type] = (counts[i.type] ?? 0) + 1;
  return {
    since: since.toISOString(),
    returned: out.length,
    unread: out.filter((i: any) => i.unread).length,
    counts,
    pagesFetched: pages,
    notifications: out,
  };
}
