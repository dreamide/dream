# Reach a Host through Cloudflare Tunnel

Use a persistent tunnel and a stable HTTPS hostname you control. The operator
runs the connector. Dream never needs its tunnel token.

1. Follow Cloudflare's [tunnel setup](https://developers.cloudflare.com/tunnel/get-started/)
   on the Host computer. Publish a dedicated hostname such as
   `dream.example.com` with service URL `http://127.0.0.1:5410`. Preserve the
   public Host header. Use a different hostname and tunnel for each Host.
2. Forward the entire API including WebSocket upgrades. Bypass caching for
   `/api/*`. Disable buffering or transformations that interrupt event
   streams. A browser challenge or interactive login on this route prevents
   native device pairing. Keep the local operator API private.
3. Use the [existing data and identity](desktop-connections.md#share-a-mac-studios-existing-history-with-a-macbook)
   and add these arguments to that Host's startup command.

   ```sh
   --remote-port 5410 --remote-origin https://dream.example.com
   ```

4. Run `dream-host remote check` with the same `--home` as the running
   service. The Host checks that its public descriptor reports its own ID.
   The desktop verifies the signed identity during connection. Run
   `dream-host pair` with the same `--home`. On the other desktop, choose
   **Settings → Advanced → Host → External**, enter the HTTPS origin and
   choose **Save and restart**. Enter the code in the native prompt after
   restart.

If the check fails, compare the hostname, proxy target, port and Host ID.
Check for a second connector pointing at a different database. Test
`/api/remote/descriptor` through the proxy. A 404 at the site root is
expected because the Host serves an API. Remove the startup options and
restart the Host to disable direct access. Stop the connector and remove
its published route separately.
