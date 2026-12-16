const axios = require("axios");
const cheerio = require("cheerio-without-node-native");

const MAIN_URL = "https://animeav1.com";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

// 1. Obtener el título desde TMDB sin necesidad de API Key
async function getTitleFromTmdb(tmdbId, mediaType) {
  const tmdbType = mediaType === "movie" ? "movie" : "tv";
  const titles = [];

  for (const lang of ["en-US", "es-MX"]) {
    try {
      const { data: html } = await axios.get(
        `https://www.themoviedb.org/${tmdbType}/${tmdbId}?language=${lang}`,
        { headers: { "User-Agent": USER_AGENT } }
      );
      const $ = cheerio.load(html);
      const ogTitle = $('meta[property="og:title"]').attr("content")?.trim();
      if (ogTitle && !titles.includes(ogTitle)) {
        titles.push(ogTitle);
      }
    } catch (_) {
      // Ignorar si falla un idioma
    }
  }
  return titles;
}

// 2. Buscar en la API interna de AnimeAV1 (equivalente a quickSearch en el .kt)
async function searchAnimeAV1(query) {
  try {
    const res = await axios.post(
      `${MAIN_URL}/api/search`,
      new URLSearchParams({ query }).toString(),
      {
        headers: {
          "User-Agent": USER_AGENT,
          "Content-Type": "application/x-www-form-urlencoded",
          Referer: MAIN_URL,
        },
      }
    );
    return Array.isArray(res.data) ? res.data : [];
  } catch (err) {
    console.error("[AnimeAV1] Error en búsqueda:", err.message);
    return [];
  }
}

// Normalizar texto para comparar títulos
function normalize(str) {
  return str
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, "")
    .trim();
}

// 3. Elegir el mejor resultado de búsqueda
function pickBestMatch(results, targetTitles, season) {
  if (!results.length) return null;

  const queries = targetTitles.map((t) =>
    season && season > 1 ? normalize(`${t} ${season}`) : normalize(t)
  );
  const baseQueries = targetTitles.map(normalize);

  // Coincidencia exacta primero
  for (const q of [...queries, ...baseQueries]) {
    const exact = results.find((r) => normalize(r.title) === q);
    if (exact) return exact;
  }
  // Coincidencia parcial
  for (const q of [...queries, ...baseQueries]) {
    const partial = results.find((r) => normalize(r.title).includes(q));
    if (partial) return partial;
  }
  return results[0];
}

// 4. Obtener la URL del episodio o película desde /media/<slug>
async function getEpisodeUrl(slug, mediaType, episode) {
  const mediaUrl = `${MAIN_URL}/media/${slug}`;
  const { data: html } = await axios.get(mediaUrl, {
    headers: { "User-Agent": USER_AGENT, Referer: MAIN_URL },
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
}

// 5. Función principal requerida por Nuvio
async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    const titles = await getTitleFromTmdb(tmdbId, mediaType);
    if (!titles.length) {
      console.log("[AnimeAV1] No se pudo obtener título desde TMDB:", tmdbId);
      return [];
    }

    // Buscar usando el título principal (y con número de temporada si season > 1)
    let results = [];
    for (const title of titles) {
      const searchQuery = season && season > 1 ? `${title} ${season}` : title;
      results = await searchAnimeAV1(searchQuery);
      if (!results.length && season && season > 1) {
        results = await searchAnimeAV1(title);
      }
      if (results.length) break;
    }

    const match = pickBestMatch(results, titles, season);
    if (!match) {
      console.log("[AnimeAV1] Sin resultados para:", titles.join(" / "));
      return [];
    }

    const episodeUrl = await getEpisodeUrl(match.slug, mediaType, episode);
    if (!episodeUrl) {
      console.log("[AnimeAV1] Episodio no encontrado:", match.slug, episode);
      return [];
    }

    // Extraer el bloque embeds:{...} del HTML del episodio
    const { data: epHtml } = await axios.get(episodeUrl, {
      headers: { "User-Agent": USER_AGENT, Referer: MAIN_URL },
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
      console.log("[AnimeAV1] No se encontró el bloque embeds:{");
      return [];
    }

    // Convertir claves JS sin comillas a JSON válido de forma segura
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

        // Extractor directo PlayerZilla (el del .kt original)
        if (item.url.includes("player.zilla-networks.com")) {
          const m3u8Url = item.url.replace("/play/", "/m3u8/");
          streams.push({
            name: `AnimeAV1 (${audioTag})`,
            title: `PlayerZilla [${audioTag}] - HLS`,
            url: m3u8Url,
            quality: "1080p",
            headers: {
              Referer: MAIN_URL,
              "User-Agent": USER_AGENT,
            },
          });
        }
        // Nota: Si deseas soportar otros servidores de `embeds` (como VOE, Filemoon, etc.),
        // debes agregar aquí su función extractora para obtener el .m3u8/.mp4 directo.
      }
    };

    processServers(parsed.SUB, "SUB");
    processServers(parsed.DUB, "LAT");

    return streams;
  } catch (err) {
    console.error("[AnimeAV1] Error general:", err.message);
    return [];
  }
}

module.exports = { getStreams };
