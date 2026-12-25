// Draws the text overlays listed in ./input.json as transparent text-<index>.png files in the current folder.
import { rmSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { GLYPH_BROWSER: browserExecutable } = process.env
// Without an explicit browser, Remotion would download one.
if (!browserExecutable || !isAbsolute(browserExecutable)) throw new Error('GLYPH_BROWSER must be an absolute path')

const work = process.cwd()
const { width, height, fps, states } = JSON.parse(await readFile(join(work, 'input.json'), 'utf8'))
if (!Array.isArray(states)) throw new Error('input.json needs a list of states')

if (states.length) {
  const temp = await mkdtemp(join(work, 'remotion-'))
  // Keeps the browser profile and Remotion's own temporary files inside the work folder.
  process.env.TMPDIR = temp
  // Remotion answers a signal by restarting its browser. Exiting stops the browser and the render.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => {
      process.once('exit', () => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }))
      process.exit(1)
    })
  }
  try {
    const { bundle } = await import('@remotion/bundler')
    const { renderFrames } = await import('@remotion/renderer')
    const here = fileURLToPath(new URL('.', import.meta.url))
    const serveUrl = await bundle({
      entryPoint: join(here, 'composition.jsx'),
      rootDir: here,
      outDir: join(temp, 'bundle'),
      enableCaching: false,
      rspack: true,
    })
    // Force a seek before the first capture. Frame zero can still show the empty composition during browser startup.
    const inputProps = { states: [{}, ...states] }
    await renderFrames({
      serveUrl,
      browserExecutable,
      inputProps,
      composition: {
        id: 'Overlay', width, height, fps, durationInFrames: states.length + 1, props: inputProps, defaultProps: {},
        defaultCodec: null, defaultOutName: null, defaultVideoImageFormat: null, defaultPixelFormat: null,
        defaultProResProfile: null, defaultSampleRate: null,
      },
      frameRange: [1, states.length],
      concurrency: 2,
      imageFormat: 'png',
      outputDir: null,
      muted: true,
      logLevel: 'error',
      onStart: () => {},
      onFrameUpdate: () => {},
      onFrameBuffer: (png, frame) => writeFile(join(work, `text-${frame - 1}.png`), png),
    })
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}
