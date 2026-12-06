// A streamed response that ends when the credential it was sent to is
// revoked (host/auth/host-auth.js, `track`), on either listener.

/**
 * Wraps `response` so its body ends when `principal`'s session or App token
 * is revoked.
 * The host work behind it (a running turn) carries on: only this client's
 * view of it closes. An App token revoked while its read was answered (a
 * run read that waited) gets no answer.
 */
export const closableOnRevoke = (response, principal, auth) => {
  if (principal.kind === "app" && !auth.isActive(principal)) {
    response.body?.cancel().catch(() => undefined);
    return new Response("This token was revoked.", { status: 401 });
  }
  if (!response.body) return response;
  const reader = response.body.getReader();
  let controller = null;
  let untrack = () => {};
  const finish = () => {
    untrack();
    untrack = () => {};
  };
  const stream = new ReadableStream({
    start(streamController) {
      controller = streamController;
      untrack = auth.track(principal, () => {
        finish();
        controller.error(new Error("The session was revoked."));
        reader.cancel("revoked").catch(() => undefined);
      });
    },
    async pull(streamController) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          finish();
          streamController.close();
        } else {
          streamController.enqueue(value);
        }
      } catch (error) {
        finish();
        streamController.error(error);
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    },
  });
  return new Response(stream, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  });
};
