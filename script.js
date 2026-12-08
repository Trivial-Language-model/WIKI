"use strict"

const form = document.querySelector("#load-form")
const urlInput = document.querySelector("#article-url")
const status = document.querySelector("#status")
const list = document.querySelector("#answers")
const empty = document.querySelector("#empty")
const total = document.querySelector("#total")
const revealed = document.querySelector("#revealed")
const original = document.querySelector("#original")
const revealAll = document.querySelector("#reveal-all")
const hideAll = document.querySelector("#hide-all")
const shuffle = document.querySelector("#shuffle")
const pixivImport = document.querySelector("#pixiv-import")
const pixivFile = document.querySelector("#pixiv-file")

const messages = {
  invalid: "Wikipediaまたはピクシブ百科事典の記事URLを入力してください。",
  foreign: "Wikipediaとピクシブ百科事典の記事URLに対応しています。",
  missing: "指定された記事が存在しません。",
  network: "記事を取得できませんでした。通信状況を確認して、もう一度お試しください。",
  empty: "記事の概要に抽出対象の内部リンクがありません。",
  pixivEmpty: "記事本文に抽出対象の内部リンクがありません。",
  pixivLoad: "ピクシブ百科事典から直接取得できませんでした。保存した記事のHTMLを選んでください。",
  pixivFile: "記事本文を読み取れませんでした。ピクシブ百科事典の記事をHTML形式で保存してください。",
  pixivMismatch: "入力したURLと保存した記事のURLが一致しません。"
}

const wikipediaHost = /^(?:[a-z0-9-]+\.)*wikipedia\.org$/i
const pixivHosts = new Set(["dic.pixiv.net", "en-dic.pixiv.net"])
const excluded = [
  "table", "figure", "img", ".thumb", ".gallery", ".mw-file-description",
  "aside", "[hidden]", '[aria-hidden="true"]', ".noprint", ".nomobile",
  ".hatnote", ".dablink", ".rellink", ".disambig", ".shortdescription",
  ".ambox", ".metadata", ".infobox", ".navbox", ".sidebar", ".toc",
  ".mw-editsection", ".reference", ".references", ".reflist", ".mw-ref",
  ".citation", "cite", '[typeof~="mw:Extension/ref"]',
  '[typeof~="mw:Extension/references"]'
].join(", ")

let answers = []
let pending
let pixivArticle

function decode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    throw new Error("invalid")
  }
}

function articleTitle(url) {
  if (url.pathname.startsWith("/wiki/")) return decode(url.pathname.slice(6))
  if (["/w/index.php", "/wiki", "/index.php"].includes(url.pathname)) {
    return url.searchParams.get("title") || ""
  }
  return ""
}

function articleRequest(input) {
  let url
  try {
    url = new URL(input.trim())
  } catch {
    throw new Error("invalid")
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) {
    throw new Error("invalid")
  }
  if (pixivHosts.has(url.hostname)) {
    if (!pixivTitle(url)) throw new Error("invalid")
    url.protocol = "https:"
    return { url, source: "pixiv" }
  }
  if (!wikipediaHost.test(url.hostname)) throw new Error("foreign")

  const title = articleTitle(url).trim()
  const revision = url.searchParams.get("oldid")
  const pageId = url.searchParams.get("curid")
  const knownPath = /^\/(?:wiki(?:\/|$)|(?:w\/)?index\.php$)/.test(url.pathname)
  if (!knownPath) throw new Error("invalid")

  let page
  if (revision && revision !== "0") {
    if (!/^\d+$/.test(revision)) throw new Error("invalid")
    page = { oldid: revision }
  } else if (pageId) {
    if (!/^[1-9]\d*$/.test(pageId)) throw new Error("invalid")
    page = { pageid: pageId, redirects: "1" }
  } else {
    if (!title) throw new Error("invalid")
    page = { page: title, redirects: "1" }
  }

  let host = url.hostname.replace(/\.m\.wikipedia\.org$/, ".wikipedia.org")
  if (["wikipedia.org", "www.wikipedia.org", "m.wikipedia.org"].includes(host)) {
    host = "en.wikipedia.org"
  }
  return { url, origin: `https://${host}`, page }
}

function pixivTitle(url) {
  if (!["https:", "http:"].includes(url.protocol) || !pixivHosts.has(url.host)) return ""
  const path = url.pathname.match(/^\/(?:en\/)?a\/(.+)$/)
  return path ? decode(path[1]).trim() : ""
}

