/** External Host paths and loopback URLs do not name resources on this desktop.
 * @param {string} value
 */
export function isClientLocalUrl(value) {
  const url = URL.parse(value);
  if (!url) return false;
  if (url.protocol === "file:") return true;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "0.0.0.0" ||
    host.startsWith("127.") ||
    host === "[::1]" ||
    host === "[::]" ||
    host.startsWith("[::ffff:7f")
  );
}
