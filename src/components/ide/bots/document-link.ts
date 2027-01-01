/**
 * Where a link in the Project file `file` leads: another file as its path in
 * the Project, a web address as it is. Null for a link within the document,
 * one out of the Project, or one of a kind Dream does not open.
 */
export const resolveDocumentLink = (href: string | undefined, file: string) => {
  const link = href?.trim();
  if (!link || link.startsWith("#")) return null;
  if (/^(?:https?|mailto):/i.test(link)) return link;
  if (/^[a-z][a-z0-9+.-]*:/i.test(link) || /^[/\\]/.test(link)) return null;

  const path = file.split("/").slice(0, -1);
  for (const segment of link.split(/[?#]/, 1)[0].split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") path.push(segment);
    else if (path.pop() === undefined) return null;
  }
  return path.length > 0 ? path.join("/") : null;
};
