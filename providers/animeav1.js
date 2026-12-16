var __async = (__this, __arguments, generator) => {
  return new Promise((resolve, reject) => {
    var fulfilled = (value) => {
      try {
        step(generator.next(value));
      } catch (e) {
        reject(e);
      }
    };
    var rejected = (value) => {
      try {
        step(generator.throw(value));
      } catch (e) {
        reject(e);
      }
    };
    var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
    step((generator = generator.apply(__this, __arguments)).next());
  });
};
const axios = require("axios");
const cheerio = require("cheerio-without-node-native");
const MAIN_URL = "https://animeav1.com";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
function getTitleFromTmdb(tmdbId, mediaType) {
  return __async(this, null, function* () {
    var _a;
    const tmdbType = mediaType === "movie" ? "movie" : "tv";
    const titles = [];
    for (const lang of ["en-US", "es-MX"]) {
      try {
        const { data: html } = yield axios.get(
          `https://www.themoviedb.org/${tmdbType}/${tmdbId}?language=${lang}`,
          { headers: { "User-Agent": USER_AGENT } }
        );
        const $ = cheerio.load(html);
        const ogTitle = (_a = $('meta[property="og:title"]').attr("content")) == null ? void 0 : _a.trim();
        if (ogTitle && !titles.includes(ogTitle)) {
          titles.push(ogTitle);
        }
      } catch (_) {
      }
    }
    return titles;
  });
}
function searchAnimeAV1(query) {
  return __async(this, null, function* () {
    try {
      const res = yield axios.post(
        `${MAIN_URL}/api/search`,
        new URLSearchParams({ query }).toString(),
        {
          headers: {
            "User-Agent": USER_AGENT,
            "Content-Type": "application/x-www-form-urlencoded",
            Referer: MAIN_URL
          }
        }
      );
      return Array.isArray(res.data) ? res.data : [];
    } catch (err) {
      console.error("[AnimeAV1] Error en b\xFAsqueda:", err.message);
      return [];
    }
  });
}
function normalize(str) {
  return str.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9\s]/g, "").trim();
}
function pickBestMatch(results, targetTitles, season) {
  if (!results.length) return null;
  const queries = targetTitles.map(
    (t) => season && season > 1 ? normalize(`${t} ${season}`) : normalize(t)
  );
  const baseQueries = targetTitles.map(normalize);
  for (const q of [...queries, ...baseQueries]) {
    const exact = results.find((r) => normalize(r.title) === q);
    if (exact) return exact;
  }
  for (const q of [...queries, ...baseQueries]) {
    const partial = results.find((r) => normalize(r.title).includes(q));
    if (partial) return partial;
  }
  return results[0];
}
function getEpisodeUrl(slug, mediaType, episode) {
  return __async(this, null, function* () {
    const mediaUrl = `${MAIN_URL}/media/${slug}`;
    const { data: html } = yield axios.get(mediaUrl, {
      headers: { "User-Agent": USER_AGENT, Referer: MAIN_URL }
    });
    const $ = cheerio.load(html);
    const links = [];
    $("main section.from-mute article a").each((_, el) => {
      const href = $(el).attr("href");
      if (href) {
        links.push(href.startsWith("http") ? href : `${MAIN_URL}${href}`);
      }
    });
    if (!links.length) return null;
    if (mediaType === "movie") {
      return links[0];
    }
    const targetEp = episode || 1;
    const match = links.find((link) => {
      const m = link.match(/\/(\d+)$/);
      return m && parseInt(m[1], 10) === targetEp;
    });
    return match || null;
  });
}
function getStreams(tmdbId, mediaType, season, episode) {
  return __async(this, null, function* () {
    try {
      const titles = yield getTitleFromTmdb(tmdbId, mediaType);
      if (!titles.length) {
        console.log("[AnimeAV1] No se pudo obtener t\xEDtulo desde TMDB:", tmdbId);
        return [];
      }
      let results = [];
      for (const title of titles) {
        const searchQuery = season && season > 1 ? `${title} ${season}` : title;
        results = yield searchAnimeAV1(searchQuery);
        if (!results.length && season && season > 1) {
          results = yield searchAnimeAV1(title);
        }
        if (results.length) break;
      }
      const match = pickBestMatch(results, titles, season);
      if (!match) {
        console.log("[AnimeAV1] Sin resultados para:", titles.join(" / "));
        return [];
      }
      const episodeUrl = yield getEpisodeUrl(match.slug, mediaType, episode);
      if (!episodeUrl) {
        console.log("[AnimeAV1] Episodio no encontrado:", match.slug, episode);
        return [];
      }
      const { data: epHtml } = yield axios.get(episodeUrl, {
        headers: { "User-Agent": USER_AGENT, Referer: MAIN_URL }
      });
      const $ = cheerio.load(epHtml);
      let embedsRaw = null;
      $("script").each((_, el) => {
        const content = $(el).html() || "";
        if (content.includes("embeds:{")) {
          const m = content.match(/embeds:(\{(?:DUB|SUB):\[.*?\]\})/);
          if (m && m[1]) {
            embedsRaw = m[1];
          }
        }
      });
      if (!embedsRaw) {
        console.log("[AnimeAV1] No se encontr\xF3 el bloque embeds:{");
        return [];
      }
      const jsonString = embedsRaw.replace(
        /\b(SUB|DUB|url|server)\s*:/g,
        '"$1":'
      );
      const parsed = JSON.parse(jsonString);
      const streams = [];
      const processServers = (list, audioTag) => {
        if (!Array.isArray(list)) return;
        for (const item of list) {
          if (!item.url) continue;
          if (item.url.includes("player.zilla-networks.com")) {
            const m3u8Url = item.url.replace("/play/", "/m3u8/");
            streams.push({
              name: `AnimeAV1 (${audioTag})`,
              title: `PlayerZilla [${audioTag}] - HLS`,
              url: m3u8Url,
              quality: "1080p",
              headers: {
                Referer: MAIN_URL,
                "User-Agent": USER_AGENT
              }
            });
          }
        }
      };
      processServers(parsed.SUB, "SUB");
      processServers(parsed.DUB, "LAT");
      return streams;
    } catch (err) {
      console.error("[AnimeAV1] Error general:", err.message);
      return [];
    }
  });
}
module.exports = { getStreams };
