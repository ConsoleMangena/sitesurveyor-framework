# DNS: sitesurveyor.tech

Where each hostname goes, and why the zone holds no record for the engine.

| Hostname | Serves | Hosted by |
| --- | --- | --- |
| `sitesurveyor.tech` | the web app | Render static site (`render.yaml`), fronted by Render's own edge |
| `www.sitesurveyor.tech` | 301 → apex | Render, same service |

The apex points at Render's anycast address (`216.24.57.1`) and `www` is a CNAME
to the Render service. Neither has anything to do with the engine, which is a
Docker container on the analyst's own machine: the desktop shell publishes it on
`127.0.0.1` and the Sandbox page connects over loopback, so no public hostname
exists or is needed.

Email lives on the same name and is untouched by all of this:

```
MX   mx1.titan.email (10) · mx2.titan.email (20)
TXT  v=spf1 include:spf.titan.email ~all
TXT  v=DMARC1;p=none; …          (_dmarc)
TXT  google-site-verification=vMCO4Z…
```

## Why the engine is not on this domain

Two reasons:

1. **It is not reachable from the internet.** The desktop shell starts the
   engine container on a loopback port it picks per start and hands that port to
   the page; the browser build has no Sandbox at all. A record pointing at an
   engine would name a host that never answers, and `engine.sitesurveyor.tech`
   has never existed.
2. **An apex CNAME is not legal here.** A host that wants the apex asks for
   `CNAME @ → <target>`, and a CNAME cannot coexist with the MX/SPF/DMARC
   records above. Moving the website's apex would mean moving the nameservers
   to a provider that flattens CNAMEs at the apex (Cloudflare, free) — a
   nameserver change at the `.tech` registrar, with mail at stake. Not worth it
   while the frontend is happy on Render.

If that ever changes, the work is: a Cloudflare zone with the records above plus
`CNAME @` (DNS only), `www` proxied with a 301 rule, and whatever ownership TXT
record the new host asks for, then set `VITE_PUBLIC_APP_URL=https://sitesurveyor.tech`
and redeploy (it is a build arg, so the bundle must be rebuilt).

## Verifying after a deploy

```bash
curl -sI https://sitesurveyor.tech | head -5
curl -s -o /dev/null -w '%{http_code}\n' https://sitesurveyor.tech/workbench   # 200, not 404
```

`/workbench` answering 404 means the SPA rewrite is missing from the Render
service (`/*` → `/index.html`). The route itself is desktop-only, so a browser
build serves it and then sends the visitor home — 200 is the check, the page
behind it is what a desktop install opens.

Supabase → Auth → URL Configuration must list `https://sitesurveyor.tech` and
`https://sitesurveyor.tech/auth/callback`, or email confirmation and OAuth
sign-ins bounce.
