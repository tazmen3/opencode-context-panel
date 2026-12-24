# Context Panel for OpenCode

[Français](README.fr.md)

An OpenCode plugin to see what fills your context, choose when OpenCode compacts it, and check how fast your model really is. Inspired by the context view in Claude Code. Works with local and hosted models.

<p>
  <img src="docs/popover.png" width="300" alt="Small window: context used, broken down by category">
  <img src="docs/panel.png" width="500" alt="Full panel: model, compaction slider and performance">
</p>

## Features

- **Context by category**: messages, tools, system prompt, AGENTS.md, skills, MCP, free space.
- **Automatic compaction**: a slider sets the threshold, from 10 to 95% of the window. A button compacts right away.
- **Performance**: active time, writing speed, wait for the first token, tokens read, cached and written, speed of the last 40 replies.
- **Session**: length, messages, tool calls, compactions, cache share and cost.
- **English and French**, following OpenCode's language. Light and dark themes.

## Install

You need OpenCode Desktop 2.6 or later, Git and Node.js.

```bash
git clone https://github.com/tazmen3/opencode-context-panel.git
cd opencode-context-panel
node install.mjs
```

Restart OpenCode, then choose **Enable** when it asks about "Context Panel". The plugin asks for permission to send actions to the OpenCode server: it needs it to compact a session and to save the threshold.

To update, run `git pull`, then `node install.mjs` again.

Tested on Ubuntu with OpenCode 2.6.7. macOS and Windows are untested. OpenCode's interface API is still experimental, so an OpenCode update may break the plugin.

## Use

Click the ring next to the model name, then **Details** for the full panel. You can also type `/context-panel` or `/context-details`.

## Good to know

- The threshold is one percentage for every session and every model. It is saved as `compaction.buffer` in your global OpenCode configuration. It doesn't change the size of the context window.
- The breakdown is exact when the model runs on this machine with llama.cpp. Otherwise the total is still the model's own, but the split between categories is estimated. Your text is never sent to another machine to be counted.
- Costs use the prices OpenCode knows. They may differ from what you pay, for example with a subscription.
- Time spent waiting for you to approve a tool counts as tool time.

## Optional: local Qwen4

`node install.mjs --qwen4` also adds a "Qwen local" provider to your OpenCode configuration, for a llama.cpp server you run yourself on `http://127.0.0.1:8081/v1`. It declares two models, `qwen4-35b-q3` (256k) and `qwen4-35b-q3-512k`. Pick the one that matches the context size of your server. Your previous configuration is kept next to it, as `.before-context-panel`.

## Uninstall

Delete `~/.config/opencode/plugins/opencode-context-panel`. To go back to the default threshold, also remove `buffer` under `compaction` in your OpenCode configuration.

## Develop

```bash
npm install
npm run check
npm test
npm run build
```

The interface is in `gui/`, the calculations and the installer in `src/`. To add a language, copy `gui/locales/en.json`.

## License

[Apache-2.0](LICENSE). Bundled code: [third-party licenses](THIRD_PARTY_LICENSES.md). This is an independent project, not affiliated with OpenCode or Anthropic.
