const wasm = ['internal', 'module_internal', 'nosimd_internal']
  .flatMap((variant) => ['js', 'wasm'].map((extension) => `vision_wasm_${variant}.${extension}`));

export const VENDOR_ASSETS = [
  ['/vendor/xterm.css', '@xterm/xterm/css/xterm.css'],
  ['/vendor/xterm.mjs', '@xterm/xterm/lib/xterm.mjs'],
  ['/vendor/addon-attach.mjs', '@xterm/addon-attach/lib/addon-attach.mjs'],
  ['/vendor/addon-fit.mjs', '@xterm/addon-fit/lib/addon-fit.mjs'],
  ['/vendor/addon-webgl.mjs', '@xterm/addon-webgl/lib/addon-webgl.mjs'],
  ['/vendor/qrcode.mjs', 'qrcode-generator/dist/qrcode.mjs'],
  // Keep the SDK's relative module graph intact. Version the directory so a CDN
  // cannot combine one release's entrypoint with another release's internals.
  ...[
    'index.js', 'connect.js', 'entities.js', 'utils.js', 'preview-message-types.js',
    'internal/constants.js', 'internal/TypedEventTarget.js', 'internal/tokens.js',
    'internal/code.js', 'internal/reset-promise.js', 'internal/iframe-url.js',
    'internal/auth-state.js', 'internal/api-server.js', 'vendor/index.js',
    'utils/is-preview-message.js', 'utils/null-prototype.js',
    'utils/reload-preview.js', 'utils/file-system.js',
  ].map((file) => [`/vendor/webcontainer/1.6.4/${file}`, `@webcontainer/api/dist/${file}`]),
  ['/vendor/webcontainer/1.6.4/LICENSE', '@webcontainer/api/LICENSE'],
  ['/vendor/browser-shell.mjs', '.cache/coding-cube/shell-worker.mjs'],
  ['/vendor/just-bash/3.4.2/LICENSE', 'just-bash/LICENSE'],
  ['/vendor/modern-tar/LICENSE', 'modern-tar/LICENSE'],
  ['/vendor/mediapipe/vision_bundle.mjs', '@mediapipe/tasks-vision/vision_bundle.mjs'],
  ...wasm.map((file) => [`/vendor/mediapipe/wasm/${file}`, `@mediapipe/tasks-vision/wasm/${file}`]),
];
