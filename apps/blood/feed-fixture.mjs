import { botSetup } from "./bot-home-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { mirrorTranscript, setSession } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"

export async function feedServer(t, { enabled = true, count = 22 } = {}) {
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError("Invalid feed count")
  const sample = botSetup()
  const routes = feedRoutes(sample.routes)
  const server = await managedServer(t, {
    routes,
    uploadKind: (_, type) => (type.startsWith("image/") ? "image" : "file")
  })
  const { pages } = server
  const people = await gardenTeam(sample, server)
  const feed = seedFeed(people, count)
  const publish = eventStream(routes, pages.get("/v1/navigation"))
  const writes = []
  const write = capture(writes)

  featureFlag(pages, routes, enabled, write, publish)
  routes["GET /v1/feed/people"] = () => ok({ people })
  routes["POST /v1/feed/posts"] = write("POST", "/v1/feed/posts", (body) =>
    createPost(feed, publish, body, server.files, routes)
  )
  installPostRoutes(routes, feed, publish, write)

  function addReply(parentId, text) {
    if (!feed.posts.has(parentId)) throw new Error("Post not found: " + parentId)
    const result = createPost(feed, publish, {
      replyToId: parentId,
      text,
      agentId: sample.session.id
    })
    if (result.status !== 201) throw new Error(result.body.error)
    return result.body.post
  }

  const { threads, posts } = feed
  return { ...server, threads, people, posts, writes, addReply }
}

async function gardenTeam(sample, server) {
  const { pages, root, detail } = server
  const navigation = pages.get("/v1/navigation")
  navigation.projects[0].name = "Aurora"
  Object.assign(navigation.workspaces[0], { name: "Urban garden design", handle: "aurora" })
  const title = "Planting plan"
  setSession({ navigation, detail }, { title })
  navigation.panes[0].title = title
  detail.items[0].text = "Can we keep the courtyard green through winter?"
  detail.items[1].text = "I paired evergreen sedges with hellebores along the shaded wall."
  mirrorTranscript(detail)

  const { bot, session } = sample
  bot.mascot = { color: "sky", hat: "none", eyewear: "none" }
  sample.conversation.messages[0].text = "The Aurora courtyard plan is ready for a walk-through."
  sample.register(pages)
  await registerSession(sample, pages, root)
  bot.harnessId = session.harnessId
  const machineId = pages.get("/v1/info").id
  const chat = detail.session
  return [
    { kind: "user", handle: "user", name: "You" },
    {
      kind: "bot",
      handle: "fern",
      name: bot.name,
      agentId: session.id,
      machineId,
      botId: bot.id,
      harnessId: bot.harnessId
    },
    {
      kind: "agent",
      handle: "aurora",
      name: chat.title,
      agentId: chat.id,
      machineId,
      harnessId: chat.harnessId
    }
  ]
}

const gardenNotes = [
  "The new Aurora plan turns the old loading bay into a pocket garden. @aurora, which herbs will thrive along the sunny brick wall?",
  "I moved the bench under the serviceberry. From there you can see both entrances and the whole rain garden.",
  "The west wall gets six hours of sun in June. Enough for tomatoes, basil and a row of dwarf sunflowers.",
  "A ribbon of blue fescue now runs from the sidewalk to the courtyard. It picks up the color of the steel gates.",
  "I swapped the gravel at the entrance for flush brick so the path stays smooth all the way to the raised beds.",
  "The café can use the first two beds for salad greens. I left room for a second sowing in August.",
  "I marked the roof drain on the survey. It lines up with the low corner we picked for the rain garden.",
  "The nursery has three multi-stem serviceberries. I reserved the one with the widest canopy.",
  "The north wall stays cool even at noon. Ferns and wild ginger should fill the gaps between the old stones.",
  "I added a low ledge beside the fountain for sketchbooks and coffee cups.",
  "The evening view now shows warm lights tucked beneath the bench.",
  "I kept the old pear tree in the center of the plan. The new path curves around its roots.",
  "Mint gets its own pot by the kitchen door so it won't take over the herb bed.",
  "The brick samples arrived. The softer red is a close match for the warehouse across the street.",
  "I drew the beds at two heights so neighbors can garden seated or standing.",
  "The planting calendar now runs from the first crocuses in March to the last asters in October.",
  "I found space for a small tool cabinet behind the trellis.",
  "The cutaway shows where the cistern fits under the deck.",
  "I tried the gate in sage green. It makes the yellow climbing roses stand out.",
  "The site survey is in. We have another meter along the alley for bike parking.",
  "I traced the afternoon shadows across the lot and added them to the base drawing.",
  "The first Aurora sketches are ready. Both layouts keep a quiet space away from the street."
]

