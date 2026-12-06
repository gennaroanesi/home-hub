// Which photos are in an album, for every surface (web, phone, Janet, the
// API): adding skips photos already in it, removing clears the album's cover
// when the cover was one of them. Deleting photos or albums is delete_photos
// / delete_album (lib/ops/deletes.ts).

import { z } from "zod/v4";
import { listAllPages } from "../list-all";
import { photosToAdd } from "../photos";
import { OpError, defineOp } from "./define";

/* eslint-disable @typescript-eslint/no-explicit-any */

export const setAlbumPhotos = defineOp({
  name: "set_album_photos",
  domain: "photos",
  access: "write",
  description: "Add photos to an album and / or take them out of it (the photos stay in the library). Photos already in it aren't added twice.",
  input: z.object({
    albumId: z.string(),
    add: z.array(z.string()).optional().describe("Photo ids to add"),
    remove: z.array(z.string()).optional().describe("Photo ids to take out"),
  }),
  output: z.object({ added: z.number(), removed: z.number(), coverCleared: z.boolean() }),
  async run(ctx, { albumId, add = [], remove = [] }) {
    const M = ctx.client.models;
    const { data: album } = await M.homeAlbum.get({ id: albumId });
    if (!album) throw new OpError(`No album ${albumId}`);
    const joins = await listAllPages<any>(M.homeAlbumPhoto, { filter: { albumId: { eq: albumId } } });
    const gone = new Set(remove);
    let removed = 0;
    for (const j of joins.filter((j) => gone.has(j.photoId))) {
      const r = await M.homeAlbumPhoto.delete({ id: j.id });
      if (r.errors?.length) throw new Error(r.errors[0].message);
      removed++;
    }
    let added = 0;
    for (const photoId of photosToAdd(albumId, add.filter((id) => !gone.has(id)), joins)) {
      const r = await M.homeAlbumPhoto.create({ albumId, photoId, sortOrder: 0 });
      if (r.errors?.length) throw new Error(r.errors[0].message);
      added++;
    }
    const coverCleared = !!album.coverPhotoId && gone.has(album.coverPhotoId);
    if (coverCleared) await M.homeAlbum.update({ id: albumId, coverPhotoId: null });
    return { added, removed, coverCleared };
  },
});

export const albumOps = [setAlbumPhotos] as const;
