var MAIN_URL = "https://animeav1.com";
var USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function normalize(str) {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, "")
    .trim();
}

function getTitleFromTmdb(tmdbId, mediaType) {
  var tmdbType = mediaType === "movie" ? "movie" : "tv";
  var langs = ["en-US", "es-MX"];

  return Promise.all(
    langs.map(function (lang) {
      return fetch(
        "https://www.themoviedb.org/" + tmdbType + "/" + tmdbId + "?language=" + lang,
        { headers: { "User-Agent": USER_AGENT } }
      )
        .then(function (res) {
          if (!res.ok) return null;
          return res.text();
        })
        .then(function (html) {
          if (!html) return null;
          var m = html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i);
          return m && m[1] ? m[1].trim() : null;
        })
        .catch(function () {
          return null;
        });
    })
  ).then(function (results) {
    var titles = [];
    results.forEach(function (t) {
      if (t && titles.indexOf(t) === -1) titles.push(t);
    });
    return titles;
  });
}

function searchAnimeAV1(query) {
  return fetch(MAIN_URL + "/api/search", {
    method: "POST",
    headers: {
      "User-Agent": USER_AGENT,
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: MAIN_URL
    },
    body: "query=" + encodeURIComponent(query)
  })
    .then(function (res) {
      if (!res.ok) return [];
      return res.json();
    })
    .then(function (data) {
      return Array.isArray(data) ? data : [];
    })
    .catch(function () {
      return [];
    });
}

function findResults(titles, season, index) {
  if (index >= titles.length) return Promise.resolve([]);
  var title = titles[index];
  var q = season && season > 1 ? title + " " + season : title;

  return searchAnimeAV1(q).then(function (res) {
    if (res.length > 0) return res;
    if (season && season > 1) {
      return searchAnimeAV1(title).then(function (resBase) {
        if (resBase.length > 0) return resBase;
        return findResults(titles, season, index + 1);
      });
    }
    return findResults(titles, season, index + 1);
  });
}

function pickBestMatch(results, targetTitles, season) {
  if (!results.length) return null;
  var queries = targetTitles.map(function (t) {
    return season && season > 1 ? normalize(t + " " + season) : normalize(t);
  });
  var allQueries = queries.concat(targetTitles.map(normalize));

  for (var i = 0; i < allQueries.length; i++) {
    var exact = results.find(function (r) {
      return normalize(r.title) === allQueries[i];
    });
    if (exact) return exact;
  }
  for (var j = 0; j < allQueries.length; j++) {
    var partial = results.find(function (r) {
      return normalize(r.title).indexOf(allQueries[j]) !== -1;
    });
    if (partial) return partial;
  }
  return results[0];
}

function getEpisodeUrl(slug, mediaType, episode) {
  return fetch(MAIN_URL + "/media/" + slug, {
    headers: { "User-Agent": USER_AGENT, Referer: MAIN_URL }
  })
    .then(function (res) {
      if (!res.ok) return null;
      return res.text();
    })
    .then(function (html) {
      if (!html) return null;
      var links = [];
      var regex = /href=["']([^"']*\/media\/[^"']+\/\d+)["']/gi;
      var m;
      while ((m = regex.exec(html)) !== null) {
        var href = m[1];
        var full = href.indexOf("http") === 0 ? href : MAIN_URL + href;
        if (links.indexOf(full) === -1) links.push(full);
      }

      if (!links.length) return null;
      if (mediaType === "movie") return links[0];

      var targetEp = episode || 1;
      var match = links.find(function (link) {
        var ep = link.match(/\/(\d+)$/);
        return ep && parseInt(ep[1], 10) === targetEp;
      });
      return match || null;
    });
}

function getStreams(tmdbId, mediaType, season, episode) {
  var savedTitles = [];

  return getTitleFromTmdb(tmdbId, mediaType)
    .then(function (titles) {
      savedTitles = titles;
      if (!titles.length) return [];
      return findResults(titles, season, 0);
    })
    .then(function (results) {
      if (!results || !results.length) return null;
      var match = pickBestMatch(results, savedTitles, season);
      if (!match) return null;
      return getEpisodeUrl(match.slug, mediaType, episode);
    })
    .then(function (episodeUrl) {
      if (!episodeUrl) return null;
      return fetch(episodeUrl, {
        headers: { "User-Agent": USER_AGENT, Referer: MAIN_URL }
      }).then(function (res) {
        return res.ok ? res.text() : null;
      });
    })
    .then(function (epHtml) {
      if (!epHtml) return [];
      var m = epHtml.match(/embeds:(\{(?:DUB|SUB):\[.*?\]\})/);
      if (!m || !m[1]) return [];

      var jsonString = m[1].replace(/\b(SUB|DUB|url|server)\s*:/g, '"$1":');
      var parsed = JSON.parse(jsonString);
      var streams = [];

      var addList = function (list, audioTag) {
        if (!Array.isArray(list)) return;
        list.forEach(function (item) {
          if (item.url && item.url.indexOf("player.zilla-networks.com") !== -1) {
            streams.push({
              name: "AnimeAV1 (" + audioTag + ")",
              title: "PlayerZilla [" + audioTag + "] - HLS",
              url: item.url.replace("/play/", "/m3u8/"),
              quality: "1080p",
              headers: {
                Referer: MAIN_URL,
                "User-Agent": USER_AGENT
              }
            });
          }
        });
      };

      addList(parsed.SUB, "SUB");
      addList(parsed.DUB, "LAT");
      return streams;
    })
    .catch(function (err) {
      console.error("[AnimeAV1] Error:", err.message || err);
      return [];
    });
}

module.exports = { getStreams: getStreams };