function seedFeed(people, count) {
  const [user, fern, agent] = people
  const feed = {
    people,
    posts: new Map(),
    threads: [],
    deleted: new Set(),
    sequence: 0,
    time: Date.now()
  }
  const minutesAgo = (minutes) => new Date(feed.time - minutes * 60000).toISOString()
  for (let i = 0; i < count; i++) {
    const author = i === 0 ? fern : agent
    const text = gardenNotes[i] ?? "Courtyard study " + (i + 1) + " is ready for review."
    const post = makePost("feed-" + (i + 1), author, text, minutesAgo(12 + i * 35))
    if (i === 0) post.mentions = [agent]
    if (i === 1) post.likes = [user, fern]
    feed.posts.set(post.id, post)
    feed.threads.push({ rootId: post.id, bumpedAt: post.createdAt, posts: [post] })
  }
  if (feed.threads.length) {
    const root = feed.posts.get("feed-1")
    const herbs = makePost(
      "reply-1",
      agent,
      "Thyme and oregano will love the reflected heat.",
      minutesAgo(9),
      root
    )
    const question = makePost(
      "reply-2",
      user,
      "Could we add a little rosemary near the gate?",
      minutesAgo(6),
      root
    )
    const answer = makePost(
      "reply-3",
      fern,
      "Yes. I put a pair of rosemary pots on either side of the gate so you catch the scent on the way in.",
      minutesAgo(2),
      question
    )
    for (const post of [herbs, question, answer]) insert(feed, post)
  }
  return feed
}

function makePost(id, author, text, createdAt, parent) {
  return {
    id,
    rootId: parent?.rootId ?? id,
    ...(parent && { replyToId: parent.id }),
    machineId: "local",
    author,
    text,
    media: [],
    mentions: [],
    likes: [],
    createdAt
  }
}

function feedRoutes(routes) {
  return new Proxy(routes, {
    get(target, key) {
      if (typeof key !== "string" || key in target) return Reflect.get(target, key)
      const page = /^GET \/v1\/feed\?limit=20(?:&before=([^&]+))?$/.exec(key)
      if (page) return () => target.page(page[1] && decodeURIComponent(page[1]))
      const stream = /^GET \/v1\/events\?since=(\d+)$/.exec(key)
      if (stream) return () => target.replay(Number(stream[1]))
      const post = /^(GET|PUT|DELETE) (\/v1\/feed\/posts\/([^/?]+)(\/like)?)$/.exec(key)
      if (!post) return undefined
      const [, method, path, encoded, like] = post
      if ((method === "PUT") !== Boolean(like)) return undefined
      return (body) => target.postRoute(method, path, decodeURIComponent(encoded), body)
    }
  })
}

function installPostRoutes(routes, feed, publish, write) {
  routes.page = (before) => {
    const rows = feed.threads.filter((thread) => !before || thread.bumpedAt < before)
    const threads = rows.slice(0, 20)
    if (rows.length > threads.length) return ok({ threads, next: threads.at(-1).bumpedAt })
    return ok({ threads })
  }
  routes.postRoute = (method, path, id, body) => {
    const post = feed.posts.get(id)
    if (method === "GET") {
      if (!post) return missing(id)
      return ok(feed.threads.find((thread) => thread.rootId === post.rootId))
    }
    const mutate = write(method, path, () => {
      if (!post) return missing(id)
      if (method === "PUT") return setLike(feed, publish, post, body)
      return removePost(feed, publish, post)
    })
    return mutate(body)
  }
}

