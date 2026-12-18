# Public demo

The demo lets visitors explore the 3D office, move the camera and inspect four fictional bots
and their sample tasks. The original Pages project was removed and the demo can be previewed locally.

The demo uses its own browser entry point and the repository's default office layout. Vite's
demo mode skips local dotenv files and builds static assets into `dist-demo/`. The demo
starts without Fastify, OpenMausBot, SQLite or the local workspace. Cloudflare Pages serves
those static files directly.

## Build, preview and publish

```sh
npm ci
npm run build:demo
npx vite preview --mode demo --strictPort --port 4187
```

The local preview is available at <http://127.0.0.1:4187>. If a public demo is needed later,
create a dedicated Cloudflare Pages project and upload `dist-demo/`. Replace `example-demo`
with the Pages project name.

```sh
npx wrangler --cwd dist-demo pages deploy . --project-name example-demo --branch main
```

Run `npm run check` and the office browser suite before publishing changes to the shared scene.
In the demo, select a bot, confirm its sample task appears, and try the camera controls at
desktop and mobile widths. Browser requests should stay on the demo origin and load static
assets only. Rendering the office requires WebGL.

The initial release passed all 158 unit tests, the three office browser tests and a production
browser check at 1440px and 390px. In both production sessions, the canvas rendered, all four
sample bots appeared, selecting a bot opened its task, and the browser made zero API requests.
