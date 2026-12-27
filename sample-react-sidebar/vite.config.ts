import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // 关键：侧栏把插件页面挂在 /__iframe/<token>/ui/index.html 下，所有资源必须走相对路径。
  base: "./",
  build: {
    outDir: "dist/ui",
    emptyOutDir: true,
    // 不把 .map 带进插件包；Vite 默认也不会在 dist/ui 下生成隐藏文件。
    sourcemap: false,
    // 客户端是 WebView2（原生支持 modulepreload）；关闭 polyfill，避免旧浏览器回退逻辑发起
    // fetch（冻结 CSP 的 connect-src 默认是 'none'）。
    modulePreload: { polyfill: false },
  },
});
