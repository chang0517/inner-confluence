// 워크스페이스 패키지(@ic/*)는 번들에 포함하고, 외부 npm 의존성은 런타임에 node_modules 에서 불러온다.
import { build } from 'esbuild';

const [, , outdir, ...entries] = process.argv;
await build({
  entryPoints: entries,
  outdir,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  plugins: [
    {
      name: 'externalize-deps',
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) => (args.path.startsWith('@ic/') ? undefined : { path: args.path, external: true }));
      },
    },
  ],
});
