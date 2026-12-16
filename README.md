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

Anna hosts, Ben joins. Offer and answer are texts in the SDP format (Session
Description Protocol). They are shortened here; a real one is [about a kilobyte](#what-an-offer-and-an-answer-look-like).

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

Both apps now have each other's SDP and connect directly, or through a [TURN server](#stun-and-turn)
if they can't. The session is gone, so the code no longer works:

```http
GET /session/K7WMPX

404 Not Found
{"error": "no such session"}
```

The same `404` tells Ben that he mistyped the code or that it expired.

## How the peers find each other

WebRTC connects two peers directly, but each has to know the other's addresses and
encryption key first. WebRTC leaves it to the application to exchange them. That is
called signalling, and it is all this service does.

The code is not an address. It is the number of a locker on this server, which both
apps can already reach:

1. Anna's app puts her contact details, the offer, into a locker. The server picks
   the number.
2. Anna tells Ben the number, outside the app.
3. Ben's app takes the offer out of that locker and puts his own contact details, the
   answer, into it.
4. Anna's app collects the answer, and the locker is cleared.

Now each app has a list of addresses where the other may be reachable, and this
service is no longer involved:

1. Both send test packets to all of the other's addresses at about the same time.
   Routers block unexpected packets but let replies in, so sending outwards often
   opens the way for the other side.
2. The best route that works is used: the local network, then the public addresses,
   then the TURN relay.
3. Each peer checks the other's key against the fingerprint from the locker, and the
   encrypted connection is up.

Whoever enters the code first can take the other peer's place, which is why codes
expire and requests are limited. The server itself has to be trusted too: it could
replace the fingerprints on the way.

## What an offer and an answer look like

Both are text in the SDP format, the Session Description Protocol
([RFC 8866](https://www.rfc-editor.org/rfc/rfc8866)). Despite the name it only
describes a connection, one `key=value` per line, and sends nothing itself. The WebRTC
library creates the text and the application passes it on. This is an offer for a data channel, with made-up values and without a
few lines that don't matter here:

```
v=0
o=- 2002439896708447736 2 IN IP4 127.0.0.1
m=application 49197 UDP/DTLS/SCTP webrtc-datachannel
a=candidate:1 1 udp 2113937151 192.168.1.23 53931 typ host
a=candidate:2 1 udp 1677729535 203.0.113.7 62000 typ srflx raddr 192.168.1.23 rport 53931
a=candidate:3 1 udp 50339839 198.51.100.5 49197 typ relay raddr 203.0.113.7 rport 62000
a=ice-ufrag:rmQQ
a=ice-pwd:lM8hj2e27rRIwKY9J7G3TcaR
a=fingerprint:sha-256 ED:28:AB:7F:59:57:...:AC:0B:58
a=setup:actpass
a=sctp-port:5000
```

| Line | Meaning |
|---|---|
| `m=application` | What is connected: a data channel. Audio and video have lines of their own |
| `candidate … typ host` | The peer's address in its own network. Browsers may replace it with a random `.local` name |
| `candidate … typ srflx` | Its public address, learned from the STUN server |
| `candidate … typ relay` | An address on the TURN server that forwards to this peer |
| `ice-ufrag`, `ice-pwd` | Name and password for the test packets, new for every connection |
| `fingerprint` | Hash of the certificate the peer encrypts with |
| `setup` | Who starts the encryption. The offer says `actpass`, either is fine |

The number before each address is its priority: direct routes come before the relay.

The answer looks the same, with Ben's addresses, password and fingerprint. The main
difference is `a=setup:active`: Ben's side starts the encryption.

## STUN and TURN

A peer needs a second server to fill in the last two kinds of address:

- **STUN** tells a peer its own public address. It is asked once and carries no
  traffic.
- **TURN** lends a peer an address on the server and relays all traffic through it. It
  is the fallback when no direct route works, which is common in mobile networks. The
  relay only sees encrypted data.

Neither talks to this service. The app gets their addresses in its WebRTC
configuration, the library asks them while it gathers candidates, and what they
return ends up in the offer or answer. If the connection then runs through TURN,
nothing else in the app changes.

### Recommended image

[`coturn/coturn`](https://hub.docker.com/r/coturn/coturn) is STUN and TURN in one
server. It is open source, widely used and built for `amd64` and `arm64`. Pin a
version instead of using `latest`:

```yaml
services:
  coturn:
    image: coturn/coturn:4.19.2
    network_mode: host
    volumes:
      - ./turnserver.conf:/etc/coturn/turnserver.conf:ro
    command: ["-c", "/etc/coturn/turnserver.conf", "--log-file=stdout"]
    restart: unless-stopped
```

It uses the host's network because every relayed connection needs a port of its own
from the range below.

`turnserver.conf`:

```
listening-port=3478
realm=turn.example.com
fingerprint
lt-cred-mech
user=game:change-me
min-port=49152
max-port=49200
no-multicast-peers
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
```

- Open port `3478` (UDP and TCP) and `49152-49200` (UDP) in the firewall.
- Behind NAT, add `external-ip=<public address>`, otherwise the relay candidates carry
  an address nobody can reach.
- Keep the `denied-peer-ip` lines. Without them, anyone with the password can reach
  your private network through the relay.
- The password ships inside the app, so anyone can extract it. For a public app use
  coturn's `use-auth-secret` with credentials that expire after a while.
- Some networks block everything but TLS. For those, add a certificate and a
  `turns:` URL.

### In the app

This is a complete client for both sides. It runs in browsers, and the same calls
exist in `react-native-webrtc`:

```js
const RENDEZVOUS = 'https://rendezvous.example.com';
const config = {
  iceServers: [
    { urls: 'stun:turn.example.com:3478' },
    { urls: 'turn:turn.example.com:3478', username: 'game', credential: 'change-me' },
  ],
};

async function localSdp(pc) {
  await pc.setLocalDescription();
  while (pc.iceGatheringState !== 'complete') {
    await new Promise(resolve => pc.addEventListener('icegatheringstatechange', resolve, { once: true }));
  }
  return pc.localDescription.sdp;
}

async function post(path, body) {
  const response = await fetch(RENDEZVOUS + path, { method: 'POST', body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`rendezvous answered ${response.status}`);
  return response;
}

async function host(showCode) {
  const pc = new RTCPeerConnection(config);
  const channel = pc.createDataChannel('game');
  const { code } = await (await post('/session', { offer: await localSdp(pc) })).json();
  showCode(code);

  let response;
  do {
    await new Promise(resolve => setTimeout(resolve, 1500));
    response = await fetch(`${RENDEZVOUS}/session/${code}/answer`);
  } while (response.status === 204);
  if (!response.ok) throw new Error(`rendezvous answered ${response.status}`);
  const { answer } = await response.json();
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  return channel;
}

async function join(code) {
  const pc = new RTCPeerConnection(config);
  const channel = new Promise(resolve => pc.addEventListener('datachannel', event => resolve(event.channel)));
  const response = await fetch(`${RENDEZVOUS}/session/${code}`);
  if (!response.ok) throw new Error(`rendezvous answered ${response.status}`);
  const { offer } = await response.json();
  await pc.setRemoteDescription({ type: 'offer', sdp: offer });
  await post(`/session/${code}/answer`, { answer: await localSdp(pc) });
  return channel;
}
```

`localSdp` waits until all candidates are gathered, because there is no way to send
more of them later. `host` and `join` return the data channel; wait for its `open`
event before sending.

To check that the relay works, add `iceTransportPolicy: 'relay'` to `config`. The
peers then only use TURN, and connecting fails if it is set up wrong.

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

GitHub Actions runs the same checks and the image build on every pull request,
push to `main` and `v*` tag.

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