function extractPixivLinks(html, sourceUrl, fromFile = false) {
  // Template contents stay inert. Only the extracted text reaches the quiz.
  const template = document.createElement("template")
  template.innerHTML = html
  const content = template.content
  const canonical = content.querySelector('link[rel="canonical"]')?.getAttribute("href")
    || content.querySelector('meta[property="og:url"]')?.getAttribute("content")
  if (fromFile && canonical && pixivTitle(new URL(canonical, sourceUrl)) !== pixivTitle(sourceUrl)) {
    throw new Error("pixivMismatch")
  }

  const body = content.querySelector("#article-body, #articleBody, .article-body")
    || content.querySelector("main article, article")
  if (!body) throw new Error("pixivFile")

  const links = []
  for (const anchor of body.querySelectorAll("a[href]")) {
    if (anchor.closest('nav, aside, [hidden], [aria-hidden="true"], .article-navigator')) continue
    const href = anchor.getAttribute("href").trim()
    if (!href || href.startsWith("#")) continue
    try {
      if (!pixivTitle(new URL(href, sourceUrl))) continue
    } catch {
      continue
    }
    const label = anchor.textContent.replace(/[\t\n\r\f ]+/g, " ").trim()
    if (label) links.push({ label })
  }
  return links
}

async function loadPixiv(url, signal) {
  const response = await fetch(url, { signal, credentials: "omit" })
  if (response.status === 404 || response.status === 410) throw new Error("missing")
  if (!response.ok) throw new Error("pixivLoad")
  return extractPixivLinks(await response.text(), response.url || url)
}

async function api(origin, params, signal) {
  const endpoint = new URL("/w/api.php", origin)
  endpoint.search = new URLSearchParams({ format: "json", formatversion: "2", origin: "*", ...params })
  const response = await fetch(endpoint, { signal, credentials: "omit" })
  if (!response.ok) throw new Error("network")
  const data = await response.json()

  if (data.error) {
    const code = data.error.code
    if (["missingtitle", "nosuchpageid", "nosuchrevid", "invalidrevid", "badrevids"].includes(code)) {
      throw new Error("missing")
    }
    if (code === "invalidtitle") throw new Error("invalid")
    throw new Error("network")
  }
  return data
}

function titleKey(title) {
  return title.replace(/[_\s]+/gu, " ").trim().normalize("NFC")
}

function extractLinks(html, articleLinks, origin) {
  // Keep Wikipedia markup detached and render only the extracted plain text.
  const template = document.createElement("template")
  template.innerHTML = html
  const content = template.content
  const articleTitles = new Set(articleLinks.filter(link => link.ns === 0 && link.exists).map(link => titleKey(link.title)))

  for (const element of content.querySelectorAll(excluded)) element.remove()

  const links = []
  const seen = new Set()
  for (const element of content.querySelectorAll("h1, h2, h3, h4, h5, h6, a[href]")) {
    if (element.tagName !== "A") break
    if (element.matches(".external, .extiw, .new, [role='button']")) continue

    const href = element.getAttribute("href")
    if (!href || href.startsWith("#")) continue

    const target = new URL(href, origin)
    if (target.origin !== origin) continue
    const key = titleKey(articleTitle(target))
    const label = element.textContent.replace(/[\t\n\r\f ]+/g, " ").trim()
    if (!articleTitles.has(key) || !label || seen.has(key)) continue
    links.push({ key, label })
    seen.add(key)
  }
  return links
}

async function uniqueArticles(links, origin, signal) {
  if (links.length < 2) return links
  const seen = new Set()
  const unique = []

  // Anonymous title queries accept up to 50 titles. Resolve aliases before deduplicating.
  for (let start = 0; start < links.length; start += 50) {
    const batch = links.slice(start, start + 50)
    const { query } = await api(origin, {
      action: "query", redirects: "1", titles: batch.map(link => link.key).join("|")
    }, signal)
    const aliases = new Map([...(query.normalized ?? []), ...(query.redirects ?? [])]
      .map(({ from, to }) => [titleKey(from), titleKey(to)]))
    const pages = new Map(query.pages.map(page => [titleKey(page.title), page]))

    for (const link of batch) {
      let key = link.key
      const visited = new Set()
      while (aliases.has(key) && !visited.has(key)) {
        visited.add(key)
        key = aliases.get(key)
      }
      const page = pages.get(key)
      if (page?.missing || page?.invalid || (page && page.ns !== 0)) continue
      const identity = page?.pageid ?? key
      if (!seen.has(identity)) {
        seen.add(identity)
        unique.push(link)
      }
    }
  }
  return unique
}

