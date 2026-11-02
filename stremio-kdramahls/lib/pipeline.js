'use strict';

/**
 * Pipeline "solo streams":
 *
 *   ID de IMDb -> título(s) -> búsqueda en las webs configuradas ->
 *   ficha -> episodio equivalente -> embeds -> .m3u8
 *
 * Fuentes (TODAS activas por defecto; ADDON_SOURCES solo para depurar):
 *   dyt              DoramasYT
 *   dfx-dfx/dfi/dsa  DoramasFlix (.co), DoramasFlix.in, Doramasia
 *   wp-tdr/wp-dex/wp-dfb  TuDorama, DoramaExpress, DoramasFlix.beer
 *   dtp              DeTodoPelículas (Dooplay: series Y películas)
 *   an-lat/an-aj/an-ia  Anime: Latanime, AnimeJara (series y películas), InfinityAnime
 *   ct-lc/ct-dm      Animación clásica: LACartoons y Danimados
 *   pv-vpu/pv-cv3/pv-pj/pv-lm  Películas y series en español:
 *                    VerPelículasUltra, Cuevana 3, PelisJuanita y LaMovie
 *   an-yt            AnimeYT (API propia + Mytsumi; pasa por lector público)
 *   dr-prs/dr-lat    DoramasPrincess y DoramasLat
 *   e69              Embed69 (directo por IMDb, sin búsqueda por título)
 *   chx              CineHax (directo por TMDB, sin búsqueda por título)
 *   fpy              FacilitoPlay (embed por TMDB; NO devuelve HLS)
 *   fpl              FreePelis (búsqueda por título: MP4 directos + enlace
 *                    externo; hoy NO publica HLS)
 *   mdh              Mundo Donghua (donghua: series, películas, OVAs)
 *   ppd              PelisPedia (películas y series; trembed/fastream)
 *   ad23             AnimeD23 (anime; contenedor de idiomas -> Byse)
 *   tuk/vap/vim/ton  Players embebidos: v3.10.0 el scraper estático (activo
 *                    por defecto) intenta HLS antes de devolver el iframe
 *
 * Nada de catálogo. Si el título no está en ninguna web, devuelve [].
 */

const dyt = require('./doramasyt');
const dfx = require('./doramasflix');
const wp = require('./wordpress');
const dtp = require('./detodopeliculas');
const anime = require('./anime');
const cartoons = require('./cartoons');
const pelis = require('./pelis');
const animeyt = require('./animeyt');
const princess = require('./princess');
const doramaslat = require('./doramaslat');
const embed69 = require('./embed69');
const cinehax = require('./cinehax');
const facilitoplay = require('./facilitoplay');
const tukiplay = require('./tukiplay');
const videoapi = require('./videoapi');
const vimeus = require('./vimeus');
const tonplayer = require('./tonplayer');
const freepelis = require('./freepelis');
const mundodonghua = require('./mundodonghua');
const pelispedia = require('./pelispedia');
const animed23 = require('./animed23');
const embedScraper = require('./embedScraper');
const imdb = require('./imdb');
const { rankMatches, selectMatches, mapEpisode } = require('./match');
const { Cache } = require('./cache');
const { withTimeout, isHlsUrl, qualityRank, dedupeBy, redactSecrets, log } = require('./util');

const resultCache = new Cache(10 * 60 * 1000, 300); // 10 min por episodio
// HLS ya resuelto por embed: 5 min para no golpear a los players en cada episodio.
const scrapeCache = new Cache(5 * 60 * 1000, 120);

/**
 * Qué se entrega: **todo lo que Stremio pueda reproducir**.
 *
 *   - HLS (`.m3u8`), el formato preferido.
 *   - Archivos de vídeo directos (`.mp4`, `.m4v`, `.mkv`, `.webm`, `.mov`):
 *     Stremio los abre con su reproductor nativo sin proxy. FreePelis, Mundo
 *     Donghua, PelisPedia y AnimeD23 publican enlaces así.
 *   - Fichas externas (`kind: 'external'`): se abren en el navegador.
 *   - Embeds (`kind: 'iframe'`): **solo con `HYDRA_EMBEDS=1`** (ver abajo).
 *
 * Antes solo pasaba el MP4 "marcado" por FreePelis; ahora la extensión manda,
 * así que cualquier fuente puede entregar un archivo directo sin tocar el
 * pipeline. Lo que NO es vídeo (una web cualquiera, un `.zip`) sigue fuera.
 */
