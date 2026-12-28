# Glasspipe for Claude Code

Install the CLI with `npm install -g glasspipe` and make sure Claude Code
can find `glasspipe` on PATH. From the root of the Glasspipe checkout,
run `claude plugin marketplace add ./` and then
`claude plugin install glasspipe@glasspipe-tools`. Restart Claude Code.
The plugin starts `glasspipe mcp` over stdio. If you prefer a user-level
configuration instead of the plugin, preview `glasspipe setup --dry-run`
before running `glasspipe setup`. Use only one method per client.

Run `glasspipe` in your workspace to open the map. Ask Claude to map the
project using its absolute path, then select a step to inspect its source.
