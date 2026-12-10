Place the provided original logo file here as `ai-earn-logo.png`.
The app references `/branding/ai-earn-logo.png` and keeps its aspect ratio.

## Studyweb3 logo

If supplying the original Studyweb3 logo, place it at:

`public/branding/studyweb3-logo.png`

Use the original artwork, ideally as a PNG with the longest edge at 512 px or
less and a file size under 200 KB. Preserve its existing background and alpha
channel, if any; do not stretch or redraw it. The uploaded 400 × 400 image was
JPEG data with a `.png` extension, so it was converted to PNG encoding while
preserving its decoded pixels. The public About page references
this static asset through `src/components/Studyweb3Logo.tsx`. Its responsive
image box uses `object-fit: contain` and Next.js image optimization.
