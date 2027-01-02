import { isImageFile } from "@dream/protocol/image-files.js";
import {
  apiClient,
  fetchApiBlob,
  getProjectFileRawUrl,
} from "@/lib/api-client";

export const COLLECTION_FILE_LIMIT = 5000;

/** A stable cover from the start of the folder, without statting every file
 * for newest-first order. Look further only if other files fill the sample. */
export async function loadCollectionCover(projectPath: string) {
  const list = (maxResults: number) =>
    apiClient.projectFiles({
      directory: ".",
      maxResults,
      order: "path",
      projectPath,
    });
  const sampleSize = 24;
  const { files } = await list(sampleSize);
  let file = files.find(isImageFile);
  if (!file && files.length === sampleSize)
    file = (await list(COLLECTION_FILE_LIMIT)).files.find(isImageFile);
  if (!file) return null;

  // Keep just the thumbnail in the resource cache, never the original blob.
  const blob = await fetchApiBlob(getProjectFileRawUrl(projectPath, file));
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 320;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Unable to draw the collection cover.");
    const scale = Math.max(
      canvas.width / bitmap.width,
      canvas.height / bitmap.height,
    );
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    ctx.drawImage(
      bitmap,
      (canvas.width - width) / 2,
      (canvas.height - height) / 2,
      width,
      height,
    );
    return canvas.toDataURL("image/webp", 0.8);
  } finally {
    bitmap.close();
  }
}
