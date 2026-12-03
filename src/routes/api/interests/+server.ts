import type { RequestHandler } from "@sveltejs/kit";

import {
   MAL_USERNAME,
   MAL_CLIENT_ID,
   MAL_ACCESS_TOKEN,
   VNDB_USER,
   VNDB_TOKEN,
   LISTENBRAINZ_USERNAME,
} from "$app/env/private";

import { aggregateInterests, emptyInterestCollection } from "../../../lib/interests/score";

import { cachedMalList } from "../../../lib/interests/mal-cache";

import { fetchVndbVisualNovels } from "../../../lib/interests/sources/vndb";

import type { InterestsResponse, MediaEntry } from "../../../lib/interests/types";

import { fetchListenBrainzTopTracks } from "../../../lib/interests/sources/listenbrainz";
import { resolveMediaDetails } from "../../../lib/interests/details";
import { featuredMediaUrls } from "../../../lib/interests/references";

export const prerender = false;

export const GET: RequestHandler = async ({ fetch, setHeaders }) => {
   const warnings: string[] = [];
   const malUsername = MAL_USERNAME.trim();
   const malClientId = MAL_CLIENT_ID.trim();
   const malAccessToken = MAL_ACCESS_TOKEN.trim();
   const vndbUser = VNDB_USER.trim();
   const vndbToken = VNDB_TOKEN.trim();
   const listenbrainzUsername = LISTENBRAINZ_USERNAME.trim();

   const malConfig =
      malUsername && malClientId
         ? {
              username: malUsername,
              clientId: malClientId,
              accessToken: malAccessToken || undefined,
           }
         : null;

   if (!malConfig) {
      console.warn("MAL_USERNAME or MAL_CLIENT_ID is missing.");
   }

   if (!vndbUser) {
      console.warn("VNDB_USER is missing.");
   }

   if (!listenbrainzUsername) {
      console.warn("LISTENBRAINZ_USERNAME is missing.");
   }

   const malProfileUrl = malUsername
      ? `https://myanimelist.net/profile/${encodeURIComponent(malUsername)}`
      : "";

   let music: InterestsResponse["music"] = {
      source: "listenbrainz",
      sourceLabel: "ListenBrainz",
      profileUrl: listenbrainzUsername
         ? `https://listenbrainz.org/user/${encodeURIComponent(listenbrainzUsername)}`
         : "",
      period: "1month",
      tracks: [],
   };

   const [animeResult, mangaResult, vndbResult, listenbrainzResult] = await Promise.allSettled([
      malConfig ? cachedMalList("anime", malConfig, fetch) : Promise.resolve(null),
      malConfig ? cachedMalList("manga", malConfig, fetch) : Promise.resolve(null),
      vndbUser
         ? fetchVndbVisualNovels({ user: vndbUser, token: vndbToken || undefined }, fetch)
         : Promise.resolve(null),
      listenbrainzUsername
         ? fetchListenBrainzTopTracks(listenbrainzUsername, fetch)
         : Promise.resolve(null),
   ]);

   let animeEntries: MediaEntry[] = [];
   let mangaEntries: MediaEntry[] = [];
   let lightNovelEntries: MediaEntry[] = [];
   let vnEntries: MediaEntry[] = [];
   let vndbProfileUrl = "";

   if (animeResult.status === "rejected") {
      console.error(animeResult.reason);

      warnings.push("Anime data could not be loaded.");
   } else if (animeResult.value) {
      animeEntries = animeResult.value;
   } else {
      warnings.push("Anime data is unavailable.");
   }

   if (mangaResult.status === "rejected") {
      console.error(mangaResult.reason);

      warnings.push("Manga and light novel data could not be loaded.");
   } else if (mangaResult.value) {
      mangaEntries = mangaResult.value.filter((entry) => entry.kind === "manga");
      lightNovelEntries = mangaResult.value.filter((entry) => entry.kind === "light-novel");
   } else {
      warnings.push("Manga and light novel data is unavailable.");
   }

   if (vndbResult.status === "rejected") {
      console.error(vndbResult.reason);

      warnings.push("Visual novel data could not be loaded.");
   } else if (vndbResult.value) {
      vnEntries = vndbResult.value.entries;

      vndbProfileUrl = `https://vndb.org/${vndbResult.value.user.id}`;
   } else {
      warnings.push("Visual novel data is unavailable.");
   }

   if (listenbrainzResult.status === "rejected") {
      console.error(listenbrainzResult.reason);

      warnings.push("ListenBrainz data could not be loaded.");
   } else if (listenbrainzResult.value) {
      music = listenbrainzResult.value;
   }

   const { media, incomplete } = await resolveMediaDetails({
      urls: featuredMediaUrls,
      entries: [...animeEntries, ...mangaEntries, ...lightNovelEntries, ...vnEntries],
      malClientId,
      malAvailable:
         animeResult.status === "fulfilled" &&
         animeResult.value !== null &&
         mangaResult.status === "fulfilled" &&
         mangaResult.value !== null,
      vndbAvailable: vndbResult.status === "fulfilled" && vndbResult.value !== null,
      fetcher: fetch,
   });
   if (incomplete) warnings.push("Some title details could not be loaded.");

   const response: InterestsResponse = {
      version: 7,

      generatedAt: new Date().toISOString(),

      anime: malUsername
         ? aggregateInterests({
              kind: "anime",
              source: "mal",
              sourceLabel: "MyAnimeList",
              profileUrl: malProfileUrl,
              entries: animeEntries,
              top: 6,
           })
         : emptyInterestCollection("anime", "mal", "MyAnimeList", ""),

      manga: malUsername
         ? aggregateInterests({
              kind: "manga",
              source: "mal",
              sourceLabel: "MyAnimeList",
              profileUrl: malProfileUrl,
              entries: mangaEntries,
              top: 6,
           })
         : emptyInterestCollection("manga", "mal", "MyAnimeList", ""),

      lightNovels: aggregateInterests({
         kind: "light-novel",
         source: "mal",
         sourceLabel: "MyAnimeList",
         profileUrl: malProfileUrl,
         entries: lightNovelEntries,
         top: 6,
      }),

      visualNovels: vndbUser
         ? aggregateInterests({
              kind: "visual-novel",
              source: "vndb",
              sourceLabel: "VNDB",
              profileUrl: vndbProfileUrl,
              entries: vnEntries,
              top: 8,
           })
         : emptyInterestCollection("visual-novel", "vndb", "VNDB", ""),
      music,
      media,
      warnings,
   };

   setHeaders({
      "cache-control": [
         "public",
         "max-age=0",
         music.tracks.length ? "s-maxage=21600" : "s-maxage=300",
         music.tracks.length ? "stale-while-revalidate=86400" : "stale-while-revalidate=60",
      ].join(", "),
   });

   return Response.json(response);
};
