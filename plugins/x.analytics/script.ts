/**
 * x.analytics: the owner's X account analytics for a period (impressions, likes, replies,
 * reposts, follows...), compared with the period before, and the posts of the period ranked by
 * impressions. From X's own analytics responses; needs X Premium (X shows analytics to Premium
 * accounts only). Read only.
 */
type Input = { period?: "7d" | "2w" | "4w" | "3m" | "1y"; top?: number };

export default async function run(page: Page, input: Input) {
  const period = input.period ?? "7d";
  const label = period.toUpperCase();
  const TOP = Math.max(0, Math.min(Math.floor(Number(input.top ?? 10)), 50));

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

  const pick = async (op: string) => {
    const first = await page
      .waitForResponse(gql(op), { timeout: 25000 })
      .catch(() => null);
    if (!first) {
      if (loggedOut()) throw new Error(NOT_LOGGED_IN);
      throw new Error(
        "X sent no analytics: they need X Premium, and the owner logged in to x.com.",
      );
    }
    if (period === "7d") return { response: first, data: await first.json() };
    await page.getByText(label, { exact: true }).first().click();
    const r = await page.waitForResponse(gql(op), { timeout: 25000 });
    return { response: r, data: await r.json() };
  };

  // 1. Overview: totals by engagement type, this period and the one before
  await page.goto("https://x.com/i/account_analytics");
  if (loggedOut()) throw new Error(NOT_LOGGED_IN);
  const overview = await pick("accountOverviewDailyQuery");
  const vars = JSON.parse(
    decodeURIComponent(
      overview.response.url().split("variables=")[1]?.split("&")[0] ?? "{}",
    ),
  );
  const u = overview.data?.data?.viewer_v2?.user_results?.result ?? {};
  const sum = (series: any[]) => {
    const t: Record<string, number> = {};
    for (const x of series ?? [])
      t[x.engagement_type] = (t[x.engagement_type] ?? 0) + Number(x.count ?? 0);
    return {
      impressions: t.Displayed ?? 0,
      likes: t.Fav ?? 0,
      replies: t.Reply ?? 0,
      reposts: t.Retweet ?? 0,
      quotes: t.QuoteTweet ?? 0,
      bookmarks: t.Bookmark ?? 0,
      follows: t.Follow ?? 0,
      unfollows: t.Unfollow ?? 0,
      postsCreated: (t.TweetCreate ?? 0) + (t.QuoteCreate ?? 0),
      repliesCreated: t.ReplyCreate ?? 0,
    };
  };

  // 2. Content: every post of the period with its metrics
  await page.goto("https://x.com/i/account_analytics/content");
  const content = await pick("contentPageQuery");
  const tweets =
    content.data?.data?.viewer_v2?.user_results?.result?.tweets_results ?? [];
  const metric = (t: any) => {
    const m: Record<string, number> = {};
    for (const x of t?.organic_metrics_total ?? [])
      m[x.metric_type] = Number(x.metric_value ?? 0);
    return m;
  };
  const me = user(content.data?.data?.viewer_v2?.user_results?.result).handle;
  const posts = tweets
    .map((x: any) => {
      const t = x.result ?? {};
      const m = metric(t);
      const id = t.rest_id ?? x.rest_id;
      return {
        id,
        url: me
          ? `https://x.com/${me}/status/${id}`
          : `https://x.com/i/status/${id}`,
        text: decode(String(t.details?.full_text ?? "")).slice(0, 280),
        createdAt: t.details?.created_at_ms
          ? new Date(Number(t.details.created_at_ms)).toISOString()
          : null,
        reply: !!t.reply_to_results,
        metrics: {
          impressions: m.Impressions ?? 0,
          engagements: m.Engagements ?? 0,
          likes: m.Likes ?? 0,
          replies: m.Replies ?? 0,
          reposts: m.Retweets ?? 0,
          bookmarks: m.Bookmark ?? 0,
          profileVisits: m.ProfileVisits ?? 0,
          linkClicks: m.UrlClicks ?? 0,
          follows: m.Follows ?? 0,
        },
      };
    })
    .sort((a: any, b: any) => b.metrics.impressions - a.metrics.impressions);
  const all = posts.reduce(
    (acc: any, p: any) => {
      acc.engagements += p.metrics.engagements;
      acc.profileVisits += p.metrics.profileVisits;
      acc.linkClicks += p.metrics.linkClicks;
      return acc;
    },
    { engagements: 0, profileVisits: 0, linkClicks: 0 },
  );
  const totals = { ...sum(u.current_time_series), ...all };
  return {
    period,
    from: vars.current_from_iso ?? null,
    to: vars.current_to_iso ?? null,
    account: {
      handle: me,
      followers: num(u.relationship_counts?.followers),
      verifiedFollowers: num(u.verified_follower_count),
      activeFollowers24h: num(u.realtime_active_followers?.active_count),
    },
    totals,
    previous: sum(u.previous_totals),
    engagementRate: totals.impressions
      ? Math.round((all.engagements / totals.impressions) * 1000) / 10
      : null,
    postsInPeriod: posts.length,
    topPosts: posts.slice(0, TOP),
  };
}
