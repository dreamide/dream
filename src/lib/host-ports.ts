import { isClientLocalUrl } from "@dream/desktop-shared/preview-url.js";
import { getDesktopApi } from "./electron";
export const blockedPreview = (url: string) =>
  Boolean(getDesktopApi()?.externalOrigin && isClientLocalUrl(url));
export const BLOCKED_PREVIEW = "Open this preview on the Host computer.";
export const toLoadableUrl = async (url: string) => {
  if (blockedPreview(url)) throw new Error(BLOCKED_PREVIEW);
  return url;
};
