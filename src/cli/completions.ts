export type CompletionShell = "bash" | "zsh" | "fish";

export const COMPLETION_SHELLS: readonly CompletionShell[] = ["bash", "zsh", "fish"];

const COMMON_FLAGS = [
  "--help",
  "-h",
  "--version",
  "-v",
  "--export",
  "--dump",
  "--json",
  "--format",
  "--import-bookmarks",
  "--export-bookmarks",
  "--bookmark-format",
  "--completions",
  "--man",
];

export function completionScript(shell: CompletionShell): string {
  if (shell === "bash") {
    return `# bash completion for scrynet
_scrynet_complete() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  local flags="${COMMON_FLAGS.join(" ")}"
  if [[ "$cur" == -* ]]; then
    COMPREPLY=( $(compgen -W "$flags" -- "$cur") )
    return 0
  fi
  COMPREPLY=( $(compgen -f -- "$cur") )
}
complete -F _scrynet_complete scrynet
`;
  }
  if (shell === "zsh") {
    return `#compdef scrynet
_scrynet() {
  _arguments \\
    '(-h --help)'{-h,--help}'[show help]' \\
    '(-v --version)'{-v,--version}'[print version]' \\
    '--export[export URL as markdown/HTML/EPUB]:url:' \\
    '--dump[dump URL content]:url:' \\
    '--json[JSON output for --dump]' \\
    '--format[export format]:format:(md html epub)' \\
    '--import-bookmarks[import bookmarks file]:file:_files' \\
    '--export-bookmarks[export bookmarks format]:format:(json html)' \\
    '--bookmark-format[bookmark import format]:format:(json html)' \\
    '--completions[print shell completion]:shell:(bash zsh fish)' \\
    '--man[print man page]' \\
    '*:url:_urls'
}
compdef _scrynet scrynet
`;
  }
  return `# fish completion for scrynet
complete -c scrynet -s h -l help -d 'Show help'
complete -c scrynet -s v -l version -d 'Print version'
complete -c scrynet -l export -r -d 'Export URL as markdown/HTML/EPUB'
complete -c scrynet -l dump -r -d 'Dump URL content'
complete -c scrynet -l json -d 'JSON output for --dump'
complete -c scrynet -l format -r -a 'md html epub' -d 'Export format'
complete -c scrynet -l import-bookmarks -r -F -d 'Import bookmarks file'
complete -c scrynet -l export-bookmarks -r -a 'json html' -d 'Export bookmarks format'
complete -c scrynet -l bookmark-format -r -a 'json html' -d 'Bookmark import format'
complete -c scrynet -l completions -r -a 'bash zsh fish' -d 'Print shell completion'
complete -c scrynet -l man -d 'Print man page'
`;
}

export function manPageText(): string {
  return `SCRYNET(1)                       User Commands                      SCRYNET(1)

NAME
       scrynet - terminal browser that fetches clean, tracker-free markdown

SYNOPSIS
       scrynet [options] [url]
       scrynet --export <url> [--format md|html|epub]
       scrynet --dump <url> [--json]
       scrynet --import-bookmarks <file> [--bookmark-format json|html]
       scrynet --export-bookmarks <json|html>
       scrynet --completions <bash|zsh|fish>
       scrynet --man

DESCRIPTION
       ScryNet fetches pages over plain HTTP(S), strips ads and trackers,
       extracts readable content and renders clean markdown with tabs,
       history, bookmarks, read later, private tabs, find, command palette
       and optional image protocols.

OPTIONS
       --export <url>
              Print cleaned markdown (or --format html/epub) and exit.

       --dump <url>
              Print page content; with --json print url, title, markdown,
              text, links, images and source as JSON.

       --format <md|html|epub>
              Select export format for --export/--dump.

       --import-bookmarks <file>
              Import JSON or Netscape HTML bookmarks into state.

       --export-bookmarks <json|html>
              Print bookmarks in the selected format.

       --bookmark-format <json|html>
              Override import format detection.

       --completions <bash|zsh|fish>
              Print shell completion script.

       --man Print this man page.

       --version, -v
              Print version.

       --help, -h
              Show usage.

TUI KEYS
       Ctrl-K palette; o open URL; / or Ctrl-F find bar; j/k d/u g/G scroll;
       b/f back/forward; r reload; R reader/full; m bookmark; v bookmarks;
       H history; s settings; E export markdown; L/l read later; y copy link;
       O open in browser; C/c code/table blocks; P private tab; t/w/]/[ tabs;
       q quit; ? help.

FILES
       ~/.config/scrynet/config.json
       ~/.local/state/scrynet/{history,bookmarks,session,settings,readlater}.json
       ~/.local/state/scrynet/cache and image-cache

ENVIRONMENT
       XDG_CONFIG_HOME, XDG_STATE_HOME, NO_COLOR, TERM, TMUX, VISUAL, EDITOR,
       PAGER

SEE ALSO
       README.md, PRIVACY.md, SECURITY.md
`;
}
