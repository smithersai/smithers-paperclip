# @paperclipai/create-paperclip-plugin

Scaffolding tool for creating new Paperclip plugins.

An installed CLI, including `npx`, needs `--sdk-path` pointing to the plugin SDK in a local Paperclip checkout. Run from the directory where you want the plugin or pass `--output` to choose its parent directory.

```bash
npx @paperclipai/create-paperclip-plugin my-plugin \
  --sdk-path /absolute/path/to/paperclip/packages/plugins/sdk
```

Or with options:

```bash
npx @paperclipai/create-paperclip-plugin @acme/my-plugin \
  --template connector \
  --category connector \
  --display-name "Acme Connector" \
  --description "Syncs Acme data into Paperclip" \
  --author "Acme Inc" \
  --sdk-path /absolute/path/to/paperclip/packages/plugins/sdk
```

All templates generate the same starter files. `default` and `connector` use the `connector` category. The `workspace` template defaults to the `workspace` category. An explicit `--category` overrides either default.

The available categories are `connector`, `workspace`, `automation` and `ui`.

The generated project includes
- typed manifest + worker entrypoint
- example UI widget using the supported `@paperclipai/plugin-sdk/ui` hooks
- test file using `@paperclipai/plugin-sdk/testing`
- `esbuild` and `rollup` config files using SDK bundler presets
- dev server script for hot-reload (`paperclip-plugin-dev-server`)

The scaffold intentionally uses plain React elements rather than host-provided UI kit components, because the current plugin runtime does not ship a stable shared component library yet.

The CLI built inside the Paperclip checkout finds its sibling SDK automatically. For an in-repository plugin, use a workspace directory such as `packages/plugins/examples`. The project uses `@paperclipai/plugin-sdk` via `workspace:*`.

```bash
node packages/plugins/create-paperclip-plugin/dist/index.js my-plugin \
  --output packages/plugins/examples
```

For an output directory outside the checkout, the CLI runs `pnpm build` and `pnpm pack` for `@paperclipai/shared` and `@paperclipai/plugin-sdk`. Install the checkout's dependencies first. The generated project points to local tarballs under `.paperclip-sdk/`. A failed pack leaves the destination available for a retry.

```bash
node packages/plugins/create-paperclip-plugin/dist/index.js @acme/my-plugin \
  --output /absolute/path/to/plugins \
  --sdk-path /absolute/path/to/paperclip/packages/plugins/sdk
```

## Workflow after scaffolding

```bash
cd my-plugin
pnpm install
pnpm dev       # watch worker + manifest + ui bundles
pnpm dev:ui    # local UI preview server with hot-reload events
pnpm test
```

## Retrying a failed scaffold

If the installed CLI cannot find the SDK, it exits with status 1 and leaves the destination absent. Check `--sdk-path` and retry. If packing the SDK fails, you can rerun the same command after fixing the build.

The [scaffold tests](test/scaffold.node-test.mjs) run the compiled CLI, including its npm symlink. They simulate a failed pack and verify that retrying in the same directory succeeds. Run `pnpm test` from this package after installing workspace dependencies.

Update this guide when a linked test changes. [Smithers dependency checks](https://github.com/smithersai/action/blob/201f5da6e2334d60b13ad220f33c391a5403cbab/docs/impact.md)
