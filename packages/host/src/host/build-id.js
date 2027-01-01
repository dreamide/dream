import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Compare the loaded daemon with the files a restart would load. Keep this
// separate from the persistent Host identity and its public key fingerprint.
export async function hostBuildId() {
  const hash = createHash("sha256");
  const roots = [
    fileURLToPath(new URL("../", import.meta.url)),
    path.dirname(
      fileURLToPath(import.meta.resolve("@dream/protocol/host-protocol.js")),
    ),
  ];
  for (const [index, root] of roots.entries()) {
    // AppImage and relocated installations can change absolute paths.
    hash.update(index === 0 ? "host" : "protocol");
    hash.update(await readFile(path.join(root, "../package.json")));
    const files = (await readdir(root, { recursive: true }))
      .filter(
        (file) =>
          /\.(?:[cm]?js|json|sql)$/.test(file) && !/\.test\./.test(file),
      )
      .map((file) => file.split(path.sep).join("/"))
      .sort();
    for (let i = 0; i < files.length; i += 16) {
      const batch = files.slice(i, i + 16);
      const contents = await Promise.all(
        batch.map((file) => readFile(path.join(root, file))),
      );
      for (const [index, file] of batch.entries()) {
        hash.update(file).update("\0").update(contents[index]).update("\0");
      }
    }
  }
  return hash.digest("hex");
}
