import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const execFileAsync = promisify(execFile);

function localComicOcrPlugin(): Plugin {
  return {
    name: 'panelflow-local-ocr',
    configureServer(server) {
      server.middlewares.use('/api/ocr-page', async (req, res, next) => {
        if (req.method !== 'POST') {
          next();
          return;
        }

        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          const imgBytes = Buffer.concat(chunks);
          if (imgBytes.length < 32) {
            res.statusCode = 400;
            res.end(JSON.stringify({ lines: [] }));
            return;
          }

          if (process.platform !== 'win32') {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ width: 0, height: 0, lines: [] }));
            return;
          }

          const dir = await mkdtemp(join(tmpdir(), 'pf-ocr-'));
          const imgPath = join(dir, 'page.png');
          try {
            await writeFile(imgPath, imgBytes);
            const scriptPath = resolve(process.cwd(), 'ml/win_ocr.ps1');
            const { stdout } = await execFileAsync(
              'powershell',
              [
                '-NoProfile',
                '-ExecutionPolicy',
                'Bypass',
                '-File',
                scriptPath,
                '-ImagePath',
                imgPath
              ],
              { maxBuffer: 8 * 1024 * 1024, timeout: 15000 }
            );
            res.setHeader('Content-Type', 'application/json');
            res.end(stdout.trim() || JSON.stringify({ width: 0, height: 0, lines: [] }));
          } finally {
            await rm(dir, { recursive: true, force: true });
          }
        } catch {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ width: 0, height: 0, lines: [] }));
        }
      });
    }
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), localComicOcrPlugin()],
  server: {
    proxy: {
      '/api/studio': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true
      },
      '/storage': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true
      },
      '/ws': {
        target: 'ws://127.0.0.1:8000',
        ws: true
      }
    }
  },
  build: {
    target: 'esnext',
    sourcemap: false,
    rollupOptions: {
      input: {
        studio: resolve(process.cwd(), 'index.html'),
        reader: resolve(process.cwd(), 'reader.html')
      },
      output: {
        manualChunks: {
          fflate: ['fflate']
        }
      }
    }
  }
});
