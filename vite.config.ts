import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// foliate-js 的 pdf.js 内部使用 new URL(`vendor/pdfjs/${path}`, import.meta.url)
// 在 Vite 6 下会触发 Invalid glob 且会把海量 cmaps 打包进安装包。
// 墨铸阅读聚焦 EPUB/MOBI/FB2/TXT/MD/HTML，因此用轻量插件拦截 pdf.js。
function foliatePdfStubPlugin(): Plugin {
  const virtualId = '\0virtual:foliate-pdf-stub';
  return {
    name: 'foliate-pdf-stub',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === './pdf.js' && importer && importer.includes('foliate-js')) {
        return virtualId;
      }
      return null;
    },
    load(id) {
      if (id === virtualId) {
        return `export const makePDF = async () => { throw new Error('当前版本暂不支持 PDF 文件，请导入 EPUB / TXT / Markdown / HTML'); };`;
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [foliatePdfStubPlugin(), react()],
  clearScreen: false,
  optimizeDeps: {
    // foliate-js 内部使用相对路径动态导入 ./vendor/zip.js、./epub.js、./paginator.js 等模块
    exclude: ['foliate-js'],
  },
  server: {
    port: 1420,
    strictPort: true,
    host: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3456',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
  },
});
