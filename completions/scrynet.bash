# bash completion for scrynet
_scrynet_complete() {
  local cur="${COMP_WORDS[COMP_CWORD]}"
  local flags="--help -h --version -v --export --dump --json --format --import-bookmarks --export-bookmarks --bookmark-format --completions --man"
  if [[ "$cur" == -* ]]; then
    COMPREPLY=( $(compgen -W "$flags" -- "$cur") )
    return 0
  fi
  COMPREPLY=( $(compgen -f -- "$cur") )
}
complete -F _scrynet_complete scrynet
