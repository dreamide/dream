import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AntigravityIcon, GrokIcon } from "./provider-icons";

const extractIds = (markup: string) =>
  [...markup.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);

const extractUrlRefs = (markup: string) =>
  [...markup.matchAll(/\burl\(#([^)]+)\)/g)].map((match) => match[1]);

describe("provider icons", () => {
  it("scopes AntigravityIcon mask and filter ids per rendered instance", () => {
    const markup = renderToStaticMarkup(
      createElement(
        Fragment,
        null,
        createElement(AntigravityIcon),
        createElement(AntigravityIcon),
      ),
    );

    const ids = extractIds(markup);
    const refs = extractUrlRefs(markup);

    expect(ids.length).toBeGreaterThan(0);
    expect(refs.length).toBeGreaterThan(0);
    // Every rendered instance must have distinct DOM ids so a hidden icon
    // earlier in the document cannot break url(#...) mask/filter resolution.
    expect(new Set(ids).size).toBe(ids.length);

    const idSet = new Set(ids);
    for (const ref of refs) {
      expect(idSet.has(ref)).toBe(true);
    }
  });

  it("does not emit duplicate ids from GrokIcon", () => {
    const markup = renderToStaticMarkup(
      createElement(
        Fragment,
        null,
        createElement(GrokIcon),
        createElement(GrokIcon),
      ),
    );

    expect(extractIds(markup)).toEqual([]);
  });
});
