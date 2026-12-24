import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig({
  define: {
    __INCLUDE_ANDROID__: 'false',
  },
  plugins: [react(), tailwindcss()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@': import.meta.dirname,
      fflate: path.resolve(import.meta.dirname, 'src/website/fflateShim.ts'),
      './components/AndroidProjectModal': path.resolve(
        import.meta.dirname,
        'src/website/EmptyAndroidModal.tsx',
      ),
    },
  },
  build: {
    outDir: 'dist-website',
    emptyOutDir: true,
    assetsInlineLimit: 100000000,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        codeSplitting: false,
      },
    },
  },
});
