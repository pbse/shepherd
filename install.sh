#!/bin/sh
# Links this Shepherd checkout where your agents look for skills, and puts the `shepherd` command on your PATH.
# Safe to run again. Remove with: sh install.sh --uninstall
set -eu
case ${1:-} in -h|--help)
	printf '%s\n' 'Usage: sh install.sh [--links-only | --uninstall | init options]. Run shepherd init --help for setup options.'
	exit 0 ;;
esac
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
bin=${SHEPHERD_BIN_DIR:-$HOME/.local/bin}

link() { # link <target> <link path>: keeps our own link, never replaces a real folder or someone else's link
	if [ -L "$2" ] && [ "$(readlink "$2")" = "$1" ]; then echo "ok      $2"; return; fi
	if [ -e "$2" ] || [ -L "$2" ]; then echo "skipped $2 (something else is there; move it, then run this again)"; return; fi
	mkdir -p "$(dirname "$2")"
	ln -s "$1" "$2"
	echo "linked  $2"
}
unlink_ours() { if [ -L "$2" ] && [ "$(readlink "$2")" = "$1" ]; then rm "$2"; echo "removed $2"; fi; }

command -v bun >/dev/null 2>&1 || node --experimental-strip-types -e '' >/dev/null 2>&1 || { echo "Shepherd needs Bun or Node with TypeScript support (22.6+)." >&2; exit 1; }
command -v git >/dev/null 2>&1 || { echo "Shepherd needs git." >&2; exit 1; }

if [ "${1:-}" = "--uninstall" ]; then
	unlink_ours "$root" "$HOME/.claude/skills/Shepherd"
	unlink_ours "$root" "$HOME/.agents/skills/shepherd"
	unlink_ours "$root" "$HOME/.codex/skills/shepherd"
	unlink_ours "$root/bin/shepherd" "$bin/shepherd"
	exit 0
fi

# Claude Code reads ~/.claude/skills; Codex reads ~/.agents/skills (and ~/.codex/skills on some setups).
link "$root" "$HOME/.claude/skills/Shepherd"
link "$root" "$HOME/.agents/skills/shepherd"
if [ -d "$HOME/.codex/skills" ]; then link "$root" "$HOME/.codex/skills/shepherd"; fi
link "$root/bin/shepherd" "$bin/shepherd"
if [ ! -L "$bin/shepherd" ] || [ "$(readlink "$bin/shepherd")" != "$root/bin/shepherd" ]; then
	echo "The launcher at $bin/shepherd belongs to another installation. Choose a different SHEPHERD_BIN_DIR and rerun this installer." >&2
	exit 2
fi
case ":$PATH:" in *":$bin:"*) ;; *) echo "note    add $bin to your PATH to run shepherd by name (or call $root/bin/shepherd)" ;; esac
echo
if [ "${1:-}" = "--links-only" ] && [ "$#" -eq 1 ]; then
	echo "Installed the launcher and skills. Run shepherd init from your target repository when you are ready."
	exit 0
fi
exec "$root/bin/shepherd" init "$@"
