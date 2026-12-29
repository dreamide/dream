const mapNameStatusCode = (code) => {
  switch (code?.[0]) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    default:
      return "modified";
  }
};

// Paths in Git's -z format are literal. Only the first two tabs are
// separators in numstat. Renames and copies carry two separate paths.
export function* nameStatusRecords(output) {
  const fields = (output ?? "").split("\0");
  for (let i = 0; i < fields.length; ) {
    const code = fields[i++];
    if (!code) continue;
    const status = mapNameStatusCode(code);
    const previousPath =
      status === "renamed" || status === "copied" ? fields[i++] || null : null;
    const path = fields[i++];
    if (path) yield { path, previousPath, status };
  }
}

export function* numstatRecords(output) {
  const fields = (output ?? "").split("\0");
  for (let i = 0; i < fields.length; ) {
    const token = fields[i++];
    if (!token) continue;
    const [added, removed, ...parts] = token.split("\t");
    let path = parts.join("\t");
    if (!path) {
      i++; // previous path
      path = fields[i++];
    }
    if (!path) continue;
    yield {
      path,
      binary: added === "-" || removed === "-",
      addedLines: Number.parseInt(added, 10) || 0,
      removedLines: Number.parseInt(removed, 10) || 0,
    };
  }
}
