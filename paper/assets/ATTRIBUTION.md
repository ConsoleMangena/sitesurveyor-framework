# Cover asset provenance

The cover of `framework.pdf` uses four marks. Three belong to the project or its author;
one is a third-party mark (Solana), reproduced unaltered.

## SiteSurveyor logo — `logo-cover.png`

Project asset. The original `logo.png` is preserved byte-for-byte; `logo-cover.png` is the
512 × 512 RGB copy flattened onto the cover's warm-white background (`#FAF8F4`) so the
cover needs no alpha compositing.

## Eineva Labs mark — `eineva-labs-lockup.png`

Author's own affiliation mark, supplied by the author on 1 January 2027 as a 1024 × 1024
JPEG (`assets/eineva-labs-original.jpg`, SHA-256
`fefa4ea3f52d3fa0301ac4937c6f85cbc2c2376693e463ea9645ec3833cc2207`).

Three derived files, all flattened onto the page colour `#FAF8F4` so the cover shows no
white box:

| File | Content | SHA-256 |
| --- | --- | --- |
| `eineva-labs-logo.png` | Full lockup, symbol over wordmark over tagline | `d8087c01…d00e157` |
| `eineva-labs-lockup.png` | Symbol over wordmark, tagline trimmed off — the version the cover uses | `4f937b07…b4562` |
| `eineva-labs-symbol.png` | The device alone, for small inline use | `487e8dcd…3109cef1` |

The cover sets the wordmark cut at 15 mm tall (13.6 mm wide), the same height as the
masthead's SiteSurveyor mark, so the two marks bracket the page at one size. At that
height EINEVA prints near 7 pt and the small LABS line near 4 pt; the tagline would fall
near 1 pt, which is why the tagline-free cut is the one on the cover and the full lockup
is kept for any larger reproduction. The cover's 7 pt floor applies to the labels it
sets itself, not to this artwork. Nothing is recoloured, skewed or redrawn: the mark is
trimmed of surrounding background only and flattened onto the page colour.

## Solana logomark — `solana-logomark.png`, `solana-logomark-white.png`

Source: the official Solana gradient logomark published by the Solana Foundation at
<https://solana.com/branding> (`https://solana.com/src/img/branding/solanaLogoMark.svg`),
retrieved 1 January 2027.

- The vector master is kept at `assets/solana-logomark-official.svg`
  (SHA-256 `3d3401109aa061dec40a8659f1847817a8e647f98de1e65e76e86a95bbe1f08a`).
- The PNGs are that file rendered by `resvg` at 900 px and 700 px wide, with the page or
  panel background baked in. Nothing is recoloured, skewed, cropped, outlined, or blurred.
- Placement follows the Foundation's rules: the mark is separated from other marks and
  text (clear of the SiteSurveyor logo and of the survey diagram's labels), its aspect
  ratio is unchanged, and no lockup combines it with another name or logo.
- The cover names the platform in the panel heading ("Public Solana") and prints no
  trademark line: the author asked for a text-free cover, so the mark stands alone as the
  identifier. If the cover later gains a caption or footer, restore the Foundation's
  trademark sentence rather than inventing a lockup.

## ORCID iD icon — `orcid-icon.png`

Source: the ORCID iD icon published at <https://orcid.org/assets/vectors/orcid.logo.icon.svg>,
retrieved 1 January 2027, rendered at 384 px wide on the cover background. The vector master
is kept at `assets/orcid-icon-official.svg` (SHA-256
`195be086656233fc1a0089086d9190d28dc6abce39c2290612d1893233e1f166`). It marks the author's
ORCID iD, as ORCID's display guidelines require.

## Rebuilding

```sh
resvg --width 900 --background '#FAF8F4' assets/solana-logomark-official.svg assets/solana-logomark.png
resvg --width 700 --background '#FFFFFF' assets/solana-logomark-official.svg assets/solana-logomark-white.png
resvg --width 384 --background '#FAF8F4' assets/orcid-icon-official.svg assets/orcid-icon.png
```
