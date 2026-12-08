import { defineConfig } from "vite";
import base from "../../vite.config.ts";

// This configuration is used only by the isolated performance executable.
export default defineConfig({
  ...base,
  build: { outDir: ".cache/v11-performance/dist", emptyOutDir: true },
  plugins: [...base.plugins, {
    name: "mylist-performance",
    enforce: "pre",
    transform(code, id) {
      const file = id.replaceAll("\\", "/");
      if (file.endsWith("/src/main.tsx")) {
        const boot = "createRoot(root).render(<App />);";
        if (!code.includes(boot)) throw new Error("Performance harness could not find the MyList entry point");
        return code.replace(boot, `window.startMyListPerformance = (mode) => {
          window.myListPerformanceMode = mode;
          performance.mark("app-start");
          ${boot}
        };`);
      }
      if (file.endsWith("/src/services/catalog.ts")) {
        const list = 'invoke<Catalog>("catalog_list")';
        if (!code.includes(list)) throw new Error("Performance harness could not find catalog_list");
        return code.replace(list, `(performance.mark("catalog-start"), ${list}.then((result) => {
          performance.mark("catalog-end");
          return result;
        }))`);
      }
      if (file.endsWith("/src/components/Cover.tsx")) {
        const image = 'src={src} alt="" loading={eager ? "eager" : "lazy"}';
        if (!code.includes(image)) throw new Error("Performance harness could not find the Cover image");
        return 'import { useTrialImage } from "../../scripts/performance/trial-image.mjs";\n' +
          code.replace("  return (", "  const trial = useTrialImage(src, eager);\n  return (")
            .replace(image, '{...trial} alt=""');
      }
    },
  }],
});
