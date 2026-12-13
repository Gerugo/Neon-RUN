# NEON RUN SURVIVOR

3rd-person solar aerospace runner featuring a hybrid Canvas2D + WebGL2 HDR rendering pipeline (Dual Kawase Bloom, Radiance Cascades 2D GI, and AgX Filmic Tone Mapping), tactical flight gates, 5 campaign sectors + scaling Endless mode, 4 hangar ships, procedural Web Audio synthwave/SFX, and YouTube Playables SDK v1 integration.

## Run Locally

**Prerequisites:** Node.js 22+

1. Install dependencies:
   `npm install`
2. Run development server:
   `npm run dev`
3. Run checks & build:
   `npm run lint`
   `npm test`
   `npm run build`

## Deployment (GitHub Pages)

- **Live URL:** https://gerugo.github.io/Neon-RUN/
- Pushes to `main` automatically run `npm run lint`, `npm test`, and `npm run build`, then publish `./dist` to GitHub Pages via [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml).
