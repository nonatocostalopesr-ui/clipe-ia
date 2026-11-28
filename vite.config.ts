import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base relativo para funcionar no GitHub Pages (https://usuario.github.io/clipe-ia/)
export default defineConfig({
  plugins: [react()],
  base: './',
});