function updateCounts() {
  total.textContent = answers.length
  revealed.textContent = answers.filter(answer => answer.open).length
}

function setOpen(answer, open) {
  answer.open = open
  answer.button.setAttribute("aria-pressed", String(open))
  answer.button.setAttribute("aria-label", open ? answer.label : `リンク ${answers.indexOf(answer) + 1} を開示`)
}

function render() {
  const items = answers.map(answer => {
    const item = document.createElement("li")
    const button = document.createElement("button")
    const label = document.createElement("span")
    button.className = "answer"
    button.type = "button"
    button.dir = "auto"
    label.textContent = answer.label
    label.setAttribute("aria-hidden", "true")
    button.append(label)
    item.append(button)
    answer.button = button
    setOpen(answer, answer.open)
    button.addEventListener("click", () => {
      setOpen(answer, !answer.open)
      updateCounts()
    })
    return item
  })

  list.replaceChildren(...items)
  empty.hidden = Boolean(answers.length) || !status.hidden
  for (const button of [revealAll, hideAll, shuffle]) button.disabled = !answers.length
  shuffle.disabled = answers.length < 2
  updateCounts()
}

function showStatus(message, error = false) {
  status.textContent = message
  status.hidden = !message
  status.toggleAttribute("data-error", error)
}

function showQuiz(url, links, emptyMessage) {
  original.href = url.href
  original.hidden = false
  answers = links.map(({ label }) => ({ label, open: false }))
  showStatus(answers.length ? "" : emptyMessage, !answers.length)
  render()
}

form.addEventListener("submit", async event => {
  event.preventDefault()
  pending?.abort()
  const controller = new AbortController()
  pending = controller
  const timeout = setTimeout(() => controller.abort(), 20000)
  const { signal } = controller
  answers = []
  pixivArticle = undefined
  pixivImport.hidden = true
  pixivFile.value = ""
  original.hidden = true
  original.removeAttribute("href")
  showStatus("記事を読み込んでいます…")
  render()

  try {
    const { url, origin, page, source } = articleRequest(urlInput.value)
    if (source === "pixiv") {
      pixivArticle = url
      const links = await loadPixiv(url, signal)
      if (pending === controller) showQuiz(url, links, messages.pixivEmpty)
      return
    }
    const { parse } = await api(origin, {
      ...page, action: "parse", section: "0", prop: "text|links", disableeditsection: "1"
    }, signal)
    const links = extractLinks(parse.text, parse.links, origin)
    const unique = await uniqueArticles(links, origin, signal)
    if (pending !== controller) return

    showQuiz(url, unique, messages.empty)
  } catch (error) {
    if (pending !== controller) return
    if (pixivArticle && error.message !== "missing") {
      pixivImport.hidden = false
      showQuiz(pixivArticle, [], messages.pixivLoad)
      return
    }
    showStatus(messages[error.message] || messages.network, true)
    render()
  } finally {
    clearTimeout(timeout)
  }
})

pixivFile.addEventListener("change", async () => {
  const file = pixivFile.files[0]
  const url = pixivArticle
  if (!file || !url) return

  try {
    const links = extractPixivLinks(await file.text(), url, true)
    if (pixivArticle !== url || pixivFile.files[0] !== file) return
    pixivImport.hidden = true
    showQuiz(url, links, messages.pixivEmpty)
  } catch (error) {
    if (pixivArticle !== url || pixivFile.files[0] !== file) return
    pixivFile.value = ""
    showStatus(messages[error.message] || messages.pixivFile, true)
  }
})

revealAll.addEventListener("click", () => {
  answers.forEach(answer => setOpen(answer, true))
  updateCounts()
})

hideAll.addEventListener("click", () => {
  answers.forEach(answer => setOpen(answer, false))
  updateCounts()
})

shuffle.addEventListener("click", () => {
  const firstOrder = answers.slice()
  for (let index = answers.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1))
    const answer = answers[index]
    answers[index] = answers[other]
    answers[other] = answer
  }
  if (answers.every((answer, index) => answer === firstOrder[index])) {
    answers.push(answers.shift())
  }
  render()
})
