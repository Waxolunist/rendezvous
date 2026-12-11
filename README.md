# rendezvous

Pairs two WebRTC peers that cannot find each other directly, such as two phones
on different networks. One peer, the host, leaves its offer and gets a
six-character code. The other types the code, takes the offer and leaves an
answer. The host collects the answer and the session is dropped.

It only carries those two blobs, never the traffic between the peers, and it
knows nothing about the application using it.

## API

| Request | Response |
|---|---|
| `POST /session` `{offer}` | `201 {code, expiresInMs}` |
| `GET /session/:code` | `200 {offer}` |
| `POST /session/:code/answer` `{answer}` | `204` |
| `GET /session/:code/answer` | `200 {answer}`, or `204` while there is none |
| `GET /health` | `200 {ok, sessions}` |

Errors are `{error}` with status `400` (bad body), `404` (unknown or expired
code), `405`, `413` (body too large), `429` (rate limit) or `503` (at capacity).

- `offer` and `answer` are opaque strings. There is no channel for later ICE
  candidates, so gather them completely before sending either.
- The host polls for the answer. Collecting it deletes the session.
- Codes have no `O`/`0` or `I`/`1`, because they get read aloud.
- Sessions are only in memory: a restart drops the pairings in progress.
- There are no CORS headers, so browsers can only call it from the same origin.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | Port to listen on |
| `SESSION_TTL_MS` | `600000` | How long a code is valid |
| `MAX_SESSIONS` | `5000` | Open sessions before `503` |
| `MAX_BODY_BYTES` | `65536` | Largest request body |
| `RATE_LIMIT_PER_MINUTE` | `240` | Requests per client address and minute |
| `TRUSTED_PROXY_HOPS` | `0` | Reverse proxies in front of the service |

### Behind a reverse proxy

Set `TRUSTED_PROXY_HOPS` to the number of proxies in front of the service.
Otherwise every client has the proxy's address and they all share one rate
limit. With `1` the client is the last address in `X-Forwarded-For`, the one
the proxy added itself; addresses a client puts there are ignored.

Leave it at `0` if clients can reach the service directly, as they could then
choose their own address.

Peers in one household or behind carrier-grade NAT share an address. A host
polling every 1.5 seconds makes 40 requests a minute, so the default leaves room
for about six of them.

The service speaks plain HTTP. Put a proxy that terminates TLS in front of it.

## Development

Needs Node.js 22 or newer and has no dependencies.

```bash
make lint test
npm start
```

## Image and release

```bash
git tag -a v1.0.1 -m "v1.0.1"
git push origin v1.0.1
make image push REGISTRY=<host>
```

On a clean release tag the image is `rendezvous:<version>`, otherwise
`rendezvous:<commit>`. `make push` refuses uncommitted changes. `make image` runs
the tests first and builds for `linux/amd64`; set `PLATFORM` for another one.
Keep `version` in `package.json` the same as the tag.

## License

[MIT](LICENSE)
