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

## Example conversation

Anna hosts, Ben joins. The SDPs are shortened; real ones are a few kilobytes.

**1. Anna's app** creates an offer, gathers its ICE candidates and publishes it:

```http
POST /session
{"offer": "v=0 (Anna's SDP)"}

201 Created
{"code": "K7WMPX", "expiresInMs": 600000}
```

It shows the code, and Anna reads it out to Ben: "K, 7, W, M, P, X".

**2. Anna's app** asks for the answer every 1.5 seconds. Ben is still typing:

```http
GET /session/K7WMPX/answer

204 No Content
```

**3. Ben's app** fetches the offer behind the code:

```http
GET /session/K7WMPX

200 OK
{"offer": "v=0 (Anna's SDP)"}
```

**4. Ben's app** creates an answer to it, gathers its own ICE candidates and leaves
the answer:

```http
POST /session/K7WMPX/answer
{"answer": "v=0 (Ben's SDP)"}

204 No Content
```

**5. Anna's app** polls again and gets it:

```http
GET /session/K7WMPX/answer

200 OK
{"answer": "v=0 (Ben's SDP)"}
```

Both apps now have each other's SDP and connect directly, or through a TURN server
if they can't. The session is gone, so the code no longer works:

```http
GET /session/K7WMPX

404 Not Found
{"error": "no such session"}
```

The same `404` tells Ben that he mistyped the code or that it expired.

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
