/**
 * x.follow: ACTS. Follows or unfollows an X account with the owner's account, with X's own button
 * on the profile. Already following (or not) is reported, not repeated. dryRun clicks nothing.
 */
type Input = {
  handle: string;
  action: "follow" | "unfollow";
  dryRun?: boolean;
};

export default async function run(page: Page, input: Input) {
  const raw = String(input.handle ?? "").trim();
  const handle = (
    raw.match(/(?:x|twitter)\.com\/@?([A-Za-z0-9_]{1,15})/i)?.[1] ??
    raw.replace(/^@/, "")
  ).split(/[/?#]/)[0]!;
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle))
    throw new Error(
      `Nothing was done. "${raw}" is not an X handle: give @name, name or https://x.com/name.`,
    );
  if (input.action !== "follow" && input.action !== "unfollow")
    throw new Error("Nothing was done. action must be follow or unfollow.");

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

  await page.goto(`https://x.com/${handle}`);
  const header = page.locator('[data-testid="placementTracking"]').first();
  try {
    await header.waitFor({ timeout: 20000 });
  } catch {
    if (loggedOut()) throw new Error("Nothing was done. " + NOT_LOGGED_IN);
    throw new Error(
      `Nothing was done. @${handle} has no follow button (it does not exist, is suspended, or is the owner).`,
    );
  }
  const followBtn = header.locator('[data-testid$="-follow"]');
  const unfollowBtn = header.locator('[data-testid$="-unfollow"]');
  const following = async () => (await unfollowBtn.count()) > 0;
  const want = input.action === "follow";
  const url = `https://x.com/${handle}`;
  if ((await following()) === want)
    return {
      url,
      action: input.action,
      done: false,
      already: true,
      dryRun: !!input.dryRun,
    };
  if (!want && !(await following()) && !(await followBtn.count()))
    throw new Error("Nothing was done. The profile shows no follow button.");
  if (input.dryRun)
    return {
      url,
      action: input.action,
      done: false,
      already: false,
      dryRun: true,
    };

  if (want) await followBtn.first().click();
  else {
    await unfollowBtn.first().click();
    await page
      .locator('[data-testid="confirmationSheetConfirm"]')
      .first()
      .click();
  }
  let now = !want;
  for (let i = 0; i < 20 && now !== want; i++) {
    await page.waitForTimeout(300);
    now = await following();
  }
  if (now !== want)
    throw new Error(
      `X did not confirm the ${input.action}: check the profile before retrying.`,
    );
  return {
    url,
    action: input.action,
    done: true,
    already: false,
    dryRun: false,
  };
}
