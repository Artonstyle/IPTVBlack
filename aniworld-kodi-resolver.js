const http = require("http");
const { URL } = require("url");

const PORT = Number(process.env.PORT || 10000);
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  res.end(body);
}

function normalizeUrl(url) {
  const u = String(url || "").trim();
  if (!u) return "";
  if (/^\/\//.test(u)) return "https:" + u;
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith("/")) return "https://aniworld.to" + u;
  return u;
}

function isAniworldProtectedResponse(status, html) {
  return status === 403 || status === 503 ||
    /<title[^>]*>[^<]*(?:DDoS-Guard|Just a moment|Checking your browser)/i.test(html);
}

async function fetchAniworldViaFlareSolverr(targetUrl) {
  const endpoint = String(process.env.FLARESOLVERR_URL || "").trim().replace(/\/+$/, "");
  if (!endpoint) throw new Error("AniWorld blockiert den Abruf. FLARESOLVERR_URL ist im Anime-Dienst nicht gesetzt.");
  const result = await fetch(endpoint + "/v1", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(65000),
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({cmd: "request.get", url: targetUrl, maxTimeout: 60000})
  });
  if (!result.ok) throw new Error("FlareSolverr HTTP " + result.status);
  const data = await result.json();
  const solution = data && data.solution;
  if (data.status !== "ok" || !solution || typeof solution.response !== "string") {
    throw new Error("FlareSolverr konnte die AniWorld-Seite nicht laden.");
  }
  const status = Number(solution.status);
  const landed = new URL(solution.url || targetUrl);
  if (landed.protocol !== "https:" || landed.hostname !== "aniworld.to" || landed.port || landed.username || landed.password) {
    throw new Error("FlareSolverr lieferte eine unerwartete Zieladresse.");
  }
  if (!Number.isFinite(status) || status < 200 || status >= 300 || isAniworldProtectedResponse(status, solution.response)) {
    throw new Error("AniWorld bleibt auch ueber FlareSolverr blockiert (HTTP " + status + ").");
  }
  return {
    response: {ok: true, status, url: landed.href, headers: new Headers(solution.headers || {})},
    text: solution.response
  };
}
async function fetchText(url, opts = {}) {
  try {
    const response = await fetch(url, {
      redirect: opts.redirect || "follow",
      signal: AbortSignal.timeout(20000),
      headers: {
        "user-agent": UA,
        "accept-language": "de-DE,de;q=0.9,en;q=0.8",
        referer: opts.referer || "https://aniworld.to/"
      }
    });
    const text = await response.text();
    const target = new URL(url);
    if (target.protocol === "https:" && target.hostname === "aniworld.to" && isAniworldProtectedResponse(response.status, text)) {
      return await fetchAniworldViaFlareSolverr(url);
    }
    if (response.status >= 400) {
      const title = stripTags((text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
      throw new Error("Upstream HTTP " + response.status + " at " + response.url + (title ? " (" + title.slice(0, 160) + ")" : ""));
    }
    return { response, text };
  } catch (error) {
    const err = new Error(
      `fetch failed for ${url}: ${String(error && error.message ? error.message : error)}`
    );
    err.cause = error;
    throw err;
  }
}

function parseAniworldCatalogFromHtml(html, pageUrl) {
  var rows=[], seen={};
  function clean(value) {
    return String(value||"").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,"").replace(/<[^>]*>/g," ")
      .replace(/&#x([0-9a-f]+);/gi,function(_,n){return String.fromCharCode(parseInt(n,16));}).replace(/&#(\d+);/g,function(_,n){return String.fromCharCode(Number(n));})
      .replace(/&amp;/g,"&").replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&nbsp;/g," ").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/\s+/g," ").trim();
  }
  function absolute(value) {
    var url=clean(value);
    if(url.indexOf("//")===0)return "https:"+url;
    if(url.charAt(0)==="/")return "https://aniworld.to"+url;
    return url;
  }
  function attr(text, name) {
    var re=new RegExp("(?:^|\\s)"+name+"\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))","i");
    var m=String(text||"").match(re);
    return m?(m[1]!==undefined?m[1]:m[2]!==undefined?m[2]:m[3]):"";
  }
  function imageSource(attrs) {
    var set=attr(attrs,"data-srcset")||attr(attrs,"srcset");
    var candidates=[attr(attrs,"data-src"),attr(attrs,"data-lazy-src"),attr(attrs,"src"),set.split(",")[0].trim().split(/\s+/)[0]];
    for(var i=0;i<candidates.length;i++){
      var url=absolute(candidates[i]);
      if(/^https?:\/\/[^/@\s]+(?:\/|$)/i.test(url)&&!/\/(?:german|english|japanese)(?:-[a-z]+)?\.svg(?:\?|$)/i.test(url))return url;
    }
    return "";
  }
  var re=/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, match;
  while((match=re.exec(String(html||"")))){
    var attrs=match[1], inner=match[2];
    var url=absolute(attr(attrs,"href")).replace(/[?#].*$/,"").replace(/\/+$/,"").replace(/^https?:\/\/(?:www\.)?aniworld\.to\//i,"https://aniworld.to/");
    var route=url.match(/^https:\/\/aniworld\.to\/anime\/(?:stream\/)?([^/]+)$/i);
    if(!route||/^(?:stream|suche|search|genres?|beliebt|popular)$/i.test(route[1]))continue;
    var imageAttrs=(inner.match(/<img\b([^>]*)>/i)||[])[1]||"";
    var title=clean(attr(attrs,"data-title")||attr(attrs,"title")||attr(imageAttrs,"alt")||inner).replace(/\s*alle folgen ansehen\s*$/i,"").trim();
    if(!title)continue;
    var poster=imageSource(imageAttrs),genre=clean(attr(attrs,"data-genre")||attr(attrs,"data-genres"));
    var key=url.replace("/anime/stream/","/anime/").toLowerCase();
    if(Object.prototype.hasOwnProperty.call(seen,key)){
      var previous=rows[seen[key]];
      if(poster&&!previous[2])previous[2]=poster;
      if(genre&&!previous[3])previous[3]=genre;
      if(url.indexOf("/anime/stream/")<0)previous[1]=url;
    }else{seen[key]=rows.length;rows.push([title,url,poster,genre]);}
  }
  return rows;
}

function escapeRegex(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeGenreName(value) {
  return stripTags(value)
    .replace(/\s+/g, " ")
    .trim();
}

function parseGenreDirectory(html) {
  const out = [];
  const seen = new Set();
  const source = String(html || "");
  const re = /<a[^>]+href="([^"]*\/genre\/([^"\/?#]+)\/?)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = re.exec(source))) {
    const href = normalizeUrl(match[1] || "");
    const slug = String(match[2] || "").trim().toLowerCase();
    const label = normalizeGenreName(match[3] || "");
    if (!href || !slug || !label) continue;
    if (slug === "neu" || slug === "beliebt" || slug === "alle") continue;
    if (seen.has(slug)) continue;
    seen.add(slug);
    out.push({ slug, label, url: `https://aniworld.to/genre/${slug}` });
  }
  return out;
}

function parseGenrePageCount(html, slug) {
  const source = String(html || "");
  const re = new RegExp(`/genre/${escapeRegex(slug)}(?:/(\\d+))?(?=["'#?\\/])`, "gi");
  let max = 1;
  let match;
  while ((match = re.exec(source))) {
    const n = Number(match[1] || 1);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

function parseAnimeEntriesFromHtml(html) {
  return parseAniworldCatalogFromHtml(html).map(function(row) {
    return {title:row[0],href:row[1],poster:row[2]};
  });
}

let genreCatalogCache = null;
let genreCatalogPromise = null;

async function fetchAnimeCatalog() {
  if (genreCatalogCache && Date.now() - genreCatalogCache.cachedAt < 10 * 60 * 1000) return genreCatalogCache;
  if (genreCatalogPromise) return genreCatalogPromise;
  genreCatalogPromise = (async () => {
    const sourceUrl = "https://aniworld.to/animes";
    const {text: html, response} = await fetchText(sourceUrl, {referer: "https://aniworld.to/"});
    const items = parseAniworldCatalogFromHtml(html, response.url || sourceUrl)
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]), "de"));
    const genreCounts = {};
    for (const item of items) {
      for (const genre of String(item[3] || "").split(",").map(value => value.trim()).filter(Boolean)) {
        genreCounts[genre] = (genreCounts[genre] || 0) + 1;
      }
    }
    const result = {
      ok: items.length > 0,
      sourceUrl,
      count: items.length,
      genreCount: Object.keys(genreCounts).length,
      genreCounts,
      items,
      diagnostics: {
        upstreamStatus: response.status,
        finalUrl: response.url || sourceUrl,
        contentType: response.headers.get("content-type") || "",
        htmlBytes: Buffer.byteLength(html, "utf8"),
        pageTitle: stripTags((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "").slice(0,160),
        animeLinkCount: items.length
      },
      error: items.length ? "" : "Keine Serienlinks im aktuellen AniWorld-Verzeichnis erkannt. Die Quelle hat möglicherweise ihre Seitenstruktur erneut geändert.",
      cachedAt: Date.now()
    };
    if (result.ok) genreCatalogCache = result;
    return result;
  })().finally(() => { genreCatalogPromise = null; });
  return genreCatalogPromise;
}

function decodeBasicEntities(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function stripTags(value) {
  return decodeBasicEntities(String(value || "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function parseAniworldHosterEntries(html){
  var source=String(html||""),out=[],seen={};
  function attr(text,name){
    var m=String(text||"").match(new RegExp("(?:^|\\s)"+name+"\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))","i"));
    return m?(m[1]!==undefined?m[1]:m[2]!==undefined?m[2]:m[3]):"";
  }
  function clean(text){return String(text||"").replace(/<[^>]*>/g," ").replace(/&amp;/g,"&").replace(/&quot;/g,'"').replace(/&#x([0-9a-f]+);/gi,function(_,n){return String.fromCharCode(parseInt(n,16));}).replace(/&#([0-9]+);/g,function(_,n){return String.fromCharCode(Number(n));}).replace(/\s+/g," ").trim();}
  function add(attrs,body){
    var target=attr(attrs,"data-play-url")||attr(attrs,"data-link-target")||attr(attrs,"data-hoster-link")||attr(attrs,"href");
    if(!target)return;
    target=clean(target);
    if(!/^https?:\/\//i.test(target)&&target.charAt(0)!=="/")return;
    if(/^\/\//.test(target))target="https:"+target;else if(target.charAt(0)==="/")target="https://aniworld.to"+target;
    if(!/^https?:\/\/[^/@\s]+(?:\/|$)/i.test(target))return;
    var heading=(body.match(/<h[234]\b[^>]*>([\s\S]*?)<\/h[234]>/i)||[])[1];
    var image=(body.match(/<img\b([^>]*)>/i)||[])[1]||"";
    var name=clean(attr(attrs,"data-provider-name")||attr(attrs,"data-hoster-name")||heading||attr(image,"alt")||attr(attrs,"title")||body);
    if(!name)return;
    // A real target is required; labels alone never create a provider.
    var lang=attr(attrs,"data-language-id")||attr(attrs,"data-lang-key")||attr(attrs,"data-language-key")||attr(attrs,"data-language")||"";
    var id=attr(attrs,"id"),idMatch=id.match(/^episodeLink(.+)$/);
    if(/https:\/\/aniworld\.to\/dl\/2010/.test(target)&&idMatch)target=target.replace("/dl/2010","/redirect/"+idMatch[1]);
    var key=target+"|"+name+"|"+lang;if(seen[key])return;seen[key]=1;
    out.push({name:name,languageKey:String(lang),url:target});
  }
  var re=/<([a-z][\w-]*)\b([^>]*(?:data-play-url|data-link-target|data-hoster-link)\s*=[^>]*)>([\s\S]*?)<\/\1>/gi,match;
  while((match=re.exec(source)))add(match[2],match[3]);
  var anchor=/<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  while((match=anchor.exec(source))){
    if(/^(?:https:\/\/aniworld\.to)?\/(?:redirect\/[^/?#]+|r\?[^#]+)/i.test(attr(match[1],"href")))add(match[1],match[2]);
  }
  return out;
}
function parseAniworldHostersFromHtml(html){
  return parseAniworldHosterEntries(html);
}

async function resolveAniworldRedirect(url) {
  const requestUrl = normalizeUrl(url);
  const { response, text } = await fetchText(requestUrl, {
    redirect: "manual",
    referer: "https://aniworld.to/"
  });
  const location = response.headers.get("location");
  if (location) return normalizeUrl(location);
  if (/^https:\/\/aniworld\.to\/r(?:\?|$)/i.test(requestUrl)) {
    throw new Error("AniWorld hat die Anbieter-Weiterleitung nicht freigegeben. Möglicherweise ist eine Bestätigung auf der Quellseite erforderlich.");
  }
  const metaMatch = text.match(/(?:href|url)=["']?(https?:\/\/[^"'\s>]+)/i);
  return metaMatch ? normalizeUrl(metaMatch[1]) : "";
}

function pickBestUrl(urls) {
  const items = (urls || [])
    .map((u) => String(u || "").replace(/\\\//g, "/").trim())
    .filter(Boolean);
  if (!items.length) return "";
  items.sort((a, b) => scoreUrl(b) - scoreUrl(a));
  return items[0];
}

function scoreUrl(url) {
  const m = String(url).match(/(\d{3,4})p?/i);
  return m ? Number(m[1]) : 360;
}

async function resolveVoe(url) {
  const { text } = await fetchText(url, { referer: url });

  let m = text.match(/"src"\s*:\s*"(https?:[^"]+\.(?:mp4|m3u8)[^"]*)"/i);
  if (m) return m[1].replace(/\\\//g, "/");

  m = text.match(/json">\["([^"]+)"]<\/script>\s*<script\s*src="([^"]+)/i);
  if (m) {
    const scriptUrl = new URL(m[2], url).toString();
    const { text: helperJs } = await fetchText(scriptUrl, { referer: url });
    const repl = helperJs.match(/(\[(?:'\W{2}'[,\]]){1,9})/);
    if (repl) {
      const decoded = voeDecode(m[1], repl[1]);
      const sources = [];
      ["file", "source", "direct_access_url"].forEach((key) => {
        if (decoded[key]) sources.push(decoded[key]);
      });
      const best = pickBestUrl(sources);
      if (best) return best;
    }
  }

  const mediaMatches = text.match(/https?:\/\/[^\s"'<>\\]+\.(?:m3u8|mp4)[^\s"'<>\\]*/gi) || [];
  return pickBestUrl(mediaMatches);
}

function voeDecode(cipherText, lutText) {
  const lut = lutText
    .slice(2, -2)
    .split("','")
    .map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  let text = "";
  for (const ch of cipherText) {
    let code = ch.charCodeAt(0);
    if (code > 64 && code < 91) code = ((code - 52) % 26) + 65;
    else if (code > 96 && code < 123) code = ((code - 84) % 26) + 97;
    text += String.fromCharCode(code);
  }
  for (const item of lut) {
    text = text.replace(new RegExp(item, "g"), "");
  }
  const step1 = Buffer.from(text, "base64").toString("utf8");
  const step2 = step1
    .split("")
    .map((ch) => String.fromCharCode(ch.charCodeAt(0) - 3))
    .join("");
  const step3 = Buffer.from(step2.split("").reverse().join(""), "base64").toString("utf8");
  return JSON.parse(step3);
}

async function resolveDoodstream(url) {
  const initial = await fetchText(url, { referer: "https://aniworld.to/" });
  let finalUrl = initial.response.url || url;
  let html = initial.text;

  const iframeMatch = html.match(/<iframe\s*src="([^"]+)/i);
  if (iframeMatch) {
    finalUrl = new URL(iframeMatch[1], finalUrl).toString();
    const embedded = await fetchText(finalUrl, { referer: finalUrl });
    html = embedded.text;
  } else {
    const altUrl = finalUrl.replace("/d/", "/e/");
    const embedded = await fetchText(altUrl, { referer: finalUrl });
    html = embedded.text;
    finalUrl = altUrl;
  }

  const match = html.match(
    /dsplayer\.hotkeys[^']+'([^']+).+?function\s*makePlay.+?return[^?]+([^"]+)/is
  );
  if (!match) return await resolveGeneric(finalUrl, html);

  const token = match[2];
  const passUrl = new URL(match[1], finalUrl).toString();
  const { text: passResult } = await fetchText(passUrl, { referer: finalUrl });
  if (passResult.includes("cloudflarestorage.")) return passResult.trim();
  return doodDecode(passResult) + token + String(Date.now());
}

function doodDecode(data) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let suffix = "";
  for (let i = 0; i < 10; i++) {
    suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return String(data || "") + suffix;
}

async function resolveStreamtape(url) {
  const { text } = await fetchText(url, { referer: url });
  const direct = text.match(
    /(https?:\/\/[a-z0-9.-]*streamtape[a-z.]*\/get_video[^"'\s]+)/i
  );
  if (direct) return direct[1];
  return await resolveGeneric(url, text);
}

async function resolveFilemoon(url) {
  const first = await resolveGeneric(url);
  if (first) return first;
  const embedUrl = String(url || "").replace(/\/d\//i, "/e/");
  if (embedUrl && embedUrl !== url) {
    const second = await resolveGeneric(embedUrl);
    if (second) return second;
  }
  return "";
}

async function resolveGeneric(url, existingHtml = "") {
  const text = existingHtml || (await fetchText(url, { referer: url })).text;
  const matches = text.match(/https?:\/\/[^\s"'<>\\]+\.(?:mp4|m3u8)[^\s"'<>\\]*/gi) || [];
  const best = pickBestUrl(matches);
  if (best) return best;
  const iframe = text.match(/<iframe[^>]+src="(https?:\/\/[^"]+)"/i);
  if (iframe) {
    return await resolveGeneric(iframe[1]);
  }
  return "";
}

async function resolveHosterUrl(hosterUrl) {
  const url = normalizeUrl(hosterUrl);
  if (!url) return "";
  if (/voe\./i.test(url) || /voeun/i.test(url)) return await resolveVoe(url);
  if (/dood|playmogo|myvidplay/i.test(url)) return await resolveDoodstream(url);
  if (/filemoon|moon|bysezejataos/i.test(url)) return await resolveFilemoon(url);
  if (/streamtape|stape/i.test(url)) return await resolveStreamtape(url);
  return await resolveGeneric(url);
}

function languageLabel(languageKey) {
  const key = String(languageKey || "").trim();
  if (key === "1") return "Deutsch";
  if (key === "2") return "Japanisch + EN Untertitel";
  if (key === "3") return "Japanisch + DE Untertitel";
  if (key === "4") return "Englisch";
  return "Unbekannt";
}

async function getEpisodeHosters(episodeUrl) {
  const cleanEpisodeUrl = normalizeUrl(episodeUrl);
  if (!cleanEpisodeUrl) {
    return { ok: false, error: "episodeUrl missing", hosters: [] };
  }

  const { text: episodeHtml, response } = await fetchText(cleanEpisodeUrl, {
    referer: "https://aniworld.to/"
  });
  const finalPageUrl = response.url || cleanEpisodeUrl;
  const hosters = parseAniworldHostersFromHtml(episodeHtml).map((hoster, index) => ({
    index,
    name: hoster.name,
    languageKey: hoster.languageKey,
    languageLabel: languageLabel(hoster.languageKey),
    url: hoster.url,
    label: `${languageLabel(hoster.languageKey)} - ${hoster.name}`
  }));

  return {
    ok: hosters.length > 0,
    episodeUrl: finalPageUrl,
    count: hosters.length,
    hosters,
    error: hosters.length ? "" : "No hosters found"
  };
}

async function resolveSelectedHoster(episodeUrl, hosterUrl, hosterName) {
  const cleanEpisodeUrl = normalizeUrl(episodeUrl);
  let selectedUrl = normalizeUrl(hosterUrl);
  if (!cleanEpisodeUrl || !selectedUrl) {
    return { ok: false, error: "episodeUrl or hosterUrl missing" };
  }

  const redirectUrl = (selectedUrl.includes("/redirect/") || /^https:\/\/aniworld\.to\/r(?:\?|$)/i.test(selectedUrl))
    ? await resolveAniworldRedirect(selectedUrl)
    : selectedUrl;
  const playableUrl = await resolveHosterUrl(redirectUrl || selectedUrl);
  if (!playableUrl) {
    return {
      ok: false,
      error: "No playable stream found",
      episodeUrl: cleanEpisodeUrl,
      hoster: String(hosterName || ""),
      redirectUrl: redirectUrl || selectedUrl
    };
  }

  return {
    ok: true,
    episodeUrl: cleanEpisodeUrl,
    hoster: String(hosterName || ""),
    redirectUrl: redirectUrl || selectedUrl,
    playableUrl
  };
}

async function resolveEpisode(episodeUrl) {
  const cleanEpisodeUrl = normalizeUrl(episodeUrl);
  if (!cleanEpisodeUrl) {
    return { ok: false, error: "episodeUrl missing" };
  }

  const { text: episodeHtml, response } = await fetchText(cleanEpisodeUrl, {
    referer: "https://aniworld.to/"
  });

  const finalPageUrl = response.url || cleanEpisodeUrl;
  const hosters = parseAniworldHostersFromHtml(episodeHtml);
  if (!hosters.length) {
    return {
      ok: false,
      error: "No hosters found",
      episodeUrl: finalPageUrl
    };
  }

  for (const hoster of hosters) {
    try {
      const redirectUrl = (hoster.url.includes("/redirect/") || /^https:\/\/aniworld\.to\/r(?:\?|$)/i.test(hoster.url))
        ? await resolveAniworldRedirect(hoster.url)
        : hoster.url;
      const playableUrl = await resolveHosterUrl(redirectUrl || hoster.url);
      if (playableUrl) {
        return {
          ok: true,
          episodeUrl: finalPageUrl,
          hoster: hoster.name,
          redirectUrl: redirectUrl || hoster.url,
          playableUrl
        };
      }
    } catch (error) {
      hoster.error = String(error && error.message ? error.message : error);
    }
  }

  return {
    ok: false,
    error: "No playable stream found",
    episodeUrl: finalPageUrl,
    hosters
  };
}

function errorToObject(error) {
  if (!error) return { message: "unknown error" };
  const cause = error.cause || null;
  return {
    message: String(error.message || error),
    stack: error.stack || "",
    cause: cause
      ? {
          message: String(cause.message || cause),
          stack: cause.stack || "",
          code: cause.code || "",
          errno: cause.errno || "",
          syscall: cause.syscall || ""
        }
      : null
  };
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    });
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/health") {
    sendJson(res, 200, { ok: true, port: PORT });
    return;
  }

  // Only AniWorld pages are accepted; validate every redirect before fetching.
  if (url.pathname === "/page") {
    try {
      let target = new URL(url.searchParams.get("url") || "");
      for (let hop = 0; hop < 6; hop++) {
        if (target.protocol !== "https:" || target.hostname !== "aniworld.to" ||
            target.port || target.username || target.password) {
          sendJson(res, 400, { ok: false, error: "Only https://aniworld.to pages are allowed" });
          return;
        }
        const pageResult = await fetchText(target.href, {redirect: "manual"});
        const response = pageResult.response;
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get("location");
          if (!location) throw new Error("Redirect without location");
          if (response.body) await response.body.cancel();
          target = new URL(location, target);
          continue;
        }
        if (!response.ok) {
          if (response.body) await response.body.cancel();
          sendJson(res, 502, { ok: false, error: "AniWorld HTTP " + response.status });
          return;
        }
        const html = pageResult.text;
        res.writeHead(200, {
          "Content-Type": "text/plain; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        });
        res.end(html);
        return;
      }
      throw new Error("Too many redirects");
    } catch (error) {
      sendJson(res, 502, { ok: false, error: String(error.message || error) });
    }
    return;
  }
  if (url.pathname === "/resolve") {
    try {
      const result = await resolveEpisode(url.searchParams.get("episodeUrl"));
      sendJson(res, result.ok ? 200 : 502, result);
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: String(error && error.message ? error.message : error),
        details: errorToObject(error)
      });
    }
    return;
  }

  if (url.pathname === "/hosters") {
    try {
      const result = await getEpisodeHosters(url.searchParams.get("episodeUrl"));
      sendJson(res, result.ok ? 200 : 502, result);
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: String(error && error.message ? error.message : error),
        details: errorToObject(error)
      });
    }
    return;
  }

  if (url.pathname === "/resolveHoster") {
    try {
      const result = await resolveSelectedHoster(
        url.searchParams.get("episodeUrl"),
        url.searchParams.get("hosterUrl"),
        url.searchParams.get("hosterName")
      );
      sendJson(res, result.ok ? 200 : 502, result);
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: String(error && error.message ? error.message : error),
        details: errorToObject(error)
      });
    }
    return;
  }

  if (url.pathname === "/catalog") {
    try {
      const result = await fetchAnimeCatalog();
      sendJson(res, result.ok ? 200 : 502, result);
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: String(error && error.message ? error.message : error),
        details: errorToObject(error)
      });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: "Not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`AniWorld Kodi-style resolver listening on http://0.0.0.0:${PORT}`);
});
