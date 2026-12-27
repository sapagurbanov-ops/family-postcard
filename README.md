# 💌 Family Postcard

Tiny free family chat for far-apart families. One link, no account —
end-to-end encrypted text and small photos that work on slow internet,
internet-cafe computers, and old phones.

Built by Papa Sapa ([FreeForYall](https://freeforyall.org/postcard/)) so he
can talk to his dad and sister in Ashgabat without prepaid calling cards
eating money. Free for every family separated by distance.

## How it works

- **Create a chat** → you get a link. The link carries the room code and the
  encryption key in the URL fragment (`#...`), which browsers never send to
  the server. **The link is the key** — share it only with family.
- Messages are encrypted on the sender's device (WebCrypto AES-GCM).
- **Live mode:** when both sides are online, browsers try a direct
  phone-to-phone connection (WebRTC data channel; signaling rides the
  encrypted mailbox).
- **Mailbox mode:** when family is offline, the scrambled message waits in a
  tiny mailbox (Cloudflare KV) for up to **7 days**, then expires — sooner
  when picked up (delete-on-ack). The server stores only ciphertext under a
  hashed room id (`SHA-256(code:key)`); it cannot read messages or names.
- Photos are shrunk on the phone first (max 800px, target ~110 KB) with the
  size shown before sending. Text is capped at 4,000 characters.
- No accounts, no phone numbers, no public directory. History lives only on
  each device. Block/leave/delete-waiting-messages are built in.

Honest limits: some networks block direct phone-to-phone links (mailbox
still works, a little slower). No video calls yet — text and photos first.

## Host your own free (Cloudflare Pages, ~10 minutes)

1. Create a free [Cloudflare](https://dash.cloudflare.com) account.
2. Workers & Pages → Create → Pages → Upload assets. Name your project.
3. Zip the contents of `public/` in this repo and upload. (Swap the footer
   text/images in `public/postcard/index.html` for your own, and remove the
   `feedback.js` script tag unless you run the FreeForYall feedback worker.)
4. Storage & Databases → KV → Create namespace (any name, e.g. `postcard`).
5. Your Pages project → Settings → Bindings → add KV namespace binding:
   variable name **`COUNTER`** → your namespace. Redeploy (upload again).
6. Open `https://your-project.pages.dev/postcard/` — create a chat, send
   the link to family. Done. Optional: attach your own domain in the
   project's Custom domains tab.

Free-tier fit: a family conversation is kilobytes. KV free tier (100k
reads/day, 1k writes/day) covers many families; the worker enforces size
caps and per-room/global hourly rate limits to stay inside it.

## Develop / test

```sh
node --check public/postcard/app.js
node tools/test_postcard.mjs   # crypto, link/code, shrink plan, mailbox API
```

Note: the test imports the full FreeForYall worker path in the original
repo; in this package, point its worker import at
`../public/_worker.js` and drop the stats-tool test if you don't run the
feedback API.

## Security notes

- Anyone with the full link can read/write that chat. Treat it like a house
  key. "Delete waiting messages" wipes the mailbox for the room.
- The mailbox operator (you, if you host) sees ciphertext, hashed room ids,
  timing, and sizes — not content or names. Cloudflare's own edge logs are
  subject to Cloudflare's policies.
- This is a family tool, not a whistleblower tool. For high-risk
  communication use a dedicated audited messenger.

## License

MIT — see [LICENSE](LICENSE). Use it, fork it, host it for your family,
school, church, or community. If it helps your family stay close, that was
the whole point. 💛
