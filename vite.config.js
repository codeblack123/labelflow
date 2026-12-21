import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            '@components': path.resolve(__dirname, './components'),
            '@': path.resolve(__dirname, './src'),
        },
    },
    build: {
        // Keep every emitted file well under the size where a single stalled
        // transfer can block the whole app from booting.
        chunkSizeWarningLimit: 600,
        rollupOptions: {
            output: {
                manualChunks(id) {
                    if (!id.includes('node_modules')) return;
                    if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) {
                        return 'vendor-react';
                    }
                    if (id.includes('firebase') || id.includes('@firebase')) {
                        return 'vendor-firebase';
                    }
                    if (id.includes('@supabase')) {
                        return 'vendor-supabase';
                    }
                    if (id.includes('xlsx')) {
                        return 'vendor-xlsx';
                    }
                    if (id.includes('jszip')) {
                        return 'vendor-jszip';
                    }
                    if (id.includes('lucide-react') || id.includes('react-icons')) {
                        return 'vendor-icons';
                    }
                    if (id.includes('axios')) {
                        return 'vendor-axios';
                    }
                    return 'vendor-misc';
                },
            },
        },
    },
});
