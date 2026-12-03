import type { MusicCollection, MusicTrack } from "../types";
import { REQUEST_TIMEOUT_MS } from "../util";

const PAGE_SIZE = 1000;
const THIRTY_DAYS_SECONDS = 30 * 24 * 60 * 60;

type Listen = {
   listened_at: number;
   track_metadata: {
      track_name: string;
      artist_name: string;
   };
};

type ListensResponse = {
   payload?: { listens?: Listen[] };
   error?: string;
};

function cleanTrackTitle(title: string, artist: string) {
   const escapedArtist = artist.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

   let cleaned = title.trim();

   /*
    * Remove artist prefixes such as:
    *
    * Porter Robinson - Cheerleader
    * Porter Robinson – Cheerleader
    * Porter Robinson: Cheerleader
    */
   const artistPrefix = new RegExp(`^${escapedArtist}\\s*[-–—:]\\s*`, "i");

   cleaned = cleaned.replace(artistPrefix, "");

   /*
    * Common YouTube metadata when it appears
    * inside brackets.
    *
    * Examples:
    * (Official Video)
    * [Official Audio]
    * (Lyric Video)
    * [MV]
    * 【Official Music Video】
    */
   const bracketedJunk =
      /\s*(?:\(|\[|【)\s*(?:official\s+)?(?:music\s+video|video|audio|lyric\s+video|lyrics?|visualizer|mv|m\/v|pv)\s*(?:\)|\]|】)\s*/gi;

   cleaned = cleaned.replace(bracketedJunk, " ");

   /*
    * Same metadata when somebody puts it
    * naked at the end of the title.
    *
    * Cheerleader - Official Music Video
    * Cheerleader | Lyrics
    */
   const trailingJunk =
      /\s*(?:[-–—|:]\s*)?(?:official\s+)?(?:music\s+video|video|audio|lyric\s+video|lyrics?|visualizer|mv|m\/v|pv)\s*$/i;

   cleaned = cleaned.replace(trailingJunk, "");

   /*
    * Clean up whitespace and any separator
    * accidentally left dangling at the end.
    */
   cleaned = cleaned
      .replace(/\s{2,}/g, " ")
      .replace(/\s*[-–—|:]\s*$/, "")
      .trim();

   /*
    * Safety fallback in case an extremely
    * cursed YouTube title gets completely
    * stripped.
    */
   return cleaned || title.trim();
}

export async function fetchListenBrainzTopTracks(
   username: string,
   fetcher: typeof fetch
): Promise<MusicCollection> {
   const now = Math.floor(Date.now() / 1000);
   const cutoff = now - THIRTY_DAYS_SECONDS;
   const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
   const tracks = new Map<string, MusicTrack>();
   let maxTimestamp = now + 1;

   while (maxTimestamp > cutoff) {
      const params = new URLSearchParams({
         count: String(PAGE_SIZE),
         max_ts: String(maxTimestamp),
      });
      const response = await fetcher(
         `https://api.listenbrainz.org/1/user/${encodeURIComponent(username)}/listens?${params}`,
         {
            headers: {
               Accept: "application/json",
               "User-Agent": "screepai/1.0 (https://screepai.moe)",
            },
            signal,
         }
      );
      if (!response.ok) {
         throw new Error(`ListenBrainz returned HTTP ${response.status}`);
      }
      const data = (await response.json()) as ListensResponse;
      const listens = data.payload?.listens;
      if (!Array.isArray(listens)) {
         throw new Error(data.error || "ListenBrainz returned an invalid listening history.");
      }
      if (!listens.length) break;

      const oldestTimestamp = listens[listens.length - 1].listened_at;
      if (!Number.isInteger(oldestTimestamp) || oldestTimestamp >= maxTimestamp) {
         throw new Error("ListenBrainz listening history did not advance.");
      }
      const hasMore = listens.length === PAGE_SIZE && oldestTimestamp > cutoff;
      // Re-fetch the boundary second so plays sharing its timestamp cannot be split across pages.
      const nextTimestamp = oldestTimestamp + 1;
      if (hasMore && nextTimestamp >= maxTimestamp) {
         throw new Error("ListenBrainz returned too many listens at the same timestamp.");
      }

      for (const listen of listens) {
         if (listen.listened_at <= cutoff || listen.listened_at > now) continue;
         if (hasMore && listen.listened_at === oldestTimestamp) continue;
         const metadata = listen.track_metadata;
         const artist = metadata.artist_name.trim();
         const title = metadata.track_name.trim();
         const key = JSON.stringify([artist.toLowerCase(), title.toLowerCase()]);
         const track = tracks.get(key);
         if (track) {
            track.playcount++;
         } else {
            const query = new URLSearchParams({
               query: `recording:${JSON.stringify(title)} AND artist:${JSON.stringify(artist)}`,
               type: "recording",
            });
            tracks.set(key, {
               name: cleanTrackTitle(title, artist),
               artist,
               url: `https://musicbrainz.org/search?${query}`,
               playcount: 1,
            });
         }
      }
      if (!hasMore) break;
      maxTimestamp = nextTimestamp;
   }

   return {
      source: "listenbrainz",
      sourceLabel: "ListenBrainz",
      profileUrl: `https://listenbrainz.org/user/${encodeURIComponent(username)}/`,
      period: "1month",
      tracks: [...tracks.values()].sort((a, b) => b.playcount - a.playcount).slice(0, 5),
   };
}
