import { defineConfig } from "vite"

export default defineConfig({
	root: "demo",
	base: "./",
	server: { fs: { allow: [".."] } },
	build: { outDir: "../site", emptyOutDir: true, target: "es2022" }
})
