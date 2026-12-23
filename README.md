# naal-tools

PDF, image and file conversion tools that run entirely in the browser. Files are never uploaded; a server only has to deliver static files.

Made by the technology club of Nevzat Ayaz Anadolu Lisesi, a high school in Istanbul, for its student portal.

## Tools

| Group | What it does |
|---|---|
| PDF | Merge, split, reorder and delete pages, rotate, compress, images to PDF, PDF to JPG/PNG |
| Images | Resize, compress, crop, convert between JPG, PNG, WebP and BMP |
| Documents | Convert between TXT, Markdown, HTML, RTF and PDF (text and structure, no pictures) |
| Video and audio | MP4, WebM, MKV, MOV, AVI, GIF; MP3, WAV, FLAC, M4A, OGG |
| Fonts | TTF/OTF, WOFF and WOFF2 |

## Try it

Needs Node.js 22.18 or newer.

```bash
git clone https://github.com/naaltech/naal-tools
cd naal-tools
npm install
npm run dev
```

`npm run build` writes the demo to `dist/`, which any static host can serve. `npm test` and `npm run typecheck` run the checks.

## Use it in your project

The tools are plain TypeScript functions without a UI. They take `File` objects and return `{ name, blob, note? }`:

```ts
import { download, mergePdfs, setLanguage, ToolError } from './naal-tools/src/index.ts'

setLanguage('tr') // messages and file name labels: 'en' (default) or 'tr'

try {
  const [merged] = await mergePdfs(files, (done, total) => console.log(done, total))
  download(merged.blob, merged.name)
} catch (e) {
  if (e instanceof ToolError) alert(e.message) // written for the user
  else throw e
}
```

There is no npm package yet: copy `src/` and `fonts/` and install the dependencies in `package.json`. Libraries, WebAssembly files and fonts are referenced as `new URL('../node_modules/…', import.meta.url)`, so your bundler must support that pattern (Vite does) and the paths must match your folder layout. `demo/main.ts` shows every function in use.

## Good to know

- Everything has to fit in the memory of the browser. Long videos are slow, because FFmpeg runs on a single thread here.
- FFmpeg is about 32 MB (12 MB compressed) and is downloaded only when a video or audio file is converted.
- PDF compression shrinks JPEG images only. Text stays selectable.
- HEIC photos open only in browsers that support them, such as Safari. Safari cannot save WebP.

## License

The code in this repository is [MIT](LICENSE) licensed. The parts it builds on keep their own licenses:

| Part | License |
|---|---|
| [`@ffmpeg/core`](https://github.com/ffmpegwasm/ffmpeg.wasm) (video and audio) | GPL-2.0-or-later |
| [`pdfjs-dist`](https://github.com/mozilla/pdf.js) | Apache-2.0 |
| `@cantoo/pdf-lib`, `jspdf`, `jspdf-autotable`, `fflate`, `wawoff2` | MIT |
| `fonts/` and `tests/font.ttf`, based on IBM Plex | [OFL-1.1](fonts/OFL.txt) |

If you distribute a build that contains `@ffmpeg/core`, the GPL applies to that file. Leave out `src/media*.ts` if you do not need it.