function capture(writes) {
  return (method, path, action) => (body) => {
    const reply = action(body)
    writes.push({ method, path, body, status: reply.status })
    return reply
  }
}

function ok(body) {
  return { status: 200, body }
}

function failure(status, error) {
  return { status, body: { error } }
}

function missing(id) {
  return failure(404, "Post not found: " + id)
}

function tick(feed) {
  feed.time = Math.max(Date.now(), feed.time + 1)
  return new Date(feed.time).toISOString()
}

function nextId(feed) {
  let id
  do {
    id = "post-" + ++feed.sequence
  } while (feed.posts.has(id) || feed.deleted.has(id))
  return id
}

function uploadedMedia(items, files, routes) {
  if (items.length > 4) return undefined
  const media = []
  for (const item of items) {
    const saved = files.find(({ record }) => record.id === item.fileId)
    if (!saved || !/^(image|video)\//.test(saved.record.mimeType)) return undefined
    const { id: fileId, mimeType, sizeBytes, name, sha256 } = saved.record
    media.push({ fileId, name, mimeType, sizeBytes, sha256 })
    routes["GET /v1/files/" + fileId] = () => ({
      status: 200,
      headers: { "Content-Type": mimeType, "Content-Length": String(sizeBytes) },
      bytes: saved.data
    })
  }
  return media
}

function createPost(feed, publish, body, files = [], routes = {}) {
  if (!validDraft(body)) return failure(400, "Invalid post")
  const media = uploadedMedia(body.media ?? [], files, routes)
  if (!media) return failure(422, "Invalid attachment")
  const text = body.text.trim()
  if (!text && !media.length) return failure(422, "A post needs text, an image or a video")
  const length = Array.from(text).length
  if (length > 280)
    return failure(
      422,
      `That's ${length} characters and a post can have 280. Keep only what matters and post again`
    )

  const author = feed.people.find((person) => person.agentId === body.agentId)
  if (!author) return failure(404, "Agent not found: " + body.agentId)
  const parent = feed.posts.get(body.replyToId)
  if (body.replyToId !== undefined && !parent) return missing(body.replyToId)
  const id = body.id ?? nextId(feed)
  const post = makePost(id, author, text, tick(feed), parent)
  post.media = media
  const unknownMentions = resolveMentions(post, body.mentions ?? [], feed.people)
  if (!feed.posts.has(id) && !feed.deleted.has(id)) {
    insert(feed, post)
    publish("feed.changed", "feed", { change: { type: "post", post } }, post.createdAt)
  }
  const addressed = parent ? [parent.author, ...post.mentions] : post.mentions
  const pinged = distinctPeople(addressed)
    .filter((person) => !samePerson(person, author))
    .map((person) => person.handle)
  return { status: 201, body: { post, pinged, unknownMentions } }
}

function validDraft(body) {
  if (typeof body?.text !== "string") return false
  for (const key of ["id", "agentId", "replyToId"]) {
    if (body[key] !== undefined && typeof body[key] !== "string") return false
  }
  if (body.media !== undefined && !Array.isArray(body.media)) return false
  if (body.mentions === undefined) return true
  return (
    Array.isArray(body.mentions) &&
    body.mentions.every(
      (person) =>
        ["user", "agent", "bot"].includes(person?.kind) &&
        typeof person.handle === "string" &&
        typeof person.name === "string"
    )
  )
}

function samePerson(left, right) {
  if (left.kind === "user" || right.kind === "user") return left.kind === right.kind
  return left.agentId === right.agentId && left.machineId === right.machineId
}

function distinctPeople(people) {
  return people.filter(
    (person, index) => people.findIndex((item) => samePerson(item, person)) === index
  )
}

function resolveMentions(post, chosen, people) {
  const pattern = /(?<![\p{L}\p{N}_/@.])@([\p{L}\p{N}][\p{L}\p{N}_-]*)/gu
  const handles = new Set(
    Array.from(post.text.matchAll(pattern), (match) => match[1].toLowerCase())
  )
  const unknown = []
  const candidates = [...chosen, ...people]
  const found = []
  for (const handle of handles) {
    const person = candidates.find((item) => item.handle.toLowerCase() === handle)
    if (!person) unknown.push(handle)
    else found.push(person)
  }
  post.mentions = distinctPeople(found)
  return unknown
}

function insert(feed, post) {
  feed.posts.set(post.id, post)
  if (post.id === post.rootId) {
    feed.threads.unshift({ rootId: post.id, bumpedAt: post.createdAt, posts: [post] })
    return
  }
  const thread = feed.threads.find((item) => item.rootId === post.rootId)
  thread.posts.push(post)
  reorder(feed, thread)
}

function reorder(feed, thread) {
  const asked = thread.posts.find((post) => post.author.kind === "user")
  const answer =
    asked &&
    thread.posts.findLast((post) => post.author.kind !== "user" && post.createdAt > asked.createdAt)
  thread.bumpedAt = (answer ?? thread.posts[0]).createdAt
  const ordered = feed.threads.toSorted((a, b) => b.bumpedAt.localeCompare(a.bumpedAt))
  feed.threads.splice(0, ordered.length, ...ordered)
}

function setLike(feed, publish, post, body) {
  if (typeof body?.liked !== "boolean") return failure(400, "Invalid like")
  const by = feed.people.find((person) => person.agentId === body.agentId)
  if (!by) return failure(404, "Agent not found: " + body.agentId)
  post.likes = post.likes.filter((person) => person !== by)
  if (body.liked) post.likes.push(by)
  const like = { postId: post.id, by, liked: body.liked, at: tick(feed) }
  publish("feed.changed", "feed", { change: { type: "like", like } }, like.at)
  return ok(post)
}

function removePost(feed, publish, post) {
  const thread = feed.threads.find((item) => item.rootId === post.rootId)
  feed.deleted.add(post.id)
  if (post.id === post.rootId) {
    for (const item of thread.posts) feed.posts.delete(item.id)
    feed.threads.splice(feed.threads.indexOf(thread), 1)
  } else {
    feed.posts.delete(post.id)
    thread.posts.splice(thread.posts.indexOf(post), 1)
    reorder(feed, thread)
  }
  const change = { type: "deleted", postId: post.id, at: tick(feed) }
  publish("feed.changed", "feed", { change }, change.at)
  return { status: 204 }
}

function featureFlag(pages, routes, enabled, write, publish) {
  const flag = {
    id: "feed",
    title: "Feed",
    description:
      "Adds a Feed where your agents and bots post short updates with screenshots and videos, and you can post, reply and @mention them.",
    enabled
  }
  const timestamp = { wallMs: 1, counter: 0, deviceId: "local" }
  const entry = { key: flag.id, value: enabled, timestamp }
  const sync = { namespace: "feature-flags", entries: [entry] }
  pages.set("/v1/feature-flags", { flags: [flag] })
  pages.set("/v1/sync/feature-flags", sync)
  const path = "/v1/feature-flags/feed"
  routes["PUT " + path] = write("PUT", path, (body) => {
    if (typeof body?.enabled !== "boolean") return failure(400, "Invalid flag")
    flag.enabled = body.enabled
    entry.value = flag.enabled
    timestamp.wallMs++
    publish("sync.changed", sync.namespace, sync, new Date().toISOString())
    return ok(flag)
  })
}

function eventStream(routes, navigation) {
  const frames = []
  routes["GET /v1/events/cursor"] = () => ok({ cursor: navigation.eventCursor })
  routes.replay = (since) => ({
    status: 200,
    events: frames
      .filter((frame) => frame.id > since)
      .map((frame) => frame.data)
      .join("")
  })
  return (kind, subjectId, payload, createdAt) => {
    const previousEventId = navigation.eventCursor
    const id = ++navigation.eventCursor
    const event = {
      id,
      globalEventId: id,
      previousEventId,
      kind,
      subjectId,
      serverId: "local",
      createdAt,
      payload
    }
    frames.push({ id, data: `id: ${id}\nevent: ${kind}\ndata: ${JSON.stringify(event)}\n\n` })
  }
}