const DIRECT_VIDEO_RE = /\.(?:mp4|m4v|mkv|webm|mov)(?:[?#]|$)/i;

/**
 * Reproductores embebidos (`kind: 'iframe'`).
 *
 * Siguen APAGADOS por defecto: Stremio no abre un iframe de otra web dentro de
 * su reproductor. v3.10.0 activa TODAS las fuentes, pero FacilitoPlay se
 * entrega como `kind: 'external'` (se abre en el navegador), no como iframe.
 * `HYDRA_EMBEDS=1` es solo para depurar y vuelve a emitir `kind: 'iframe'`.
 */
function embedsEnabled() {
  return /^(1|true|si|sí|yes|on)$/i.test(String(process.env.HYDRA_EMBEDS || '').trim());
}

/** Scraper HLS de los 4 players nuevos: ACTIVO por defecto en v3.10.0. */
function scraperEnabled() {
  return embedScraper.scraperEnabled();
}

const SCRAPE_KEYS = new Set(['tuk', 'vap', 'vim', 'ton']);
/** Fuentes que, sin HLS, se entregan como enlace externo y no como iframe. */
const EXTERNAL_KEYS = new Set(['fpy']);

function isPlayableResult(r) {
  if (!r) return false;
  const url = String(r.url || '');
  if (isHlsUrl(url)) return true;
  if (/^https?:\/\//i.test(url) && DIRECT_VIDEO_RE.test(url)) return true;
  // Un iframe solo se envía con HYDRA_EMBEDS=1 (depuración). El enlace
  // externo de FacilitoPlay SÍ pasa por defecto: `kind: 'external'`.
  if (r.kind === 'iframe' && !embedsEnabled()) return false;
  if ((r.kind === 'iframe' || r.kind === 'external')
    && /^https?:\/\//i.test(r.externalUrl || '')) return true;
  return false;
}

/**
 * Marca `kind: 'video'` en los enlaces directos (MP4/MKV/WebM…). El addon lo
 * usa para no aplicar `proxyHeaders` y reproducir con el player nativo.
 */
function normalizeStream(r) {
  if (!r) return r;
  if (!r.kind && /^https?:\/\//i.test(String(r.url || '')) && DIRECT_VIDEO_RE.test(String(r.url || ''))) {
    return { ...r, kind: 'video' };
  }
  return r;
}

/**
 * Un enlace externo NO debe dar por buena una ronda de búsqueda: si solo
 * tenemos "Abrir en FreePelis", hay que seguir intentando encontrar HLS con
 * los demás títulos/consultas y darles tiempo a las fuentes directas por ID.
 */
function hasDirectStream(list) {
  // Un iframe/enlace externo NO cuenta como stream directo: si FacilitoPlay
  // responde primero, el pipeline debe seguir buscando HLS en las demás webs.
  return (list || []).some((r) => isHlsUrl(r.url)
    || (r.kind !== 'external' && r.kind !== 'iframe'
      && /^https?:\/\//i.test(r.url || '') && DIRECT_VIDEO_RE.test(r.url || '')));
}

// Presupuestos pensados para el timeout real de Stremio/Cloudflare (~30 s):
// una petición fría no puede agotar 40 s antes de devolver la primera lista.
const SEARCH_TIMEOUT = 7000;
const INFO_TIMEOUT = 7000;
const DIRECT_TIMEOUT = 9000;
const MAX_QUERIES = 3;
const MAX_PER_SOURCE = 2;
// Hydra muestra hasta 30 enlaces: hay 27 fuentes activas y algunas devuelven
// dos calidades, así que el tope tiene hueco para todas (antes 24).
const MAX_STREAMS = 32; // 31 fuentes activas + hueco para calidades/fallbacks

/** Añade datos del match a cada stream para poder mostrarlos/etiquetarlos. */
function decorate(list, cand, ep, label) {
  return (Array.isArray(list) ? list : [])
    .filter(isPlayableResult)
    .map((r) => ({
      ...r,
      // Un archivo directo se marca como `video` para que el addon lo trate
      // como MP4 (sin proxy de cabeceras) aunque la fuente no lo etiquete.
      ...(r.kind ? {} : (DIRECT_VIDEO_RE.test(String(r.url || '')) ? { kind: 'video' } : {})),
      source: r.source || label,
      matchTitle: cand.title,
      matchedSeason: ep.season,
      matchedEpisode: ep.episode,
      matchExact: ep.exact !== false,
    }));
}

// ---------------------------------------------------------------------------
// Adaptadores de cada web
// ---------------------------------------------------------------------------

const DYT = {
  key: 'dyt',
  label: 'DoramasYT',
  supportsMovies: true,
  async search(query) {
    const cards = await dyt.searchShows(query);
    return cards.map((c) => ({ title: c.title, ref: c.slug, poster: c.poster, kind: c.kind }));
  },
  async resolve(candidates, want, ctx = {}) {
    const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
    for (const cand of candidates) {
      const step = { ref: cand.ref, title: cand.title };
      try {
        let meta = null;
        try {
          // eslint-disable-next-line no-await-in-loop
          meta = await dyt.getMeta(cand.ref);
          step.meta = { ok: true, episodes: (meta.videos || []).length };
        } catch (e) {
          step.meta = { ok: false, error: e.message };
          if (!want.movie) throw e;
        }
        const ep = meta
          ? mapEpisode(meta, want, ctx)
          : (want.movie ? { season: 1, episode: 0, exact: true } : null);
        if (!ep) {
          step.episode = { found: false, want: `T${want.season}E${want.episode}` };
          diag.push(step);
          continue;
        }
        step.episode = { season: ep.season, episode: ep.episode, exact: ep.exact !== false };
        // eslint-disable-next-line no-await-in-loop
        const list = await dyt.getStreams(cand.ref, ep.episode, { probe: !!ctx.deepDiag });
        step.detail = list && list.diag ? list.diag : null;
        const out = decorate(list, cand, ep, DYT.label);
        step.hls = out.length;
        diag.push(step);
        if (out.length) return out;
      } catch (e) {
        step.error = e.message;
        diag.push(step);
        log('pipeline', `dyt ${cand.ref}:`, e.message);
      }
    }
    return [];
  },
};

/**
 * Adaptador genérico para fuentes con ficha + episodio.
 *
 * `def` expone searchShows(), getMeta() y getStreams(); aquí se les añade el
 * emparejamiento por título/temporada, el mapeo de episodio y el diagnóstico.
 */
function makeSeriesAdapter(def) {
  return {
    key: def.key,
    label: def.label,
    supportsMovies: false,
    async search(query) {
      const hits = await def.searchShows(query);
      return (hits || []).map((h) => ({
        title: h.name || h.title,
        year: h.year,
        ref: h.slug,
        poster: h.poster,
      }));
    },
    async resolve(candidates, want, ctx = {}) {
      if (want.movie) return [];
      const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
      for (const cand of candidates) {
        const step = { ref: cand.ref, title: cand.title };
        try {
          // eslint-disable-next-line no-await-in-loop
          const meta = await def.getMeta(cand.ref);
          step.meta = { ok: true, episodes: (meta.videos || []).length };
          const ep = mapEpisode(meta, want, ctx);
          if (!ep) {
            step.episode = { found: false, want: `T${want.season}E${want.episode}` };
            diag.push(step);
            continue;
          }
          step.episode = { season: ep.season, episode: ep.episode, exact: ep.exact !== false };
          // eslint-disable-next-line no-await-in-loop
          const list = await def.getStreams(cand.ref, ep.season, ep.episode, { probe: !!ctx.deepDiag });
          step.detail = list && list.diag ? list.diag : null;
          const out = decorate(list, cand, ep, def.label);
          step.hls = out.length;
          diag.push(step);
          if (out.length) return out;
        } catch (e) {
          step.error = e.message;
          diag.push(step);
          log('pipeline', `${def.key} ${cand.ref}:`, e.message);
        }
      }
      return [];
    },
  };
}

/**
 * DeTodoPelículas (WordPress + Dooplay).
 *
 * Es la única fuente que sirve también películas, así que su adaptador no usa
 * makeSeriesAdapter: elige entre ficha de película y ficha de serie según el
 * `kind` que devolvió el buscador.
 */
const DTP = {
  key: 'dtp',
  label: dtp.SOURCE,
  supportsMovies: true,
  async search(query) {
    const hits = await dtp.searchShows(query);
    return (hits || []).map((h) => ({
      title: h.title,
      year: h.year,
      ref: h.ref || dtp.makeRef(h.kind, h.slug),
      poster: h.poster,
      kind: h.kind,
    }));
  },
  async resolve(candidates, want, ctx = {}) {
    const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
    for (const cand of candidates) {
      const kind = cand.kind === 'movie' ? 'movie' : (cand.kind === 'series' ? 'series' : null);
      const ref = cand.ref || (kind ? dtp.makeRef(kind, cand.title) : '');
      const step = { ref, title: cand.title, kind: kind || '?' };
      if (!ref) {
        step.error = 'sin slug';
        diag.push(step);
        continue;
      }
      if (want.movie && kind === 'series') {
        step.skipped = 'la ficha es una serie, no una película';
        diag.push(step);
        continue;
      }
      if (!want.movie && kind === 'movie') {
        step.skipped = 'la ficha es una película, no una serie';
        diag.push(step);
        continue;
      }
      try {
        let ep;
        if (want.movie) {
          // episode: null para que Stremio no etiquete "E0" en una película.
          ep = { season: 1, episode: null, exact: true };
        } else {
          // eslint-disable-next-line no-await-in-loop
          const meta = await dtp.getMeta(ref);
          step.meta = { ok: true, episodes: (meta.videos || []).length };
          ep = mapEpisode(meta, want, ctx);
          if (!ep) {
            step.episode = { found: false, want: `T${want.season}E${want.episode}` };
            diag.push(step);
            continue;
          }
          step.episode = { season: ep.season, episode: ep.episode, exact: ep.exact !== false };
        }
        // eslint-disable-next-line no-await-in-loop
        const list = await dtp.getStreams(ref, {
          movie: !!want.movie,
          season: ep.season,
          episode: want.movie ? 0 : ep.episode,
        }, { probe: !!ctx.deepDiag });
        step.detail = list && list.diag ? list.diag : null;
        const out = decorate(list, cand, ep, DTP.label);
        step.hls = out.length;
        diag.push(step);
        if (out.length) return out;
      } catch (e) {
        step.error = e.message;
        if (e.challenge) step.challenge = true;
        diag.push(step);
        log('pipeline', `dtp ${ref}:`, e.message);
      }
    }
    return [];
  },
};

/**
 * Anime (Latanime, AnimeJara, InfinityAnime).
 *
 * Cada ficha del sitio es una temporada; el mapeo de episodio lo hace
 * `match.mapEpisode`. AnimeJara además tiene películas en `/movie/<slug>`,
 * así que su adaptador acepta el tipo `movie`.
 */
function makeAnimeAdapter(site) {
  const def = anime.createSource(site);
  const supportsMovies = !!site.movies;
  return {
    key: def.key,
    label: def.label,
    supportsMovies,
    async search(query) {
      const hits = await def.searchShows(query);
      return (hits || []).map((h) => ({
        title: h.title || h.name,
        year: h.year,
        ref: h.slug,
        poster: h.poster,
        kind: h.kind === 'movie' ? 'movie' : 'series',
      }));
    },
    async resolve(candidates, want, ctx = {}) {
      const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
      for (const cand of candidates) {
        const kind = cand.kind === 'movie' ? 'movie' : 'series';
        const step = { ref: cand.ref, title: cand.title, kind };
        if (want.movie && !supportsMovies) {
          step.skipped = 'la fuente solo tiene series';
          diag.push(step);
          continue;
        }
        if (want.movie && kind === 'series') {
          step.skipped = 'la ficha es una serie, no una película';
          diag.push(step);
          continue;
        }
        if (!want.movie && kind === 'movie') {
          step.skipped = 'la ficha es una película, no una serie';
          diag.push(step);
          continue;
        }
        try {
          if (want.movie) {
            // eslint-disable-next-line no-await-in-loop
            const list = await def.getMovieStreams(cand.ref, { probe: !!ctx.deepDiag });
            step.detail = list && list.diag ? list.diag : null;
            const out = decorate(list, cand, { season: 1, episode: null, exact: true }, def.label);
            step.hls = out.length;
            diag.push(step);
            if (out.length) return out;
            continue;
          }
          // eslint-disable-next-line no-await-in-loop
          const meta = await def.getMeta(cand.ref, kind);
          step.meta = { ok: true, episodes: (meta.videos || []).length };
          const ep = mapEpisode(meta, want, ctx);
          if (!ep) {
            step.episode = { found: false, want: `T${want.season}E${want.episode}` };
            diag.push(step);
            continue;
          }
          step.episode = { season: ep.season, episode: ep.episode, exact: ep.exact !== false };
          // eslint-disable-next-line no-await-in-loop
          const list = await def.getStreams(cand.ref, ep.season, ep.episode, { probe: !!ctx.deepDiag });
          step.detail = list && list.diag ? list.diag : null;
          const out = decorate(list, cand, ep, def.label);
          step.hls = out.length;
          diag.push(step);
          if (out.length) return out;
        } catch (e) {
          step.error = e.message;
          if (e.challenge) step.challenge = true;
          diag.push(step);
          log('pipeline', `${def.key} ${cand.ref}:`, e.message);
        }
      }
      return [];
    },
  };
}

/**
 * Películas y series en español (VerPelículasUltra, Cuevana 3, PelisJuanita
 * y LaMovie).
 *
 * Sirven películas y series, así que el adaptador filtra por `kind` (como
 * DeTodoPelículas). Cuevana 3, PelisJuanita y LaMovie publican la lista de
 * episodios (el episodio forma parte de la URL en Cuevana 3 y de la API en
 * las otras dos); VerPelículasUltra es solo de películas.
 */
function makePelisAdapter(site) {
  const def = pelis.createSource(site);
  return {
    key: def.key,
    label: def.label,
    supportsMovies: true,
    async search(query) {
      const hits = await pelis.searchShows(site, query);
      return (hits || []).map((h) => ({
        title: h.title,
        year: h.year,
        ref: h.ref || h.slug,
        poster: h.poster,
        kind: h.kind === 'movie' ? 'movie' : 'series',
      }));
    },
    async resolve(candidates, want, ctx = {}) {
      const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
      for (const cand of candidates) {
        const kind = cand.kind === 'movie' ? 'movie' : (cand.kind === 'series' ? 'series' : null);
        const step = { ref: cand.ref, title: cand.title, kind: kind || '?' };
        if (!cand.ref) {
          step.error = 'sin referencia';
          diag.push(step);
          continue;
        }
        if (want.movie && kind === 'series') {
          step.skipped = 'la ficha es una serie, no una película';
          diag.push(step);
          continue;
        }
        if (!want.movie && kind === 'movie') {
          step.skipped = 'la ficha es una película, no una serie';
          diag.push(step);
          continue;
        }
        try {
          let ep;
          if (want.movie) {
            // episode: null para que Stremio no etiquete "E0" en una película.
            ep = { season: 1, episode: null, exact: true };
          } else if (site.episodes) {
            // eslint-disable-next-line no-await-in-loop
            const eps = await pelis.getEpisodes(site, cand.ref, want.season);
            step.meta = { ok: true, episodes: eps.length };
            const hit = eps.find((e) => Number(e.season) === Number(want.season)
              && Number(e.episode) === Number(want.episode))
              || eps.find((e) => Number(e.episode) === Number(want.episode));
            if (eps.length && !hit) {
              step.episode = { found: false, want: `T${want.season}E${want.episode}` };
              diag.push(step);
              continue;
            }
            ep = { season: want.season, episode: want.episode, exact: !!hit };
          } else {
            ep = { season: want.season, episode: want.episode, exact: true };
          }
          // eslint-disable-next-line no-await-in-loop
          const list = await pelis.getStreams(site, cand.ref, {
            movie: !!want.movie,
            season: ep.season,
            episode: want.movie ? 0 : ep.episode,
          }, { probe: !!ctx.deepDiag });
          step.detail = list && list.diag ? list.diag : null;
          const out = decorate(list, cand, ep, def.label);
          step.hls = out.length;
          diag.push(step);
          if (out.length) return out;
        } catch (e) {
          step.error = e.message;
          if (e.challenge) step.challenge = true;
          diag.push(step);
          log('pipeline', `${def.key} ${cand.ref}:`, e.message);
        }
      }
      return [];
    },
  };
}

/** Adaptador común para fuentes con buscador propio que sirven series y/o películas. */
function makeLibraryAdapter(def) {
  return {
    key: def.key,
    label: def.label,
    supportsMovies: !!def.supportsMovies,
    experimental: !!def.experimental,
    async search(query) {
      const hits = await def.searchShows(query);
      return (hits || []).map((h) => ({
        title: h.title,
        ref: h.ref,
        poster: h.poster,
        kind: h.kind === 'movie' ? 'movie' : 'series',
        year: h.year,
      }));
    },
    async resolve(candidates, want, ctx = {}) {
      const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
      for (const cand of candidates) {
        const kind = cand.kind === 'movie' ? 'movie' : 'series';
        const step = { ref: cand.ref, title: cand.title, kind };
        if (!cand.ref) {
          step.error = 'sin referencia';
          diag.push(step);
          continue;
        }
        if (want.movie && !def.supportsMovies) {
          step.skipped = 'la fuente solo sirve series';
          diag.push(step);
          continue;
        }
        if (want.movie && kind !== 'movie') {
          step.skipped = 'la ficha es una serie';
          diag.push(step);
          continue;
        }
        if (!want.movie && kind !== 'series') {
          step.skipped = 'la ficha es una película';
          diag.push(step);
          continue;
        }
        try {
          let ep;
          if (want.movie) {
            ep = { season: 1, episode: null, exact: true };
          } else {
            let meta = null;
            try {
              // eslint-disable-next-line no-await-in-loop
              meta = await def.getMeta(cand.ref);
            } catch (e) {
              step.meta = { ok: false, error: e.message };
            }
            const eps = (meta && meta.episodes) || [];
            if (eps.length) {
              const hit = eps.find((e) => Number(e.season) === Number(want.season)
                && Number(e.episode) === Number(want.episode))
                || eps.find((e) => Number(e.episode) === Number(want.episode));
              step.meta = { ok: true, episodes: eps.length };
              if (!hit && !def.tryMissingEpisode) {
                step.episode = { found: false, want: `T${want.season}E${want.episode}` };
                diag.push(step);
                continue;
              }
              // Algunas webs listan solo parte de los episodios pero su URL es
              // determinista: en ese caso se intenta igualmente.
              ep = { season: want.season, episode: want.episode, exact: !!hit };
            } else {
              ep = { season: want.season, episode: want.episode, exact: false };
            }
          }
          // eslint-disable-next-line no-await-in-loop
          const list = await def.getStreams(cand.ref, {
            movie: !!want.movie,
            season: ep.season,
            episode: want.movie ? 0 : ep.episode,
          }, { probe: !!ctx.deepDiag });
          step.detail = list && list.diag ? list.diag : null;
          const out = decorate(list, cand, ep, def.label);
          step.hls = out.length;
          diag.push(step);
          if (out.length) return out;
        } catch (e) {
          step.error = e.message;
          if (e.challenge) step.challenge = true;
          diag.push(step);
          log('pipeline', `${def.key} ${cand.ref}:`, e.message);
        }
      }
      return [];
    },
  };
}

const ANIMEYT = makeLibraryAdapter({
  key: 'an-yt',
  label: animeyt.SOURCE,
  supportsMovies: true,
  // Cloudflare solo deja pasar el catálogo a ratos (y siempre por lector
  // público). Funciona —HLS verificado— pero cuando el reto gana falla rápido;
  // se puede apagar con ADDON_SOURCES si molesta.
  experimental: false,
  searchShows: animeyt.searchShows,
  getMeta: animeyt.getMeta,
  getStreams: animeyt.getStreams,
});
const PRINCESS = makeLibraryAdapter({
  key: 'dr-prs',
  label: princess.SOURCE,
  supportsMovies: false,
  tryMissingEpisode: true,
  searchShows: princess.searchShows,
  getMeta: princess.getMeta,
  getStreams: princess.getStreams,
});
const DORAMASLAT = makeLibraryAdapter({
  key: 'dr-lat',
  label: doramaslat.SOURCE,
  supportsMovies: true,
  searchShows: doramaslat.searchShows,
  getMeta: doramaslat.getMeta,
  getStreams: doramaslat.getStreams,
});

/**
 * Embed69 no busca por título: indexa por ID de IMDb. Se registra como fuente
 * `resolveById` para que el pipeline la lance EN PARALELO con las búsquedas y
 * sus streams se mezclen con los de las demás webs.
 */
const EMBED69 = {
  key: embed69.KEY,
  label: embed69.SOURCE,
  supportsMovies: true,
  skipSearch: true,
  async search() { return []; },
  async resolve() { return []; },
  async resolveById(imdbId, want, ctx = {}) {
    const list = await embed69.getStreams({
      imdbId,
      movie: !!want.movie,
      season: want.season,
      episode: want.episode,
      probe: !!ctx.deepDiag,
    });
    return decorate(list, { title: ctx.title || '' }, {
      season: want.season,
      episode: want.movie ? null : want.episode,
      exact: true,
    }, embed69.SOURCE);
  },
};

/**
 * CineHax también va por ID (TMDB en este caso). `directMovies` permite que el
 * atajo por TMDB se use en películas (el hook original era solo de series) y
 * `directAlways` hace que sus streams se recojan siempre, no solo como plan B.
 */
const CINEHAX = {
  key: cinehax.KEY,
  label: cinehax.SOURCE,
  supportsMovies: true,
  skipSearch: true,
  directMovies: true,
  directAlways: true,
  async search() { return []; },
  async resolve() { return []; },
  async resolveByTmdbId(tmdbId, want, ctx = {}) {
    const list = await cinehax.getStreams({
      tmdbId,
      movie: !!want.movie,
      season: want.season,
      episode: want.episode,
      title: ctx.title || '',
      probe: !!ctx.deepDiag,
    });
    return decorate(list, { title: ctx.title || '' }, {
      season: want.season,
      episode: want.movie ? null : want.episode,
      exact: true,
    }, cinehax.SOURCE);
  },
};

/**
 * FacilitoPlay: mismas señas que CineHax (directo por TMDB, también en
 * películas y siempre recogido), pero devuelve un embed en lugar de HLS.
 */
/**
 * Intenta convertir el iframe de un proveedor nuevo en HLS/MP4 directo.
 * Si no lo consigue devuelve [] y el pipeline conserva el iframe original.
 * Se cachea por URL (5 min); con `fetchPage` inyectado (tests) no se cachea.
 */
async function scrapeEmbedUrl(url, ctx, sourceKey) {
  const key = `${sourceKey}:${url}`;
  const run = async () => {
    const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
    try {
      const res = await withTimeout(
        embedScraper.scrape(url, {
          fetchPage: ctx.fetchPage,
          deepBudget: ctx.scrapeDeepBudget || 6,
          timeoutMs: ctx.scrapeTimeoutMs || 8000,
          formats: ['hls', 'video'],
          audio: ctx.audio || undefined,
        }),
        Math.max(9000, Number(ctx.scrapeTimeoutMs) || 8000),
        `scrape ${sourceKey}`
      );
      diag.push({
        ref: redactSecrets(url),
        scrape: true,
        streams: res.streams.length,
        pages: res.diag.pages,
        config: res.diag.config,
        reason: res.diag.reason || null,
      });
      return res.ok ? res.streams : [];
    } catch (e) {
      diag.push({ ref: redactSecrets(url), scrape: true, error: redactSecrets(e.message) });
      return [];
    }
  };
  if (typeof ctx.fetchPage === 'function') return run();
  return scrapeCache.getOrSet(key, run);
}

function makeEmbedProvider(provider) {
  return {
    key: provider.KEY,
    label: provider.SOURCE,
    supportsMovies: true,
    skipSearch: true,
    directMovies: true,
    directAlways: true,
    embedsOnly: true,
    async search() { return []; },
    async resolve() { return []; },
    async resolveByTmdbId(tmdbId, want, ctx = {}) {
      const list = provider.getStreams({
        tmdbId,
        movie: !!want.movie,
        season: want.season,
        episode: want.episode,
        anime: !!(ctx && ctx.type === 'anime'),
      });
      const ep = {
        season: want.season,
        episode: want.movie ? null : want.episode,
        exact: true,
      };
      const scrapeOn = ctx.scrapeEmbeds === true
        || (ctx.scrapeEmbeds == null && scraperEnabled());
      if (scrapeOn) {
        const scraped = [];
        for (const r of list) {
          const url = r.externalUrl || r.embedUrl || r.url;
          if (!url) continue;
          // eslint-disable-next-line no-await-in-loop
          scraped.push(...await scrapeEmbedUrl(url, ctx, provider.KEY));
        }
        if (scraped.length) return decorate(scraped, { title: ctx.title || '' }, ep, provider.SOURCE);
      }
      return decorate(list, {}, ep, provider.SOURCE);
    },
  };
}

const TUKIPLAY = makeEmbedProvider(tukiplay);
const VIDEOAPI = makeEmbedProvider(videoapi);
const VIMEUS = makeEmbedProvider(vimeus);
const TONPLAYER = makeEmbedProvider(tonplayer);

const FACILITOPLAY = {
  key: facilitoplay.KEY,
  label: facilitoplay.SOURCE,
  supportsMovies: true,
  skipSearch: true,
  directMovies: true,
  directAlways: true,
  // Solo produce iframes: con los embeds apagados (por defecto) no se llama.
  embedsOnly: true,
  async search() { return []; },
  async resolve() { return []; },
  async resolveByTmdbId(tmdbId, want, ctx = {}) {
    const list = facilitoplay.getStreams({
      tmdbId,
      movie: !!want.movie,
      season: want.season,
      episode: want.episode,
      anime: !!(ctx && ctx.type === 'anime'),
    });
    // v3.10.0: activa por defecto como "Abrir en el navegador". No hacemos
    // red ni HLS (su documentación lo prohíbe) y no metemos un iframe en la
    // lista de Stremio salvo depuración explícita con HYDRA_EMBEDS=1.
    const kind = embedsEnabled() ? 'iframe' : 'external';
    const asExternal = list.map((r) => ({
      ...r,
      kind,
      note: kind === 'external'
        ? 'Enlace al reproductor original: se abre en el navegador, sin HLS directo'
        : r.note,
    }));
    return decorate(asExternal, { title: ctx.title || '' }, {
      season: want.season,
      episode: want.movie ? null : want.episode,
      exact: true,
    }, facilitoplay.SOURCE);
  },
};

/**
 * FreePelis: fuente con buscador por título (películas y series). A diferencia
 * de las fuentes directas por ID, participa en la búsqueda normal; su
 * `resolve` construye la URL de la ficha/episodio y devuelve HLS si el sitio
 * los publica, más un enlace externo claramente etiquetado.
 */
const FREEPELIS = {
  key: freepelis.KEY,
  label: freepelis.SOURCE,
  supportsMovies: true,
  async search(query) {
    const hits = await freepelis.searchShows(query);
    return (hits || []).map((h) => ({
      title: h.title,
      year: h.year,
      ref: h.ref,
      poster: h.poster,
      kind: h.kind,
    }));
  },
  async resolve(candidates, want, ctx = {}) {
    const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
    for (const cand of candidates) {
      const step = { ref: cand.ref, title: cand.title, kind: cand.kind || '?' };
      if (!cand.ref) {
        step.error = 'sin ficha';
        diag.push(step);
        continue;
      }
      if (want.movie && cand.kind === 'series') {
        step.skipped = 'la ficha es una serie, no una película';
        diag.push(step);
        continue;
      }
      if (!want.movie && cand.kind === 'movie') {
        step.skipped = 'la ficha es una película, no una serie';
        diag.push(step);
        continue;
      }
      try {
        const ep = want.movie
          ? { season: 1, episode: null, exact: true }
          : { season: want.season, episode: want.episode, exact: true };
        // eslint-disable-next-line no-await-in-loop
        const list = await freepelis.getStreams(cand.ref, {
          movie: !!want.movie, season: want.season, episode: want.episode,
        }, { probe: !!ctx.deepDiag });
        step.detail = list && list.diag ? list.diag : null;
        const out = decorate(list, cand, ep, FREEPELIS.label);
        step.hls = out.length;
        diag.push(step);
        if (out.length) return out;
      } catch (e) {
        step.error = e.message;
        diag.push(step);
        log('pipeline', `${FREEPELIS.key} ${cand.ref}:`, e.message);
      }
    }
    return [];
  },
};

/**
 * Mundo Donghua (donghua en español) y PelisPedia (películas y series) siguen
 * el patrón buscador -> ficha -> episodio, así que reutilizan el adaptador de
 * biblioteca. Sus fichas sí distinguen película (`/pelicula/`, "Película") de
 * serie, así que se respeta el `kind` del buscador.
 */
const MUNDODONGHUA = makeLibraryAdapter({
  key: mundodonghua.KEY,
  label: mundodonghua.SOURCE,
  supportsMovies: true,
  // La URL del capítulo es determinista (/ver/<slug>/<n>): si la ficha aún no
  // lo lista, se prueba igualmente.
  tryMissingEpisode: true,
  searchShows: mundodonghua.searchShows,
  getMeta: mundodonghua.getMeta,
  getStreams: mundodonghua.getStreams,
});

const PELISPEDIA = makeLibraryAdapter({
  key: pelispedia.KEY,
  label: pelispedia.SOURCE,
  supportsMovies: true,
  tryMissingEpisode: true,
  searchShows: pelispedia.searchShows,
  getMeta: pelispedia.getMeta,
  getStreams: pelispedia.getStreams,
});

/**
 * AnimeD23 sirve anime y películas desde las mismas fichas `/anime/<slug>/`
 * (una película es una ficha con un solo capítulo). El adaptador de biblioteca
 * descartaría las fichas de "serie" al pedir una película, así que aquí se
 * acepta el candidato y se usa su primer capítulo, igual que hace FreePelis.
 */
const ANIMED23 = {
  key: animed23.KEY,
  label: animed23.SOURCE,
  supportsMovies: true,
  async search(query) {
    const hits = await animed23.searchShows(query);
    return (hits || []).map((h) => ({
      title: h.title,
      year: h.year,
      ref: h.ref,
      poster: h.poster,
      kind: h.kind === 'movie' ? 'movie' : 'series',
    }));
  },
  async resolve(candidates, want, ctx = {}) {
    const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
    for (const cand of candidates) {
      const step = { ref: cand.ref, title: cand.title, kind: cand.kind || '?' };
      if (!cand.ref) {
        step.error = 'sin ficha';
        diag.push(step);
        continue;
      }
      try {
        let ep;
        let meta = null;
        try {
          // eslint-disable-next-line no-await-in-loop
          meta = await animed23.getMeta(cand.ref);
          step.meta = { ok: true, episodes: (meta.episodes || []).length };
        } catch (e) {
          step.meta = { ok: false, error: e.message };
        }
        if (want.movie) {
          // Película/OVA: es la ficha con un único capítulo.
          ep = { season: 1, episode: null, exact: true };
        } else {
          const episode = Number(want.episode) || 1;
          const hit = ((meta && meta.episodes) || []).find((e) => e.episode === episode);
          if (meta && meta.episodes && meta.episodes.length && !hit) {
            step.episode = { found: false, want: `E${episode}` };
          }
          ep = { season: 1, episode, exact: !!hit };
        }
        // eslint-disable-next-line no-await-in-loop
        const list = await animed23.getStreams(cand.ref, {
          movie: !!want.movie,
          season: 1,
          episode: want.movie ? 1 : (Number(want.episode) || 1),
        }, { probe: !!ctx.deepDiag, meta });
        step.detail = list && list.diag ? list.diag : null;
        const out = decorate(list, cand, ep, ANIMED23.label);
        step.hls = out.length;
        diag.push(step);
        if (out.length) return out;
      } catch (e) {
        step.error = e.message;
        diag.push(step);
        log('pipeline', `${ANIMED23.key} ${cand.ref}:`, e.message);
      }
    }
    return [];
  },
};

const DFX_SOURCES = dfx.ACTIVE_MIRRORS.map((m) => makeSeriesAdapter(dfx.createSource(m)));
const WP_SOURCES = wp.ACTIVE_SITES.map((s) => makeSeriesAdapter(wp.createSource(s)));
const ANIME_SOURCES = anime.ACTIVE_SITES.map(makeAnimeAdapter);
// Caricaturas: series con temporadas, el mismo adaptador genérico sirve.
const CARTOON_SOURCES = cartoons.ACTIVE_SITES.map((s) => makeSeriesAdapter(cartoons.createSource(s)));
const PELIS_SOURCES = pelis.ACTIVE_SITES.map(makePelisAdapter);

/**
 * Fuentes que participan en una petición. En v3.10.0 las 31 están activas por
 * defecto: FacilitoPlay como enlace externo y los 4 players con scraper HLS.
 * `HYDRA_EMBEDS=1` solo cambia el `kind` de FacilitoPlay a iframe (depuración);
 * `HYDRA_SCRAPE_EMBEDS=0` vuelve a dejar fuera los 4 players. La usan el
 * pipeline y `/health`, para que `activeSources` diga la verdad.
 */
function effectiveSources(sources = DEFAULT_SOURCES, scrapeOn = scraperEnabled()) {
  const list = Array.isArray(sources) ? sources : DEFAULT_SOURCES;
  // v3.10.0: DEFAULT_SOURCES ya son las 31. Sin HYDRA_EMBEDS=1 solo se caen
  // los 4 players si el scraper está explícitamente apagado (entonces solo
  // darían iframes). FacilitoPlay entra SIEMPRE como enlace externo.
  return embedsEnabled()
    ? list.slice()
    : list.filter((s) => !s.embedsOnly
      || EXTERNAL_KEYS.has(s.key)
      || (scrapeOn && SCRAPE_KEYS.has(s.key)));
}

// ADDON_SOURCES=dyt,dfx-dfx,wp-tdr deja solo esas fuentes (útil si alguna cae).
// Es un filtro EXPLÍCITO y opcional: por defecto Hydra usa TODAS las 31 fuentes
// registradas, sin exclusiones experimentales ni desactivaciones implícitas.
//
// CORE_SOURCES son las 27 históricas; EXTRA_EMBED_SOURCES son los 4 players
// documentados después (TukiPlay, VideoAPI, Vimeus y TONPlayer). En v3.10.0
// TODAS entran: el scraper HLS está activo por defecto y FacilitoPlay se
// entrega como enlace externo, sin iframe ni petición a su reproductor.
const CORE_SOURCES = [
  DYT, ...DFX_SOURCES, ...WP_SOURCES, DTP, PRINCESS, DORAMASLAT, ...ANIME_SOURCES,
  ANIMEYT, ...CARTOON_SOURCES, ...PELIS_SOURCES, EMBED69, CINEHAX, FACILITOPLAY,
  FREEPELIS, MUNDODONGHUA, PELISPEDIA, ANIMED23,
];
const EXTRA_EMBED_SOURCES = [TUKIPLAY, VIDEOAPI, VIMEUS, TONPLAYER];
const ALL_SOURCES = [...CORE_SOURCES, ...EXTRA_EMBED_SOURCES]; // 31
const SELECTABLE_SOURCES = ALL_SOURCES.slice();
const ONLY = process.env.ADDON_SOURCES
  ? String(process.env.ADDON_SOURCES).split(',').map((x) => x.trim()).filter(Boolean)
  : null;
const DEFAULT_SOURCES = ONLY
  ? SELECTABLE_SOURCES.filter((s) => ONLY.includes(s.key) || ONLY.includes(s.label))
  : ALL_SOURCES.slice();



// ---------------------------------------------------------------------------
// Búsqueda + selección
// ---------------------------------------------------------------------------

async function searchSource(source, query, info, want) {
  try {
    const list = await withTimeout(source.search(query), SEARCH_TIMEOUT, `search ${source.key}`);
    const season = want && !want.movie ? want.season : null;
    const ranked = rankMatches(info.names, list, { year: info.year, season });
    const picked = selectMatches(ranked, { max: MAX_PER_SOURCE });
    return {
      source,
      query,
      found: list.length,
      ranked: ranked.slice(0, 5).map((r) => ({ title: r.title, score: Number(r.matchScore.toFixed(2)) })),
      picked,
      error: null,
    };
  } catch (e) {
    return { source, query, found: 0, ranked: [], picked: [], error: e.message };
  }
}

// ---------------------------------------------------------------------------
// Resolución
// ---------------------------------------------------------------------------

/**
 * @param {object} opts
 * @param {string} opts.id            tt1234567 o tt1234567:1:3
 * @param {string} opts.type          'series' | 'movie'
 * @param {number} [opts.budgetMs]    presupuesto global
 * @param {boolean} [opts.fresh]      ignora la caché de resultados
 * @param {Function} [opts.infoProvider]
 * @param {Array} [opts.sources]
 * @param {Function} [opts.fetchPage]   inyección de red (tests/depuración)
 * @param {boolean} [opts.scrapeEmbeds] fuerza el scraper HLS de embeds (por título)
 * @returns {Promise<object>} resultado detallado (streams + diagnóstico)
 */
async function resolveStreams({
  id,
  type = 'series',
  budgetMs = 45000,
  fresh = false,
  deepDiag = false,
  infoProvider = imdb.getTitleInfo,
  sources = DEFAULT_SOURCES,
  fetchPage = null,
  scrapeEmbeds = null,
} = {}) {
  const t0 = Date.now();
  const parsed = imdb.parseImdbId(id);
  if (!parsed) {
    return { ok: false, id, reason: 'ID no soportado (se espera ttXXXXXXX o ttXXXXXXX:T:E)', streams: [], ms: 0 };
  }

  const isMovie = type === 'movie';
  const want = {
    movie: isMovie,
    season: isMovie ? null : (parsed.season != null ? parsed.season : 1),
    episode: isMovie ? 0 : (parsed.episode != null ? parsed.episode : 1),
  };

  const cacheKey = `${parsed.imdbId}:${isMovie ? 'movie' : 'series'}:${want.season || 0}:${want.episode}`;
  if (!fresh) {
    const hit = resultCache.get(cacheKey);
    if (hit) return { ...hit, cached: true };
  }

  // Suelo bajo a propósito: el addon pide 7 s para que Stremio no descarte la
  // respuesta. El suelo de 10 s que había antes hacía que la primera lista
  // llegara justo cuando el cliente ya había dejado de esperar.
  const deadline = t0 + Math.max(6000, Number(budgetMs) || 16000);

  // 1) Título desde IMDb
  let info = null;
  try {
    // La ficha de IMDb nunca puede comerse todo el presupuesto: si tarda, se
    // responde con lo que quede en vez de agotar el turno.
    const infoBudget = Math.max(2500, Math.min(INFO_TIMEOUT, deadline - Date.now()));
    info = await withTimeout(infoProvider({ imdbId: parsed.imdbId, type: isMovie ? 'movie' : 'series' }), infoBudget, 'info imdb');
  } catch (e) {
    log('pipeline', `info ${parsed.imdbId}:`, e.message);
    return {
      ok: false, id, want, reason: `IMDb: ${e.message}`, streams: [], ms: Date.now() - t0,
    };
  }
  if (!info || !(info.names || []).length) {
    return { ok: false, id, want, reason: 'título no encontrado en IMDb', streams: [], ms: Date.now() - t0 };
  }

  const queries = imdb.queriesFromInfo(info);
  const absolute = info.videos && info.videos.length
    ? imdb.absoluteEpisode(info, want.season, want.episode)
    : null;
  const scrapeOn = scrapeEmbeds === true || (scrapeEmbeds !== false && scraperEnabled());
  const ctx = {
    absolute,
    deepDiag: !!deepDiag,
    title: (info.names && info.names[0]) || '',
    type: info.type || '',
    scrapeEmbeds: scrapeOn,
    ...(typeof fetchPage === 'function' ? { fetchPage } : {}),
  };

  const infoOut = {
    imdbId: parsed.imdbId,
    name: info.name,
    names: info.names,
    aliases: info.aliases || [],
    year: info.year || null,
    tmdbId: info.tmdbId || '',
    type: info.type,
    episodes: (info.videos || []).length,
    source: info.source || '',
  };

  // 2) Búsqueda + 3) resolución, consulta por consulta.
  //    Si una consulta encuentra la ficha pero no da HLS, se prueba la siguiente.
  const activeSources = effectiveSources(sources, scrapeOn)
    .filter((s) => !want.movie || s.supportsMovies !== false);
  // Fuentes directas por ID (embed69): no tienen buscador y no deben aparecer
  // como "0 resultados" en el diagnóstico de búsqueda.
  const searchSources = activeSources.filter((s) => !s.skipSearch);
  const searchLog = [];
  const settled = [];
  let streams = [];
  let anyPick = false;

  // Fuentes que indexan por ID (IMDb o TMDB) no necesitan título ni búsqueda:
  // se lanzan aquí, en paralelo, y sus streams se recogen al final.
  const tmdbId = String((info && info.tmdbId) || '').replace(/\D/g, '');
  const byImdbId = activeSources.filter((s) => typeof s.resolveById === 'function');
  // El atajo por TMDB era originalmente un PLAN B de series: se conserva así
  // salvo para fuentes que piden explícitamente correr también en películas
  // (`directMovies`) y siempre (`directAlways`), como CineHax.
  const byTmdbId = tmdbId
    ? activeSources.filter((s) => typeof s.resolveByTmdbId === 'function'
      && !byImdbId.includes(s)
      && (!want.movie || s.directMovies === true))
    : [];
  const directTmdb = byTmdbId.filter((s) => s.directAlways === true);
  const fallbackTmdb = byTmdbId.filter((s) => s.directAlways !== true);
  const runDirect = async (source, byId) => {
    const started = Date.now();
    const diag = [];
    const query = byId ? `imdb:${parsed.imdbId}` : `tmdb:${tmdbId}`;
    try {
      const call = byId
        ? source.resolveById(parsed.imdbId, want, { ...ctx, diag })
        : source.resolveByTmdbId(tmdbId, want, { ...ctx, diag });
      const list = await withTimeout(
        call,
        Math.max(12000, Math.min(DIRECT_TIMEOUT, deadline - Date.now())),
        `direct ${source.key}`
      );
      return {
        source: source.key, label: source.label, direct: true,
        query, ms: Date.now() - started, streams: list || [], diag,
      };
    } catch (e) {
      return {
        source: source.key, label: source.label, direct: true,
        query, ms: Date.now() - started, error: e.message, streams: [], diag,
      };
    }
  };
  const idPromise = byImdbId.length
    ? Promise.all(byImdbId.map((s) => runDirect(s, true))).catch(() => [])
    : null;
  const tmdbAlwaysPromise = directTmdb.length
    ? Promise.all(directTmdb.map((s) => runDirect(s, false))).catch(() => [])
    : null;
  const tmdbPromise = fallbackTmdb.length
    ? Promise.all(fallbackTmdb.map((s) => runDirect(s, false))).catch(() => [])
    : null;

  for (let qi = 0; qi < Math.min(queries.length, MAX_QUERIES); qi++) {
    const q = queries[qi];
    if (!q) continue;
    // Deja tiempo suficiente para resolver embeds
    if (qi > 0 && Date.now() > deadline - 6000) break;

    // eslint-disable-next-line no-await-in-loop
    const round = await Promise.all(searchSources.map((s) => searchSource(s, q, info, want)));
    searchLog.push(...round.map((r) => ({
      source: r.source.key,
      query: r.query,
      found: r.found,
      ranked: r.ranked,
      picked: r.picked.map((p) => ({ title: p.title, score: Number(p.matchScore.toFixed(2)) })),
      error: r.error,
    })));

    const chosen = round.filter((r) => r.picked.length);
    if (!chosen.length) continue;
    anyPick = true;

    const remaining = Math.max(2500, deadline - Date.now());
    // eslint-disable-next-line no-await-in-loop
    const resolvedRound = await Promise.all(chosen.map(async (pick) => {
      const started = Date.now();
      const diag = [];
      try {
        const list = await withTimeout(
          pick.source.resolve(pick.picked, want, { ...ctx, diag }),
          remaining,
          `resolve ${pick.source.key}`
        );
        return {
          source: pick.source.key,
          label: pick.source.label,
          query: q,
          ms: Date.now() - started,
          streams: list || [],
          diag,
        };
      } catch (e) {
        return {
          source: pick.source.key,
          label: pick.source.label,
          query: q,
          ms: Date.now() - started,
          error: e.message,
          streams: [],
          diag,
        };
      }
    }));
    settled.push(...resolvedRound);
    streams = settled.flatMap((s) => s.streams || []).map(normalizeStream).filter(isPlayableResult);
    if (hasDirectStream(streams)) break;
  }

  const collectDirect = async (promise, waitMs) => {
    const done = await Promise.race([
      promise,
      new Promise((resolve) => {
        const t = setTimeout(() => resolve([]), waitMs);
        if (t && typeof t.unref === 'function') t.unref();
      }),
    ]).catch(() => []);
    if (Array.isArray(done) && done.length) {
      settled.push(...done);
      streams = settled.flatMap((x) => x.streams || []).map(normalizeStream).filter(isPlayableResult);
    }
  };

  // Embed69 se recoge SIEMPRE: aporta servidores alternativos aunque las webs
  // ya hayan encontrado HLS. Se le da un margen corto si ya hay resultados.
  if (idPromise) {
    const room = Math.max(1500, Math.min(DIRECT_TIMEOUT, deadline - Date.now()));
    await collectDirect(idPromise, hasDirectStream(streams) ? Math.min(room, 1200) : room);
  }
  // CineHax se recoge siempre, igual que Embed69: son proveedores por ID que
  // aportan servidores alternativos aunque las búsquedas ya hayan dado HLS.
  if (tmdbAlwaysPromise) {
    const room = Math.max(1500, Math.min(DIRECT_TIMEOUT, deadline - Date.now()));
    await collectDirect(tmdbAlwaysPromise, hasDirectStream(streams) ? Math.min(room, 1200) : room);
  }
  // Plan B histórico: solo cuando las búsquedas y los directos fallaron.
  if (!hasDirectStream(streams) && tmdbPromise) {
    const waitMs = Math.max(2500, Math.min(DIRECT_TIMEOUT, deadline - Date.now()));
    await collectDirect(tmdbPromise, waitMs);
  }

  if (!settled.length) {
    // Si NINGUNA fuente llegó a responder (403 de Cloudflare, DNS, timeouts…),
    // decir "sin coincidencias" sería engañoso: se muestra el primer error.
    const failed = searchLog.filter((x) => x.error);
    const allFailed = searchLog.length > 0 && failed.length === searchLog.length;
    const reason = anyPick
      ? 'las webs no devolvieron HLS'
      : (allFailed
        ? `no se pudo consultar ninguna web (${failed[0].source}: ${failed[0].error})`
        : 'sin coincidencias en las webs');
    const out = {
      ok: false,
      id,
      want,
      reason,
      info: infoOut,
      queries,
      search: searchLog,
      sources: [],
      streams: [],
      ms: Date.now() - t0,
    };
    return out;
  }

  // 4) Streams reproducibles, sin duplicados, mejor calidad primero. Detrás
  //    de los HLS van los iframes y, por último, los enlaces externos: son un
  //    plan B, no streams directos. Se les reserva hueco en el tope.
  const fallbackRank = (r) => (r.kind === 'external' ? 2 : r.kind === 'iframe' ? 1 : 0);
  const ranked = dedupeBy(streams, (r) => String(r.url || r.externalUrl).split('#')[0])
    .sort((a, b) => (qualityRank(b.quality) - qualityRank(a.quality))
      || (fallbackRank(a) - fallbackRank(b))
      // A igual calidad, un HLS va antes que un MP4 (mejor adaptativo).
      || ((a.kind === 'video' ? 1 : 0) - (b.kind === 'video' ? 1 : 0))
      || String(a.server || '').localeCompare(String(b.server || ''))
      || String(a.source || '').localeCompare(String(b.source || '')));
  const direct = ranked.filter((r) => fallbackRank(r) === 0);
  const fallbacks = ranked.filter((r) => fallbackRank(r) > 0);
  const finalStreams = fallbacks.length
    ? [...direct.slice(0, MAX_STREAMS - Math.min(fallbacks.length, 2)), ...fallbacks].slice(0, MAX_STREAMS)
    : direct.slice(0, MAX_STREAMS);
  const out = {
    ok: finalStreams.length > 0,
    id,
    want,
    info: infoOut,
    queries,
    search: searchLog,
    sources: settled.map((s) => ({
      source: s.source,
      label: s.label,
      query: s.query || null,
      direct: !!s.direct,
      ms: s.ms,
      count: (s.streams || []).length,
      error: s.error || null,
      diag: s.diag || [],
    })),
    streams: finalStreams,
    ms: Date.now() - t0,
    // `true` si se devolvió con el presupuesto agotado: el addon lo usa para
    // completar la caché en segundo plano (Stremio corta antes que /debug).
    truncated: Date.now() >= deadline - 250,
  };

  if (finalStreams.length) resultCache.set(cacheKey, out);
  log('pipeline', `${id} → ${finalStreams.length} streams`, `(${infoOut.names[0]} · ${out.ms} ms)`);
  return out;
}

module.exports = {
  resolveStreams,
  DEFAULT_SOURCES,
  ALL_SOURCES,
  SELECTABLE_SOURCES,
  EXTRA_EMBED_SOURCES,
  MAX_STREAMS,
  makeSeriesAdapter,
  makeAnimeAdapter,
  DYT,
  DTP,
  ANIME_SOURCES,
  CARTOON_SOURCES,
  EMBED69,
  CINEHAX,
  TUKIPLAY,
  VIDEOAPI,
  VIMEUS,
  TONPLAYER,
  FACILITOPLAY,
  FREEPELIS,
  MUNDODONGHUA,
  PELISPEDIA,
  ANIMED23,
  decorate,
  resultCache,
  scrapeCache,
  scrapeEmbedUrl,
  scraperEnabled,
  SEARCH_TIMEOUT,
  INFO_TIMEOUT,
  DIRECT_TIMEOUT,
  DIRECT_VIDEO_RE,
  embedsEnabled,
  effectiveSources,
  isPlayableResult,
  hasDirectStream,
  normalizeStream,
};
